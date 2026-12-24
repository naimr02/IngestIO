import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test, GEMINI_KEY } from './fixtures';

const LONG_NAME = `${'a-very-long-file-name-'.repeat(8)}.pdf`;
const PDF_BUFFER = Buffer.from('%PDF-1.4');

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => ({ id, targets: nodes.map((n) => n.target) }))).toEqual(
    [],
  );
}

test('has no detectable accessibility problems before sign-in', async ({ ingest, page }) => {
  await page.goto('/');
  await expect(ingest.guestButton).toBeVisible();
  await page.getByText('How it works').click();
  await expectAccessible(page);
});

test('has no detectable accessibility problems with jobs and errors on screen', async ({
  backend,
  ingest,
  page,
}) => {
  backend.addJob();
  backend.addJob({ status: 'processing', progress: 50 });
  backend.addJob({ status: 'failed', error: 'The PDF could not be read.' });
  backend.addJob({
    status: 'completed',
    progress: 100,
    result: { fields: Array.from({ length: 60 }, (_, i) => ({ name: `field_${i}`, value: 'x' })) },
  });
  await ingest.signIn();
  await ingest.keyField.fill('bad key');
  await ingest.keyField.blur();
  await ingest.fileInput.setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('png'),
  });
  await ingest.history.getByRole('button').first().click();
  await expect(ingest.result).toBeVisible();
  await expect(ingest.alert).toHaveCount(2);
  await expectAccessible(page);

  await ingest.history.getByRole('button').nth(1).click();
  await expect(ingest.job).toContainText('Failed');
  await expectAccessible(page);
});

for (const width of [320, 768, 1280]) {
  test(`does not scroll sideways at ${width} px`, async ({ backend, ingest, page }) => {
    await page.setViewportSize({ width, height: 800 });
    backend.addJob({
      status: 'completed',
      progress: 100,
      result: { summary: 'x'.repeat(500) },
    });
    await ingest.signIn();
    await page.getByText('How it works').click();
    await ingest.fileInput.setInputFiles({
      name: LONG_NAME,
      mimeType: 'application/pdf',
      buffer: PDF_BUFFER,
    });
    await ingest.history.getByRole('button').first().click();
    await expect(ingest.result).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
}

test('works with the keyboard alone', async ({ ingest, page }) => {
  // Listen from the start: Playwright needs a moment before it can catch the picker.
  const chooser = page.waitForEvent('filechooser');
  await page.goto('/');
  await ingest.guestButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Guest session active')).toBeVisible();

  await ingest.keyField.focus();
  await page.keyboard.insertText(GEMINI_KEY);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Google AI Studio' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(ingest.fileInput).toBeFocused();

  await page.keyboard.press('Enter');
  await (await chooser).setFiles({
    name: 'a.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BUFFER,
  });
  await ingest.startButton.focus();
  await page.keyboard.press('Enter');
  await expect(ingest.job).toContainText('Pending');
});
