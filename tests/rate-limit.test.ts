import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UPLOAD_LIMITS,
  enforceUploadRateLimit,
  getClientIp,
  memoryStore,
} from '@ingestio/lib/rate-limit';
import { captureConsole } from './helpers';

const limitMock = vi.hoisted(() => vi.fn());
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow = vi.fn();
    constructor(private readonly options: { prefix: string }) {}
    limit = (id: string) => limitMock(this.options.prefix, id);
  },
}));

const request = (ip = '203.0.113.1') =>
  new Request('https://app.test/api/jobs/upload', { headers: { 'x-forwarded-for': ip } });

const NOW = new Date('2026-12-24T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  memoryStore.clear();
  limitMock.mockReset();
  captureConsole();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('in-memory limiter', () => {
  it('rejects the sixth upload of a user, with consistent headers', async () => {
    for (let i = 0; i < UPLOAD_LIMITS.user; i++) {
      expect(await enforceUploadRateLimit(request(), 'u1')).toBeNull();
    }
    vi.advanceTimersByTime(10_000);
    const response = await enforceUploadRateLimit(request(), 'u1');
    expect(response?.status).toBe(429);
    expect(response?.headers.get('retry-after')).toBe('50');
    expect(response?.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(response?.headers.get('x-ratelimit-reset')).toBe(String(NOW.getTime() / 1000 + 60));
  });

  it('recovers after the window even if the client kept trying', async () => {
    for (let i = 0; i < 5; i++) await enforceUploadRateLimit(request(), 'u1');
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(10_000);
      expect((await enforceUploadRateLimit(request(), 'u1'))?.status).toBe(429);
    }
    vi.advanceTimersByTime(10_001);
    expect(await enforceUploadRateLimit(request(), 'u1')).toBeNull();
  });

  it('limits an IP that keeps creating new guests', async () => {
    for (let i = 0; i < UPLOAD_LIMITS.ip; i++) {
      expect(await enforceUploadRateLimit(request(), `guest-${i}`)).toBeNull();
    }
    expect((await enforceUploadRateLimit(request(), 'guest-new'))?.status).toBe(429);
    expect(await enforceUploadRateLimit(request('203.0.113.2'), 'guest-new')).toBeNull();
  });
});

describe('Upstash limiter', () => {
  beforeEach(() => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  });

  it('checks the user and the IP separately', async () => {
    limitMock.mockResolvedValue({ success: true, limit: 5, remaining: 4, reset: 0 });
    expect(await enforceUploadRateLimit(request(), 'u1')).toBeNull();
    expect(limitMock.mock.calls).toEqual([
      ['ingestio:ratelimit:user', 'u1'],
      ['ingestio:ratelimit:ip', '203.0.113.1'],
    ]);
  });

  it('converts its millisecond reset to seconds', async () => {
    const reset = NOW.getTime() + 30_000;
    limitMock.mockResolvedValue({ success: false, limit: 5, remaining: 0, reset });
    const response = await enforceUploadRateLimit(request(), 'u1');
    expect(response?.headers.get('x-ratelimit-reset')).toBe(String(reset / 1000));
    expect(response?.headers.get('retry-after')).toBe('30');
  });

  it.each([
    ['errors', () => limitMock.mockRejectedValue(new Error('down'))],
    // The SDK reports success when its own timeout fires.
    ['times out', () => limitMock.mockResolvedValue({ success: true, reason: 'timeout' })],
  ])('still limits, in memory, when Redis %s', async (_label, arrange) => {
    arrange();
    for (let i = 0; i < 5; i++) {
      expect(await enforceUploadRateLimit(request(), 'u1')).toBeNull();
    }
    expect((await enforceUploadRateLimit(request(), 'u1'))?.status).toBe(429);
  });
});

it('takes the first hop as the client IP', () => {
  expect(getClientIp(new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 10.0.0.1' }))).toBe('1.2.3.4');
  expect(getClientIp(new Headers())).toBe('unknown');
});
