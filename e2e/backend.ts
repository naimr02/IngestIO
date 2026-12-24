import { randomUUID } from 'node:crypto';
import type { Page, Request, Route } from '@playwright/test';
import type { JobStatusResponse } from '@ingestio/shared';

/** `.test` is reserved and never resolves, so an unstubbed request can't escape. */
export const SUPABASE_URL = 'https://supabase.test';

type Reply = { status: number; json?: unknown } | 'network-error';

/**
 * Stand-in for Supabase Auth and this app's API, installed in the browser with
 * `page.route`. It accepts only tokens it issued, like the real API. Everything is
 * plain data, so a test sets up a situation by editing these fields.
 */
export class FakeBackend {
  /** Newest first, as the API returns them. */
  jobs: JobStatusResponse[] = [];
  validTokens = new Set<string>();
  /** Lifetime of new sessions. Supabase refreshes 90 s before expiry. */
  tokenLifetimeSeconds = 3600;

  /** Replies that replace the normal ones for as long as they are set. */
  signInReply: Reply | null = null;
  uploadReply: Reply | null = null;
  statusReply: Reply | null = null;
  listReply: Reply | null = null;

  /** Every request the page made, whoever it was for. */
  requests: Request[] = [];
  uploads: Request[] = [];

  #tokenCount = 0;

  async install(page: Page): Promise<void> {
    page.on('request', (request) => this.requests.push(request));
    await page.route(`${SUPABASE_URL}/**`, (route) => this.#auth(route));
    await page.route('**/api/**', (route) => this.#api(route));
  }

  get apiRequests(): Request[] {
    return this.requests.filter((request) => new URL(request.url()).pathname.startsWith('/api/'));
  }

  addJob(values: Partial<JobStatusResponse> = {}): JobStatusResponse {
    const now = new Date().toISOString();
    const job: JobStatusResponse = {
      job_id: randomUUID(),
      status: 'pending',
      progress: 0,
      result: null,
      error: null,
      created_at: now,
      updated_at: now,
      ...values,
    };
    this.jobs.unshift(job);
    return job;
  }

  #newSession(user = { id: randomUUID() }) {
    const access_token = `token-${++this.#tokenCount}`;
    this.validTokens.add(access_token);
    return {
      access_token,
      refresh_token: `refresh-${this.#tokenCount}`,
      token_type: 'bearer',
      expires_in: this.tokenLifetimeSeconds,
      user: {
        aud: 'authenticated',
        role: 'authenticated',
        is_anonymous: true,
        app_metadata: {},
        user_metadata: {},
        created_at: new Date().toISOString(),
        ...user,
      },
    };
  }

  async #auth(route: Route): Promise<void> {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/auth/v1/signup') {
      return reply(route, this.signInReply ?? { status: 200, json: this.#newSession() });
    }
    if (pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'refresh_token') {
      return reply(route, { status: 200, json: this.#newSession() });
    }
    return route.abort();
  }

  async #api(route: Route): Promise<void> {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const isUpload = pathname === '/api/jobs/upload' && request.method() === 'POST';
    if (isUpload) this.uploads.push(request);

    const token = /^Bearer (.+)$/.exec(request.headers()['authorization'] ?? '')?.[1];
    if (!token || !this.validTokens.has(token)) {
      return reply(route, { status: 401, json: { error: 'unauthorized' } });
    }

    if (isUpload) {
      if (this.uploadReply) return reply(route, this.uploadReply);
      const { job_id, status } = this.addJob();
      return reply(route, { status: 202, json: { job_id, status } });
    }
    if (pathname === '/api/jobs') {
      return reply(route, this.listReply ?? { status: 200, json: { jobs: this.jobs } });
    }
    if (this.statusReply) return reply(route, this.statusReply);
    const job = this.jobs.find(({ job_id }) => pathname === `/api/jobs/${job_id}`);
    return reply(
      route,
      job ? { status: 200, json: job } : { status: 404, json: { error: 'not found' } },
    );
  }
}

function reply(route: Route, answer: Reply): Promise<void> {
  return answer === 'network-error' ? route.abort('connectionfailed') : route.fulfill(answer);
}
