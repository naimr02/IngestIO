import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as WorkerWake from '@ingestio/lib/worker-wake';
import { captureConsole } from './helpers';

const URL = 'https://worker.test/';
const fetchMock = vi.fn<typeof fetch>();
const set = vi.hoisted(() => vi.fn());
vi.mock('@ingestio/lib/queue/docQueue', () => ({ getWebRedis: () => ({ set }) }));

/** When the shared cooldown ends. Stands in for the key in Redis, expiry included. */
let cooldownEnds: number;
let printed: () => string;
/** A fresh copy of the module is another server instance: it shares only Redis. */
let newInstance: () => Promise<typeof WorkerWake>;
const seconds = (count: number) => vi.advanceTimersByTime(count * 1000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('WORKER_WAKE_URL', URL);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async () => new Response('ok'));
  cooldownEnds = 0;
  set.mockReset().mockImplementation(async (_key, _value, _ex, ttl: number, nx?: 'NX') => {
    if (nx && Date.now() < cooldownEnds) return null;
    cooldownEnds = Date.now() + ttl * 1000;
    return 'OK';
  });
  printed = captureConsole();
  newInstance = async () => {
    vi.resetModules();
    return import('@ingestio/lib/worker-wake');
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('waking for a stale job', () => {
  it('pings at most once every 2 minutes, however often pages poll', async () => {
    const [first, second] = [await newInstance(), await newInstance()];
    const pings: number[] = [];
    fetchMock.mockImplementation(async () => {
      pings.push(Date.now());
      return new Response('ok');
    });
    for (let elapsed = 0; elapsed < 10 * 60; elapsed += 2) {
      await Promise.all([first.wakeWorkerForStaleJob(), second.wakeWorkerForStaleJob()]);
      seconds(2);
    }
    expect(pings.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < pings.length; i++) {
      expect(pings[i]! - pings[i - 1]!).toBeGreaterThanOrEqual(120_000);
    }
    // Two instances polling 300 times each must not cost 600 Redis commands.
    expect(set.mock.calls.length).toBeLessThanOrEqual(42);
  });

  it('does not ping right after an upload did', async () => {
    const wake = await newInstance();
    await wake.wakeWorkerForUpload();
    seconds(60);
    await wake.wakeWorkerForStaleJob();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not ping when Redis can’t say whether it may', async () => {
    set.mockRejectedValue(new Error('redis://u:pw@host timed out'));
    await (await newInstance()).wakeWorkerForStaleJob();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(printed()).toContain('could not read the cooldown');
    expect(printed()).not.toContain('pw@');
  });

  it('does nothing without the variable', async () => {
    vi.stubEnv('WORKER_WAKE_URL', '');
    await (await newInstance()).wakeWorkerForStaleJob();
    expect(set).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the worker’s answer', () => {
  it('does not retry a 429, and leaves Render alone for 10 minutes', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response('', {
          status: 429,
          headers: { 'x-render-routing': 'hibernate-rate-limited' },
        }),
    );
    const wake = await newInstance();
    await wake.wakeWorkerForStaleJob();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(printed()).toContain('answered 429 (x-render-routing: hibernate-rate-limited)');

    for (let elapsed = 0; elapsed < 9 * 60; elapsed += 30) {
      seconds(30);
      await wake.wakeWorkerForStaleJob();
    }
    expect(fetchMock).toHaveBeenCalledOnce();
    seconds(61);
    await wake.wakeWorkerForStaleJob();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('logs any other failure without throwing', async () => {
    const wake = await newInstance();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 502 }));
    await wake.wakeWorkerForUpload();
    expect(printed()).toContain('answered 502 (x-render-routing: none)');
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await wake.wakeWorkerForUpload();
    expect(printed()).toContain('wake-up failed');
  });

  it('still pings for an upload when Redis is down', async () => {
    set.mockRejectedValue(new Error('down'));
    await (await newInstance()).wakeWorkerForUpload();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
