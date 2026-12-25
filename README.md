<div align="center">
  <img src="apps/web/public/assets/ingestio-logo.png" alt="" width="96" height="96" />
  <h1>IngestIO</h1>

[![CI](https://github.com/naimr02/IngestIO/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/naimr02/IngestIO/actions/workflows/ci.yml)
</div>

Upload a PDF and get structured JSON back. The API queues the document and responds
right away, a background worker extracts it with Gemini, and the page shows progress
until it is done.

**Live demo:** [ingest-io-web.vercel.app](https://ingest-io-web.vercel.app). Sign in as
a guest and bring your own [Gemini API key](https://aistudio.google.com/apikey).

## How it works

```mermaid
flowchart LR
    Browser -->|"PDF + Gemini key"| API["Next.js API<br/>(Vercel)"]
    API -->|"PDF, job row"| Supabase[("Supabase<br/>Postgres, Storage, Auth")]
    API -->|"job, encrypted key"| Redis[("Upstash Redis<br/>BullMQ")]
    API -.->|"wake-up request"| Worker["Worker<br/>(Render)"]
    Redis --> Worker
    Worker <-->|"PDF / JSON"| Gemini
    Worker -->|"progress, result"| Supabase
    Browser -.->|"polls every 2 s"| API
```

- **Upload checks.** Files are limited to 4 MB, because Vercel rejects request bodies
  over 4.5 MB, and must start with the `%PDF-` magic bytes. Sliding windows in Redis
  allow 5 uploads a minute per user and 15 per IP. A user can have 3 unfinished jobs,
  and new uploads are turned away while 40 jobs are waiting.
- **Bring your own key.** The browser keeps the Gemini key in memory and sends it in the
  `x-gemini-api-key` header. The API encrypts it with AES-256-GCM, bound to the job ID,
  in a Redis entry that expires after an hour. The worker deletes it when the job ends.
  The app never writes it to Postgres, the BullMQ payload or a log.
- **Extraction.** The worker sends the PDF to `gemini-3.8-flash` with a JSON schema and
  checks the reply with Zod: `document_type`, `summary`, `fields[]` and `line_items[]`.
- **Retries.** Each job gets 3 attempts. The waits are 15 s and 60 s when Gemini is
  unavailable, as long as Google asks (or 60 s and 120 s) after a 429, and 2 s and 4 s
  otherwise. Timeouts and unreadable replies get 2 attempts. Errors that would repeat,
  such as a rejected key, fail at once.
- **Data access.** Row-level security lets users read only their own jobs and write
  nothing. The PDF is deleted when its job completes or finally fails.
- **Clean-up.** While it is awake, the worker sweeps every 10 minutes: it fails jobs
  that have not moved for 2 hours and deletes PDFs that an outage left behind.
- **Free hosting.** Render stops a free service after 15 idle minutes, so each upload
  also calls the worker's URL to start it. A status poll does the same, at most every
  2 minutes, when its job has not moved for a minute. A cold start takes about a minute.

**Stack:** Node.js 24, TypeScript 6, Next.js 16, React 19, BullMQ 6, Zod 4, Supabase,
Upstash Redis, Tailwind CSS 4, Vitest and Playwright.

## Layout

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js page and API routes |
| `apps/worker` | Worker start-up, health endpoint and shutdown |
| `workers/docWorker.ts` | The extraction job |
| `lib` | Queue, key encryption, Gemini client, rate limits, Supabase clients |
| `packages/shared` | Types, limits and Zod schemas used by both apps |
| `supabase/migrations` | Database schema, access rules and storage bucket |
| `tests`, `e2e` | Vitest and Playwright tests |

## API

Every route needs `Authorization: Bearer <supabase-access-token>`.

| Route | Returns |
| --- | --- |
| `POST /api/jobs/upload` | `202 { job_id, status }`. Takes a multipart `file` and the `x-gemini-api-key` header. |
| `GET /api/jobs` | `{ jobs }`, the caller's 10 latest |
| `GET /api/jobs/:id` | `{ job_id, status, progress, result, error, created_at, updated_at }` |

```bash
curl http://localhost:3000/api/jobs/upload \
  -H "Authorization: Bearer <supabase-access-token>" \
  -H "x-gemini-api-key: <gemini-api-key>" \
  -F "file=@invoice.pdf"
```

## Run it locally

You need Node.js 22.18 or newer (`.nvmrc` pins 24), a [Supabase](https://supabase.com)
project and an [Upstash](https://upstash.com) Redis database.

1. In Supabase, turn on anonymous sign-ins under Authentication, then run the files
   in `supabase/migrations` in order in the SQL Editor. With the
   [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)
   installed and linked, `npm run db:migrate` does the same.
2. Install the packages and create both `.env` files:

   ```bash
   npm ci
   cp .env.example apps/web/.env
   ```

3. Fill in `apps/web/.env`. [`.env.example`](.env.example) explains each value. Then give
   the worker the same settings with `cp apps/web/.env apps/worker/.env`.
4. Start each app in its own terminal, then open <http://localhost:3000>:

   ```bash
   npm run dev:web
   npm run dev:worker
   ```

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e   # first time: npx playwright install chromium
```

The queue tests need a real Redis and are skipped without one. To include them, run
`docker compose up -d`, then `TEST_REDIS_URL=redis://localhost:6379 npm test`. The
Playwright tests stub Supabase and the API, and leave a stub build in `apps/web/.next`.
CI runs everything on each pull request.

## Deploy

- **Web, on Vercel:** set the root directory to `apps/web`.
- **Worker, on Render:** create a Blueprint from [`render.yaml`](render.yaml). It is a web
  service because Render has no free background workers.
- **Database first:** run any new file in `supabase/migrations` before you deploy the
  code that came with it.
- `BYOK_ENCRYPTION_KEY`, `UPSTASH_REDIS_URL` and, if you set it,
  `SUPABASE_STORAGE_BUCKET` must be identical on both. Set
  `WORKER_WAKE_URL` on Vercel to the worker's public URL.

## Known limits

- Status updates come from polling, not a push channel.
- If saving a finished result fails 3 times, the job extracts again and uses quota again.
- If Redis loses a job, it stays unfinished until the sweep, 2 hours later.
- On Gemini's free tier, Google may use uploaded content to improve its products.

## License

[MIT](LICENSE)
