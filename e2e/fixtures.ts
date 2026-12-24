import path from 'node:path';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { FakeBackend } from './backend';

export { expect };

export const SAMPLE_PDF = path.join(__dirname, 'fixtures/sample.pdf');
/** Deliberately not the `AIza…` format: AI Studio issues others too. */
export const GEMINI_KEY = 'AQ.e2e_user-supplied_key-0123456789';
export const POLL_INTERVAL_MS = 2000;

export class IngestPage {
  readonly guestButton: Locator;
  readonly keyField: Locator;
  readonly fileInput: Locator;
  readonly startButton: Locator;
  readonly job: Locator;
  readonly result: Locator;
  readonly history: Locator;
  readonly alert: Locator;

  constructor(readonly page: Page) {
    this.guestButton = page.getByRole('button', { name: 'Try as guest' });
    this.keyField = page.getByLabel('Gemini API key');
    this.fileInput = page.getByLabel('Upload a PDF');
    this.startButton = page.getByRole('button', { name: 'Start extraction' });
    this.job = page.getByRole('region', { name: /^Job / });
    this.result = page.getByRole('region', { name: 'Extracted JSON' });
    this.history = page.getByRole('region', { name: 'Recent extractions' });
    // Next.js adds an empty alert of its own, for announcing route changes.
    this.alert = page.locator('[role="alert"]:not(#__next-route-announcer__)');
  }

  async signIn(): Promise<void> {
    await this.page.goto('/');
    await this.guestButton.click();
    await expect(this.page.getByText('Guest session active')).toBeVisible();
  }

  /** Sign in and fill the form, ready to press the button. */
  async prepareUpload(): Promise<void> {
    await this.signIn();
    await this.keyField.fill(GEMINI_KEY);
    await this.fileInput.setInputFiles(SAMPLE_PDF);
    await expect(this.startButton).toBeEnabled();
  }

  async upload(): Promise<void> {
    await this.prepareUpload();
    await this.startButton.click();
    await expect(this.job).toContainText('Pending');
  }
}

export const test = base.extend<{ backend: FakeBackend; ingest: IngestPage }>({
  // Automatic, so no test can reach a real service or miss a page error.
  backend: [
    async ({ page }, provide) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => {
        // The browser logs every 4xx and 5xx reply, which many tests cause on purpose.
        const isFailedRequest = message.text().startsWith('Failed to load resource');
        if (message.type() === 'error' && !isFailedRequest) problems.push(message.text());
      });
      const backend = new FakeBackend();
      await backend.install(page);
      await provide(backend);
      expect(problems, 'uncaught, console or hydration errors').toEqual([]);
    },
    { auto: true },
  ],
  ingest: async ({ page }, provide) => provide(new IngestPage(page)),
});
