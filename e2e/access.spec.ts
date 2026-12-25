import { expect, test, GEMINI_KEY, POLL_INTERVAL_MS } from './fixtures';

const JOB_URL = '/api/jobs/3f2b8c1e-5d4a-4c6b-9e7f-1a2b3c4d5e6f';

// The `request` fixture bypasses the stubs, so these reach the real route handlers.
test.describe('the real API', () => {
  test('answers 401 without a token', async ({ request }) => {
    const replies = await Promise.all([
      request.get('/api/jobs'),
      request.get(JOB_URL),
      request.post('/api/jobs/upload', {
        headers: { 'x-gemini-api-key': GEMINI_KEY },
        multipart: {
          file: { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
        },
      }),
    ]);
    for (const reply of replies) {
      expect(reply.status(), reply.url()).toBe(401);
      expect(await reply.json()).toEqual({ error: 'unauthorized' });
    }
  });

  test('answers 401 for a token that is not one', async ({ request }) => {
    const headers = { Authorization: 'Bearer not-a-jwt' };
    for (const url of ['/api/jobs', JOB_URL]) {
      expect((await request.get(url, { headers })).status(), url).toBe(401);
    }
  });
});

test('a visitor without a session is asked to sign in, and calls no API', async ({
  backend,
  ingest,
}) => {
  await ingest.page.goto('/');
  await expect(ingest.guestButton).toBeVisible();
  await ingest.keyField.fill(GEMINI_KEY);
  await expect(ingest.startButton).toBeDisabled();
  await expect(ingest.history).toBeHidden();
  expect(backend.apiRequests).toEqual([]);
});

test('guest sign-in survives a reload', async ({ ingest }) => {
  await ingest.signIn();
  await expect(ingest.guestButton).toBeHidden();
  await ingest.page.reload();
  await expect(ingest.page.getByText('Guest session active')).toBeVisible();
});

test('a failed sign-in says why and can be retried', async ({ backend, ingest }) => {
  backend.signInReply = {
    status: 422,
    json: { code: 'anonymous_provider_disabled', message: 'Anonymous sign-ins are disabled' },
  };
  await ingest.page.goto('/');
  await ingest.guestButton.click();
  await expect(ingest.alert).toHaveText(
    'Guest sign-in failed: Anonymous sign-ins are disabled',
  );

  backend.signInReply = null;
  await ingest.guestButton.click();
  await expect(ingest.page.getByText('Guest session active')).toBeVisible();
  await expect(ingest.alert).toBeHidden();
});

test('a 401 on upload asks for a new session, which then works', async ({ backend, ingest }) => {
  await ingest.prepareUpload();
  backend.validTokens.clear();
  await ingest.startButton.click();
  await expect(ingest.alert).toContainText('Your session has expired');
  await expect(ingest.startButton).toBeDisabled();

  await ingest.guestButton.click();
  await expect(ingest.alert).toBeHidden();
  await ingest.startButton.click(); // the key and the file are still there
  await expect(ingest.job).toContainText('Pending');
});

test('a 503 while checking the session keeps the guest signed in', async ({ backend, ingest }) => {
  const message = 'Sign-in could not be checked. Please try again in a moment.';
  await ingest.prepareUpload();
  backend.uploadReply = { status: 503, json: { error: message } };
  await ingest.startButton.click();
  await expect(ingest.alert).toHaveText(message);
  await expect(ingest.page.getByText('Guest session active')).toBeVisible();
  await expect(ingest.guestButton).toBeHidden();

  backend.uploadReply = null;
  await ingest.startButton.click();
  await expect(ingest.job).toContainText('Pending');
});

test('polling continues with the new token after Supabase refreshes it', async ({
  backend,
  ingest,
}) => {
  backend.tokenLifetimeSeconds = 60;
  await ingest.page.clock.install();
  await ingest.upload();

  const tokenOf = (index: number) => backend.apiRequests.at(index)?.headers()['authorization'];
  const firstToken = tokenOf(-1);
  await ingest.page.clock.fastForward(31_000); // Supabase checks every 30 s
  await expect.poll(() => tokenOf(-1)).not.toBe(firstToken);

  backend.validTokens.delete(firstToken!.replace('Bearer ', ''));
  Object.assign(backend.jobs[0]!, { status: 'processing', progress: 25 });
  await ingest.page.clock.fastForward(POLL_INTERVAL_MS);
  await expect(ingest.job).toContainText('Processing');
  await expect(ingest.alert).toBeHidden();
});
