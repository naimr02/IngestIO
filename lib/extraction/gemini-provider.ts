import { extractStructuredJsonFromPdf } from '@ingestio/lib/gemini/client';
import type { ExtractionInput, ExtractionProvider } from './provider';

export class GeminiExtractionProvider implements ExtractionProvider {
  extract(input: ExtractionInput) {
    return extractStructuredJsonFromPdf(input);
  }
}
