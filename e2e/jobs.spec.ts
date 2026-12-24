import { expect, test, POLL_INTERVAL_MS } from './fixtures';

const RESULT = { document_type: 'invoice', summary: 'An invoice.', fields: [], line_items: [] };

test.beforeEach(async ({ page }) => {
  await page.clock.install(); // so tests can skip the wait between polls
});

test('follows a job from upload to result', async ({ backend, ingest, page }) => {
  await ingest.upload();
  const progress = ingest.job.getByRole('progressbar');
  await expect(ingest.job).toContainText('Waiting for the worker');
  await expect(progress).toHaveAttribute('aria-valuenow', '0');
  await expect(ingest.startButton).toBeDisabled();

  Object.assign(backend.jobs[0]!, { status: 'processing', progress: 25 });
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.job).toContainText('Processing');
  await expect(progress).toHaveAttribute('aria-valuenow', '25');
  await expect(ingest.history).toContainText('Processing');

  Object.assign(backend.jobs[0]!, { status: 'completed', progress: 100, result: RESULT });
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.job).toContainText('Completed');
  await expect(ingest.history).toContainText('Completed');
  expect(JSON.parse(await ingest.result.innerText())).toEqual(RESULT);

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy JSON' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(RESULT);

  const requestCount = backend.apiRequests.length;
  await page.clock.runFor(POLL_INTERVAL_MS * 3);
  expect(backend.apiRequests).toHaveLength(requestCount); // polling has stopped
});

test('shows why a job failed and allows another upload', async ({ backend, ingest, page }) => {
  await ingest.upload();
  Object.assign(backend.jobs[0]!, { status: 'failed', error: 'The PDF could not be read.' });
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.job).toContainText('Failed');
  await expect(ingest.alert).toHaveText('The PDF could not be read.');
  await expect(ingest.result).toBeHidden();

  await ingest.fileInput.setInputFiles({
    name: 'next.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });
  await expect(ingest.startButton).toBeEnabled();
});

test('resumes a running job after a reload', async ({ backend, ingest, page }) => {
  await ingest.upload();
  Object.assign(backend.jobs[0]!, { status: 'processing', progress: 50 });
  await page.reload();
  await expect(ingest.job).toContainText('Processing');

  Object.assign(backend.jobs[0]!, { status: 'completed', progress: 100, result: RESULT });
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.result).toBeVisible();
});

test('opens jobs from the history, and follows one that is running', async ({
  backend,
  ingest,
  page,
}) => {
  const done = backend.addJob({ status: 'completed', progress: 100, result: RESULT });
  const running = backend.addJob({ status: 'processing', progress: 50 });
  await ingest.signIn();
  const view = (jobId: string) =>
    page.getByRole('button', { name: `View job ${jobId.slice(0, 8)}` }).click();

  await view(done.job_id);
  await expect(ingest.result).toBeVisible();

  await view(running.job_id);
  await expect(ingest.job).toContainText('Processing');
  await expect(ingest.result).toBeHidden();
  Object.assign(running, { status: 'completed', progress: 100, result: RESULT });
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.job).toContainText('Completed');

  await page.getByRole('button', { name: 'Clear this job' }).click();
  await expect(ingest.job).toBeHidden();
});

for (const { label, reply } of [
  { label: 'a server error', reply: { status: 500, json: { error: 'failed to fetch job' } } },
  { label: 'a lost connection', reply: 'network-error' as const },
]) {
  test(`keeps polling through ${label}`, async ({ backend, ingest, page }) => {
    await ingest.upload();
    backend.statusReply = reply;
    await page.clock.fastForward(POLL_INTERVAL_MS);
    await expect(ingest.alert).toHaveText('Could not check the job status. Retrying…');

    backend.statusReply = null;
    Object.assign(backend.jobs[0]!, { status: 'processing', progress: 25 });
    await page.clock.fastForward(POLL_INTERVAL_MS);
    await expect(ingest.job).toContainText('Processing');
    await expect(ingest.alert).toBeHidden();
  });
}

test('gives up on a job that no longer exists', async ({ backend, ingest, page }) => {
  await ingest.upload();
  backend.jobs = [];
  await page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.alert).toContainText('Job not found');
  await expect(ingest.job).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('active_job_id'))).toBeNull();
});

test('the history has empty and error states', async ({ backend, ingest, page }) => {
  backend.listReply = { status: 500, json: { error: 'failed to list jobs' } };
  await ingest.signIn();
  await expect(ingest.history).toContainText('Could not load your recent jobs.');

  backend.listReply = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(ingest.history).toContainText('No extractions yet.');
  await expect(ingest.alert).toBeHidden();
});
