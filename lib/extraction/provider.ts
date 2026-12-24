import type { ExtractionResult } from '@ingestio/shared';

export interface ExtractionInput {
  pdf: Buffer;
  /** The user's own provider key. Never log it. */
  apiKey: string;
  mimeType?: string;
}

/** Extraction provider interface — swap implementations without changing callers. */
export interface ExtractionProvider {
  extract(input: ExtractionInput): Promise<ExtractionResult>;
}
