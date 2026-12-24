import { MAX_UPLOAD_BYTES } from '@ingestio/shared';
import { expect, test } from './fixtures';

const pdfOfSize = (size: number) => ({
  name: 'scan.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(size)], size),
});

test('accepts a PDF of exactly 4 MB', async ({ ingest }) => {
  await ingest.prepareUpload();
  await ingest.fileInput.setInputFiles(pdfOfSize(MAX_UPLOAD_BYTES));
  await expect(ingest.page.getByText('4.0 MB')).toBeVisible();
  await expect(ingest.startButton).toBeEnabled();
});

for (const { label, file, message } of [
  {
    label: 'a PDF one byte over 4 MB',
    file: pdfOfSize(MAX_UPLOAD_BYTES + 1),
    message: 'File exceeds the 4 MB limit.',
  },
  {
    label: 'a file that is not a PDF',
    file: { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('png') },
    message: 'Only PDF files are supported.',
  },
  { label: 'an empty file', file: pdfOfSize(0), message: 'That file is empty.' },
]) {
  test(`rejects ${label} without uploading it`, async ({ backend, ingest }) => {
    await ingest.prepareUpload();
    await ingest.fileInput.setInputFiles(file);
    await expect(ingest.alert).toHaveText(message);
    await expect(ingest.startButton).toBeDisabled(); // the earlier file is gone too
    expect(backend.uploads).toEqual([]);
  });
}

test('accepts a dropped file, which can be removed', async ({ ingest }) => {
  const { page } = ingest;
  await page.goto('/');
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['%PDF-1.4'], 'dropped.pdf', { type: 'application/pdf' }));
    return transfer;
  });
  await page.getByText('Drag & drop a PDF here').dispatchEvent('drop', { dataTransfer });
  await expect(page.getByText('dropped.pdf')).toBeVisible();
  await page.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.getByText('dropped.pdf')).toBeHidden();
});

for (const { label, reply, message } of [
  {
    label: 'the server-side size limit',
    reply: { status: 413, json: { error: 'File exceeds the 4 MB limit.' } },
    message: 'File exceeds the 4 MB limit.',
  },
  {
    label: 'the rate limit',
    reply: {
      status: 429,
      json: { error: 'Too many uploads. Please try again in 42 seconds.' },
    },
    message: 'Too many uploads. Please try again in 42 seconds.',
  },
  {
    label: 'an error without a message',
    reply: { status: 502 },
    message: 'Request failed (HTTP 502).',
  },
  {
    label: 'a lost connection',
    reply: 'network-error' as const,
    message: 'Network error: could not reach the server. Please try again.',
  },
]) {
  test(`shows ${label} and keeps the form filled in`, async ({ backend, ingest }) => {
    await ingest.prepareUpload();
    backend.uploadReply = reply;
    await ingest.startButton.click();
    await expect(ingest.alert).toHaveText(message);
    await expect(ingest.job).toBeHidden();
    await expect(ingest.startButton).toBeEnabled();
  });
}
