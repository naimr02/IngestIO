import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobError, PermanentJobError } from '@ingestio/lib/errors';
import {
  GeminiRateLimitError,
  GeminiUnavailableError,
  extractStructuredJsonFromPdf,
} from '@ingestio/lib/gemini/client';
import { EXTRACTION, GEMINI_KEY, PDF } from './helpers';

function geminiReply(text: string, finishReason = 'STOP'): Response {
  return Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });
}

describe('extractStructuredJsonFromPdf', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const extract = () => extractStructuredJsonFromPdf({ pdf: PDF, apiKey: GEMINI_KEY });
  const extractError = () => extract().then(() => undefined, (err: unknown) => err);

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  async function sentRequest() {
    fetchMock.mockResolvedValue(geminiReply(JSON.stringify(EXTRACTION)));
    await extract();
    const [url, init] = fetchMock.mock.calls[0]!;
    return {
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    };
  }

  it("sends the user's key as a header and nowhere else", async () => {
    const { url, headers, body } = await sentRequest();
    expect(headers.get('x-goog-api-key')).toBe(GEMINI_KEY);
    expect(url).not.toContain(GEMINI_KEY);
    expect(new URL(url).search).toBe('');
    expect(JSON.stringify(body)).not.toContain(GEMINI_KEY);
  });

  // Gemini 3.6+ ignores these and will reject them with a 400 in a future release.
  it.each(['temperature', 'topP', 'topK'])('does not send %s', async (param) => {
    const { body } = await sentRequest();
    expect(body.generationConfig).not.toHaveProperty(param);
  });

  it('sends the PDF inline and asks for the extraction schema', async () => {
    const { body } = await sentRequest();
    expect(body.contents[0].parts[1].inline_data).toEqual({
      mime_type: 'application/pdf',
      data: PDF.toString('base64'),
    });
    const format = body.generationConfig.responseFormat.text;
    expect(format.mimeType).toBe('APPLICATION_JSON');
    expect(format.schema).toMatchObject({
      type: 'object',
      required: ['document_type', 'summary', 'fields', 'line_items'],
    });
    expect(format.schema.properties.line_items.items.properties.amount.type).toEqual([
      'string',
      'null',
    ]);
    expect(format.schema).not.toHaveProperty('$schema');
  });

  it('returns the validated object, tolerating markdown fences', async () => {
    fetchMock.mockResolvedValue(geminiReply(`\`\`\`json\n${JSON.stringify(EXTRACTION)}\n\`\`\``));
    await expect(extract()).resolves.toEqual(EXTRACTION);
  });

  it.each([
    ['invalid JSON', '{"summary": "secret contents'],
    ['another shape', '{"summary": "secret contents"}'],
    ['no text', ''],
  ])('retries once on %s, without quoting the document', async (_label, text) => {
    fetchMock.mockResolvedValue(geminiReply(text));
    const error = await extractError();
    expect(error).toBeInstanceOf(JobError);
    expect(error).toMatchObject({ maxAttempts: 2 });
    expect((error as Error).message).not.toContain('secret contents');
  });

  it('names an unusual finish reason in the log message', async () => {
    fetchMock.mockResolvedValue(geminiReply('', 'OTHER'));
    expect(await extractError()).toMatchObject({ message: expect.stringContaining('OTHER') });
  });

  it('drops the characters Postgres rejects, and keeps the rest', async () => {
    const summary = 'a\\u0000b \\ud800c \\udc00d \\ud83d\\ude00 é';
    const text = JSON.stringify({ ...EXTRACTION, summary: 'SUMMARY' }).replace('SUMMARY', summary);
    fetchMock.mockResolvedValue(geminiReply(text));
    await expect(extract()).resolves.toEqual({ ...EXTRACTION, summary: 'ab c d 😀 é' });
  });

  it('retries a timeout only once, even when the body is what hangs', async () => {
    const timeout = new DOMException('The operation timed out', 'TimeoutError');
    const hanging = new Response(new ReadableStream({ start: (stream) => stream.error(timeout) }));
    for (const arrange of [
      () => fetchMock.mockRejectedValueOnce(timeout),
      () => fetchMock.mockResolvedValueOnce(hanging),
    ]) {
      arrange();
      const error = await extractError();
      expect(error).toBeInstanceOf(JobError);
      expect(error).toMatchObject({
        maxAttempts: 2,
        userMessage: expect.stringContaining('too long'),
      });
    }
  });

  it('treats a network error as Gemini being unavailable', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await extractError()).toBeInstanceOf(GeminiUnavailableError);
  });

  it('marks a 429 as rate limited, with the wait Google asks for', async () => {
    fetchMock.mockResolvedValueOnce(new Response('slow down', { status: 429 }));
    const plain = await extractError();
    expect(plain).toBeInstanceOf(GeminiRateLimitError);
    expect(plain).toMatchObject({ retryDelayMs: undefined });

    const details = [
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34.5s' },
    ];
    fetchMock.mockResolvedValueOnce(Response.json({ error: { details } }, { status: 429 }));
    expect(await extractError()).toMatchObject({ retryDelayMs: 34_500 });
  });

  it.each([408, 500, 503, 504])('retries a %i', async (status) => {
    fetchMock.mockResolvedValue(new Response('try later', { status }));
    expect(await extractError()).toBeInstanceOf(GeminiUnavailableError);
  });

  it.each([
    [400, { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] }, 'rejected'],
    [401, {}, 'rejected'],
    [403, { status: 'PERMISSION_DENIED' }, 'rejected'],
    [402, { status: 'RESOURCE_EXHAUSTED' }, 'credit'],
    [400, { status: 'FAILED_PRECONDITION' }, 'billing'],
    [400, { status: 'INVALID_ARGUMENT' }, 'could not process'],
    [404, { status: 'NOT_FOUND' }, 'could not process'],
  ])('does not retry a %i %j', async (status, error, userMessage) => {
    fetchMock.mockResolvedValue(Response.json({ error }, { status }));
    const thrown = await extractError();
    expect(thrown).toBeInstanceOf(PermanentJobError);
    expect(thrown).toMatchObject({ userMessage: expect.stringContaining(userMessage) });
  });

  it('does not retry a blocked or oversized document', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: 'SAFETY' } }));
    expect(await extractError()).toBeInstanceOf(PermanentJobError);
    fetchMock.mockResolvedValueOnce(geminiReply('', 'PROHIBITED_CONTENT'));
    expect(await extractError()).toBeInstanceOf(PermanentJobError);
    fetchMock.mockResolvedValueOnce(geminiReply('{"summary":', 'MAX_TOKENS'));
    expect(await extractError()).toBeInstanceOf(PermanentJobError);
  });

  it('keeps the key out of errors, even where the message is cut off', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(`${'x'.repeat(280)}${GEMINI_KEY} is suspended`, { status: 403 }),
    );
    const rejected = (await extractError()) as Error;
    expect(`${rejected.message}${rejected.stack}`).not.toContain(GEMINI_KEY.slice(0, 12));

    fetchMock.mockRejectedValueOnce(new TypeError(`"${GEMINI_KEY}" is an invalid header value.`));
    const failed = (await extractError()) as Error;
    expect(failed).toBeInstanceOf(JobError);
    expect(`${failed.message}${failed.stack}`).not.toContain(GEMINI_KEY);
  });
});
