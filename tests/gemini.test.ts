import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GeminiApiError,
  GeminiRateLimitError,
  extractStructuredJsonFromPdf,
} from '@ingestio/lib/gemini/client';

const API_KEY = 'test-gemini-key';
const pdf = Buffer.from('%PDF-1.7 test');

function geminiReply(text: string): Response {
  return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
}

describe('extractStructuredJsonFromPdf', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('GEMINI_API_KEY', API_KEY);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function sentRequest() {
    fetchMock.mockResolvedValue(geminiReply('{"total":42}'));
    await extractStructuredJsonFromPdf({ pdf });
    const [url, init] = fetchMock.mock.calls[0]!;
    return {
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    };
  }

  it('sends the API key as a header and never in the URL', async () => {
    const { url, headers } = await sentRequest();
    expect(headers.get('x-goog-api-key')).toBe(API_KEY);
    expect(url).not.toContain(API_KEY);
    expect(new URL(url).search).toBe('');
  });

  // Gemini 3.6+ ignores these and will reject them with a 400 in a future release.
  it.each(['temperature', 'topP', 'topK'])('does not send %s', async (param) => {
    const { body } = await sentRequest();
    expect(body.generationConfig).not.toHaveProperty(param);
  });

  it('sends the PDF inline and asks for JSON', async () => {
    const { body } = await sentRequest();
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.contents[0].parts[1].inline_data).toEqual({
      mime_type: 'application/pdf',
      data: pdf.toString('base64'),
    });
  });

  it('returns the parsed object, tolerating markdown fences', async () => {
    fetchMock.mockResolvedValue(geminiReply('```json\n{"total":42}\n```'));
    await expect(extractStructuredJsonFromPdf({ pdf })).resolves.toEqual({ total: 42 });
  });

  it('throws GeminiRateLimitError on a 429', async () => {
    fetchMock.mockResolvedValue(new Response('slow down', { status: 429 }));
    await expect(extractStructuredJsonFromPdf({ pdf })).rejects.toThrow(GeminiRateLimitError);
  });

  it('throws GeminiApiError with the status on other failures', async () => {
    fetchMock.mockResolvedValue(new Response('bad request', { status: 400 }));
    const error = await extractStructuredJsonFromPdf({ pdf }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(GeminiApiError);
    expect(error).toMatchObject({ status: 400 });
  });
});
