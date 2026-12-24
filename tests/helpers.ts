import { randomBytes, randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExtractionResult } from '@ingestio/shared';

/** Deliberately not the `AIza…` format, so only exact-value redaction catches it. */
export const GEMINI_KEY = 'AQ.user-supplied_key-0123456789abcdef';
export const PDF = Buffer.from('%PDF-1.7 test document');
export const newByokSecret = () => randomBytes(32).toString('base64');

export const EXTRACTION: ExtractionResult = {
  document_type: 'invoice',
  summary: 'An invoice.',
  fields: [{ name: 'invoice_number', value: 'INV-1' }],
  line_items: [{ description: 'Widget', quantity: '2', unit_price: null, amount: '$10.00' }],
};

type Row = Record<string, unknown>;
type Operation = 'select' | 'insert' | 'update' | 'upload' | 'remove';

/**
 * In-memory stand-in for the parts of supabase-js this project uses. Access tokens
 * are `token-<userId>`. Set `fail` to make an operation return an error.
 */
export class FakeSupabase {
  rows: Row[] = [];
  files = new Map<string, Buffer>();
  /** Every value sent to Postgres, to check that no secret is among them. */
  writes: Row[] = [];
  fail: (operation: Operation, values?: Row) => boolean = () => false;

  get client(): SupabaseClient {
    return this as unknown as SupabaseClient;
  }

  addJob(row: Row = {}): Row {
    const job = {
      id: randomUUID(),
      user_id: randomUUID(),
      status: 'pending',
      progress: 0,
      payload_url: 'path.pdf',
      result_json: null,
      error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...row,
    };
    this.rows.push(job);
    return job;
  }

  #error(operation: Operation, values?: Row) {
    return this.fail(operation, values) ? { message: `${operation} exploded` } : null;
  }

  auth = {
    getUser: async (token: string) => {
      const id = /^token-(.+)$/.exec(token)?.[1];
      return id
        ? { data: { user: { id } }, error: null }
        : { data: { user: null }, error: { message: 'bad token' } };
    },
    getClaims: async (token: string) => {
      const sub = /^token-(.+)$/.exec(token)?.[1];
      return sub
        ? { data: { claims: { sub } }, error: null }
        : { data: null, error: { message: 'bad token' } };
    },
  };

  storage = {
    from: () => ({
      upload: async (path: string, bytes: Buffer) => {
        const error = this.#error('upload');
        if (!error) this.files.set(path, bytes);
        return { error };
      },
      remove: async (paths: string[]) => {
        const error = this.#error('remove');
        if (!error) for (const path of paths) this.files.delete(path);
        return { error };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.test/${path}` },
        error: null,
      }),
    }),
  };

  from() {
    const filters: Array<(row: Row) => boolean> = [];
    let operation: Operation = 'select';
    let values: Row = {};
    let limit = Infinity;
    let descendingBy: string | undefined;

    const run = () => {
      const error = this.#error(operation, values);
      if (operation !== 'select') this.writes.push(values);
      if (error) return { data: null, error };
      if (operation === 'insert') {
        this.addJob(values);
        return { data: null, error: null };
      }
      const matches = this.rows.filter((row) => filters.every((filter) => filter(row)));
      if (operation === 'update') {
        for (const row of matches) Object.assign(row, values);
        return { data: null, error: null };
      }
      const by = descendingBy;
      if (by) matches.sort((a, b) => String(b[by]).localeCompare(String(a[by])));
      return { data: matches.slice(0, limit), error: null };
    };

    const query = {
      select: () => query,
      insert: (row: Row) => ((operation = 'insert'), (values = row), query),
      update: (patch: Row) => ((operation = 'update'), (values = patch), query),
      eq: (column: string, value: unknown) => (
        filters.push((row) => row[column] === value), query
      ),
      neq: (column: string, value: unknown) => (
        filters.push((row) => row[column] !== value), query
      ),
      order: (column: string) => ((descendingBy = column), query),
      limit: (count: number) => ((limit = count), query),
      maybeSingle: async () => {
        const { data, error } = run();
        return { data: data?.[0] ?? null, error };
      },
      then: (resolve: (result: ReturnType<typeof run>) => unknown) =>
        Promise.resolve(run()).then(resolve),
    };
    return query;
  }
}

/** In-memory stand-in for the three ioredis commands `lib/byok.ts` uses. */
export class FakeRedis {
  entries = new Map<string, { value: string; ttl: number }>();

  set = vi.fn(async (key: string, value: string, _ex: string, ttl: number) => {
    this.entries.set(key, { value, ttl });
    return 'OK';
  });
  get = vi.fn(async (key: string) => this.entries.get(key)?.value ?? null);
  del = vi.fn(async (key: string) => Number(this.entries.delete(key)));
}

/** Silence the console and return a function giving everything printed so far. */
export function captureConsole(): () => string {
  const spies = (['log', 'warn', 'error'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
  return () => spies.flatMap((spy) => spy.mock.calls.map((call) => call.join(' '))).join('\n');
}
