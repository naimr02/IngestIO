import { expect, test, GEMINI_KEY } from './fixtures';

test('explains where to get a key and how it is handled', async ({ ingest }) => {
  await ingest.page.goto('/');
  await expect(ingest.keyField).toHaveAttribute('type', 'password');
  await expect(ingest.keyField).toHaveAttribute('autocomplete', 'off');
  await expect(ingest.keyField).toHaveAccessibleDescription(/deleted when the job ends/);
  await expect(ingest.keyField).toHaveAccessibleDescription(/free tier, Google may use/);
  await expect(ingest.page.getByRole('link', { name: 'Google AI Studio' })).toHaveAttribute(
    'href',
    'https://aistudio.google.com/api-keys',
  );
});

test('reports a malformed key once the field is left', async ({ ingest }) => {
  await ingest.prepareUpload();
  await ingest.keyField.fill('too short');
  await expect(ingest.startButton).toBeDisabled();
  await ingest.keyField.blur();
  await expect(ingest.alert).toContainText('doesn’t look like a Gemini API key');
  await expect(ingest.keyField).toHaveAttribute('aria-invalid', 'true');

  await ingest.keyField.fill(GEMINI_KEY);
  await expect(ingest.alert).toBeHidden();
  await expect(ingest.startButton).toBeEnabled();

  await ingest.page.getByRole('button', { name: 'Clear key' }).click();
  await expect(ingest.keyField).toHaveValue('');
  await expect(ingest.startButton).toBeDisabled();
});

test('sends the key in the upload header and nowhere else', async ({ backend, ingest }) => {
  const { page } = ingest;
  await ingest.prepareUpload();
  await ingest.keyField.fill(`  ${GEMINI_KEY} `);
  await ingest.startButton.click();
  await expect(ingest.job).toBeVisible();
  // Wait for a status request too, so the checks below cover one.
  await expect.poll(() => backend.apiRequests.at(-1)?.url()).not.toContain('/upload');

  expect(backend.uploads).toHaveLength(1);
  for (const request of backend.requests) {
    const isUpload = backend.uploads.includes(request);
    const { 'x-gemini-api-key': keyHeader, ...headers } = request.headers();
    expect(keyHeader, request.url()).toBe(isUpload ? GEMINI_KEY : undefined);
    expect(JSON.stringify(headers)).not.toContain(GEMINI_KEY);
    expect(request.url()).not.toContain(GEMINI_KEY);
    expect(request.postDataBuffer()?.includes(GEMINI_KEY) ?? false).toBe(false);
  }

  const stored = await page.evaluate(async () =>
    JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      document.cookie,
      window.location.href,
      window.history.state,
      await indexedDB.databases(),
    ]),
  );
  expect(stored).toContain('active_job_id'); // proves that storage was read
  expect(stored).not.toContain(GEMINI_KEY);

  await page.reload();
  await expect(ingest.keyField).toHaveValue('');
});

test('shows the reason when the API or Google rejects the key', async ({ backend, ingest }) => {
  await ingest.prepareUpload();
  backend.uploadReply = { status: 400, json: { error: 'Gemini API key is malformed' } };
  await ingest.startButton.click();
  await expect(ingest.alert).toHaveText('Gemini API key is malformed');

  backend.uploadReply = null;
  await ingest.startButton.click();
  await expect(ingest.job).toContainText('Pending');
  Object.assign(backend.jobs[0]!, {
    status: 'failed',
    error: 'Your Gemini API key was rejected.',
  });
  await expect(ingest.alert).toHaveText('Your Gemini API key was rejected.');
});
