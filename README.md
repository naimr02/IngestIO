<div align="center">
  <img src="apps/web/public/assets/ingestio-logo.png" alt="IngestIO Logo" width="120" height="120" />
  <h1>IngestIO</h1>
</div>

**Open-source background document operations platform.** Upload a PDF, get back a
structured JSON extraction — without blocking the request. Multi-tenant uploads
land in Supabase Storage, AI extraction runs on BullMQ workers backed by Upstash
Redis, and job metadata lives in Supabase Postgres.

The entire stack runs on **free tiers** (no credit card required): Supabase
(Postgres + Auth + Storage) and Upstash (serverless Redis). Extraction uses each
user's own Google Gemini API key.

---

## Table of Contents

- [System Architecture](#system-architecture)
- [Why This Project?](#why-this-project)
- [Features](#features)
- [Repository Layout](#repository-layout)
- [API](#api)
- [Worker Pipeline](#worker-pipeline)
- [Queue Pipeline](#queue-pipeline)
- [Database](#database)
- [Setup Guide](#setup-guide)
- [Getting Started](#getting-started)
- [Testing](#testing)
- [Security](#security)
- [Roadmap](#roadmap)
- [Contributing](#contributing)

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client
        Web["Web Client / Dashboard"]
    end

    subgraph Next["Next.js App (Node runtime)"]
        Upload["POST /api/jobs/upload"]
        Status["GET /api/jobs, /api/jobs/:id"]
    end

    subgraph Redis["Upstash Redis (BullMQ)"]
        DocsQueue["ingestio.docs"]
        Keys["encrypted Gemini keys (1 h TTL)"]
    end

    subgraph Worker["Node.js Worker (tsx / tsup)"]
        Extractor["doc.extract processor"]
    end

    subgraph AI["Google AI Studio"]
        Gemini["gemini-3.8-flash"]
    end

    subgraph Supabase["Supabase"]
        PG[("Postgres<br/>jobs")]
        Storage[("Storage<br/>PDF objects")]
        Auth["Auth (JWT)"]
    end

    Web -->|"multipart PDF + Bearer token + Gemini key"| Upload
    Upload -->|"insert row (pending)"| PG
    Upload -->|"store object"| Storage
    Upload -->|"encrypt and store"| Keys
    Upload -->|"enqueue doc.extract"| DocsQueue
    Status -->|"live status / progress / result"| PG
    Auth -.->|"verify token"| Upload
    Auth -.->|"verify token"| Status

    DocsQueue -->|"consume"| Extractor
    Extractor -->|"decrypt, delete when done"| Keys
    Extractor -->|"fresh signed URL, delete when done"| Storage
    Extractor -->|"PDF"| Gemini
    Gemini -->|"structured JSON"| Extractor
    Extractor -->|"progress 25/50/100 · result_json"| PG
```

## Why This Project?

**Async background execution.** PDF ingestion and LLM extraction are slow and
bursty — they don't belong on a request/response path. `POST /api/jobs/upload`
returns `202 Accepted` with a `job_id` in milliseconds; the heavy work (download,
Gemini inference, normalization) happens off-request in a worker that scales
horizontally by simply adding more instances. `GET /api/jobs/:id` gives real-time
visibility into progress (25% → 50% → 100%), status, and the final result — with
progress mirrored to both Redis and Postgres so it survives restarts.

**Rate-limit resilience.** LLM APIs throttle aggressively, and a naive retry loop
makes it worse. Every failure is classified: **429s back off 60s → 120s**,
generic transient errors 2s → 4s, max 3 attempts, and jobs that exhaust their
budget are marked `failed`. Failures that would only repeat (a rejected key, any
other 4xx, a blocked document, a corrupt payload) fail immediately.

**Zero-cost hosting.** Every dependency has a generous free tier: Supabase
(Postgres, Auth, Storage — 500 MB database, 1 GB storage), Upstash (256 MB Redis,
500K commands/month), and Gemini (free quota on [some models](https://ai.google.dev/gemini-api/docs/pricing),
billed to the user's own key).
Deploy the Next.js app on Vercel's Hobby plan and run the worker as a single
container on any free-tier host (Railway, Render, Fly.io) — a fully functional
production topology for $0/month.

## Features

- **Multi-tenant by design** — every table is RLS-protected; API routes scope all
  queries to the verified `user.id`.
- **202-async upload API** — validates PDF magic bytes, caps file size (4 MB),
  rolls back storage on failure, and fails the job if it can't be queued.
- **Bring your own key** — the user's Gemini key is encrypted in Redis while the job
  is queued and deleted when it ends. See [Security](#security).
- **Structured extraction** — `gemini-3.8-flash` (configurable via `GEMINI_MODEL`) with a
  fixed JSON schema (`document_type`, `summary`, `fields[]`, `line_items[]`), validated
  with Zod on return.
- **429-aware exponential backoff** — custom BullMQ `backoffStrategy` inspects the
  error class (3 attempts max).
- **Idempotent enqueues** — BullMQ `jobId = ingestio-<row-id>` makes re-submissions
  no-ops.
- **Runtime payload validation** — Zod checks queue payloads before enqueue and
  before processing; malformed payloads fail fast.

## Repository Layout

```
.
├── apps/
│   ├── web/                  Next.js App Router — API routes + UI
│   │   └── app/api/jobs/
│   │       ├── route.ts            GET: the caller's latest jobs
│   │       ├── upload/route.ts     POST: store PDF → insert job → enqueue → 202
│   │       └── [id]/route.ts       GET: live status + progress
│   └── worker/               Worker bootstrap (health server, shutdown)
├── packages/
│   └── shared/               Shared types, limits and Zod schemas
├── workers/
│   └── docWorker.ts          Extraction worker: download → Gemini → persist → clean up
├── lib/
│   ├── queue/docQueue.ts     BullMQ queue, 429-aware backoff strategy
│   ├── gemini/client.ts      Gemini REST client (structured JSON extraction)
│   ├── byok.ts               Encrypts, stores and deletes users' Gemini keys
│   ├── errors.ts             Retryable and permanent job errors
│   ├── rate-limit.ts         Upload limits per user and per IP
│   ├── supabase/admin.ts     Service-role client
│   └── api/                  Auth and response helpers for API routes
├── tests/                    Vitest suites
├── supabase/
│   └── migrations/
│       ├── 001_init.sql      Initial schema (RLS enabled)
│       └── 002_harden.sql    Read-only RLS, drops webhooks, creates the bucket
├── .env.example              Environment variables for both apps
└── package.json              npm workspaces monorepo root
```

## API

All routes require `Authorization: Bearer <supabase-access-token>` (the user's
session JWT). Users only ever see their own rows.

| Route               | Method | Description                                                    |
| ------------------- | ------ | -------------------------------------------------------------- |
| `/api/jobs/upload`  | POST   | Multipart `file` field; returns `202 { job_id, status }`       |
| `/api/jobs`         | GET    | `{ jobs }`: the caller's 10 latest jobs, newest first          |
| `/api/jobs/:id`     | GET    | Live `{ job_id, status, progress, result, error, timestamps }` |

Uploads also need the user's Gemini key in an `x-gemini-api-key` header. The upload
route validates PDF magic bytes, caps files at 4 MB (Vercel rejects bodies over
4.5 MB), rolls back the stored object if the job insert fails, and marks the row
`failed` if enqueueing fails.

| Status | Meaning                                                            |
| ------ | ------------------------------------------------------------------ |
| 400    | Missing or malformed key, or the file is missing, empty or no PDF  |
| 401    | Missing or invalid access token                                    |
| 413    | File over 4 MB                                                     |
| 429    | Over 5 uploads a minute per user or 15 per IP; see `Retry-After`   |
| 503    | The job could not be queued                                        |

## Worker Pipeline

Per `doc.extract` job: mark `processing` → fetch a fresh 60s signed URL →
download the PDF → `progress 25%` → decrypt the user's key and send the PDF to
`gemini-3.8-flash` (structured JSON) → `progress 50%` → persist `result_json` +
`100%` → delete the PDF and the key. Progress is written to **both** Redis
(`job.updateProgress`) and Postgres, so `GET /api/jobs/:id` reflects it in real time.
Failures re-throw so the queue's backoff policy applies, including a failed write of
the result. A job that already finished is never extracted again.

## Queue Pipeline

One queue, `ingestio.docs`, carrying `doc.extract` jobs.

### Retry & Backoff

Exponential backoff, max **3 attempts**, via a custom `backoffStrategy` (BullMQ's
built-in strategies can't inspect the error, so 429s get their own schedule):

| Failure type          | Delays between attempts | Total wait |
| --------------------- | ----------------------- | ---------- |
| Generic (5xx, network)| 2s → 4s                 | ~6s        |
| Rate-limited (429)    | 60s → 120s              | ~3 min     |
| Permanent (other 4xx) | no retry                | none       |

### Failure Routing

BullMQ emits `failed` after every failed attempt; the worker only acts on the
final one (`attemptsMade >= opts.attempts` or an unrecoverable error), when it
marks the `jobs` row `failed` with a short message for the user, then deletes the PDF
and the key. The detail goes to the worker log only. `removeOnComplete` /
`removeOnFail` cap retained job history so the free Upstash tier doesn't fill up.

### Idempotency

The BullMQ `jobId` is derived from the `jobs` row PK (`ingestio-<id>`; hyphen, since
BullMQ forbids colons in custom jobIds), so
re-enqueuing the same document is a no-op.

## Database

- **`jobs`** — `id`, `user_id` (FK → `auth.users`, cascade delete), `status`
  (`pending | processing | completed | failed`), `payload_url` (storage object
  path), `progress` (0–100), `result_json` (jsonb), `error`, timestamps. Indexed
  on `(user_id, created_at desc)`.
- **RLS** — signed-in users can read their own rows and write nothing. The worker and
  API routes write via the service-role key, which bypasses RLS; the `anon` role gets
  no grants.
- **Storage** — a private `documents` bucket that itself accepts only PDFs up to 4 MB.

> `user_id` referencing `auth.users` is Supabase-specific; for a standalone
> Postgres deployment, swap in your own users table.

## Setup Guide

All three services have free tiers — no credit card required.

### 1. Supabase (Postgres, Auth, Storage)

1. Go to [supabase.com](https://supabase.com) → **Start your project** → sign in
   with GitHub.
2. Create an organization (free plan), then **New project**: pick a name, a
   region close to your users, and set a database password.
3. Once provisioned, open **Project Settings → API** and copy:
   - **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
   - **anon public** key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - **service_role secret** key → `SUPABASE_SERVICE_ROLE_KEY` (server-only!)
4. Apply the schema (either way works):
   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npm run db:migrate        # runs `supabase db push`
   ```
   …or run the files in `supabase/migrations/` in order in the **SQL Editor** in the
   dashboard. On a database that already has data, read the top of `002_harden.sql`
   first: it drops the unused `webhooks` table.
5. Users authenticate with Supabase Auth (email OTP, magic link, etc.). The
   client's access-token JWT goes in the `Authorization: Bearer …` header.

### 2. Upstash (Redis for BullMQ)

1. Go to [upstash.com](https://upstash.com) → sign up (GitHub) → **Create
   database**.
2. Name it, pick a region (TLS is on by default). From the **Connect** tab copy:
   - **Redis URL** (`rediss://default:…`) → `UPSTASH_REDIS_URL`
   - **REST URL** → `UPSTASH_REDIS_REST_URL`
   - **REST Token** → `UPSTASH_REDIS_REST_TOKEN`
3. Free tier: 256 MB and 500K commands/month. The queue caps retained job history
   (`removeOnComplete`/`removeOnFail`) to stay comfortably inside it.

### 3. Google AI Studio (Gemini)

1. Go to [aistudio.google.com](https://aistudio.google.com) → sign in → **Get
   API key**.
2. Choose a Google Cloud project (or create one) → **Create API key**.
3. Paste it into the page, or send it as the `x-gemini-api-key` header. It is not a
   server setting: every user brings their own. Check Google's
   [pricing page](https://ai.google.dev/gemini-api/docs/pricing) for which models
   have a free tier. On the free tier Google may use the content to improve its
   products.
4. Optional: set `GEMINI_MODEL` on the worker to pin a different model (e.g.
   `models/gemini-3.8-flash` is also accepted — a leading `models/` prefix is
   stripped automatically). Defaults to `gemini-3.8-flash`.

### 4. Key encryption and worker wake-up

1. Generate `BYOK_ENCRYPTION_KEY` and set the **same** value on web and worker:
   ```bash
   node -p "require('crypto').randomBytes(32).toString('base64')"
   ```
2. If the worker's host stops idle services (Render's free tier does), set
   `WORKER_WAKE_URL` on the web app to the worker's public URL.

## Getting Started

Requires Node 22.18 or newer (`.nvmrc` pins 24).

```bash
npm install

cp .env.example apps/web/.env
cp .env.example apps/worker/.env
# fill in the values from the Setup Guide above

npm run db:migrate   # or run supabase/migrations/*.sql in the SQL Editor

npm run dev:worker   # BullMQ worker (tsx watch)
npm run dev:web      # Next.js on :3000
```

Upload a document:

```bash
curl -X POST http://localhost:3000/api/jobs/upload \
  -H "Authorization: Bearer <supabase-access-token>" \
  -H "x-gemini-api-key: <your-gemini-api-key>" \
  -F "file=@invoice.pdf"            # → 202 { "job_id": "...", "status": "pending" }

curl http://localhost:3000/api/jobs/<job_id> \
  -H "Authorization: Bearer <supabase-access-token>"   # → live status/progress
```

## Testing

[Vitest](https://vitest.dev) suites live in `tests/`:

```bash
npm test                 # run all suites
npm run test:watch       # watch mode
```

Covered: the API routes, upload limits, rate limiting, key encryption and deletion,
Gemini requests and errors, and the worker's failure handling. A run from upload to
result through real BullMQ is skipped unless `TEST_REDIS_URL` is set:

```bash
docker compose up -d
TEST_REDIS_URL=redis://localhost:6379 npm test
```

Lint with `npm run lint`, and typecheck the root and all workspaces with
`npm run typecheck`.

## Security

- **No secrets in the repo** — all keys come from environment variables
  (`.env.example` only contains placeholders); `.gitignore` excludes `.env`,
  `.env.local`, and `node_modules/`.
- **Your Gemini key** — sent only in a request header and held only in memory in the
  browser. It is encrypted with AES-256-GCM, bound to its job, in a Redis entry that
  expires after an hour and is deleted as soon as the job ends. It is never written
  to Postgres, the BullMQ job or a log.
- **Your documents** — each PDF is deleted when its job completes or finally fails.
- **Read-only RLS** — users can only read their own rows, never write them; the
  service-role key is used exclusively server-side and never shipped to the
  browser.
- **Upload rate limiting** — sliding windows (5/min per user, 15/min per IP) backed by
  Upstash Redis return `429` with `Retry-After` and `X-RateLimit-*` headers.
- **Strict HTTP headers** — `X-Frame-Options: DENY`, `X-Content-Type-Options:
  nosniff`, `Referrer-Policy`, HSTS, and `Permissions-Policy` are applied to
  every route.
- **Sanitized worker logs** — credentials, API keys, and bearer tokens are
  masked before anything reaches stdout/log drains.
- **Fail-fast payloads** — malformed queue payloads fail immediately
  (`UnrecoverableError`), skipping wasteful retries.
- **Rate-limit hygiene** — 429s get their own long backoff schedule instead of
  hammering the provider.

## Roadmap

- Upload UI + dashboard with live progress (Supabase Realtime on `jobs`)
- `supabase gen types typescript` for typed DB clients
- Storage cleanup job for orphaned payloads

## Contributing

Contributions are welcome. Before opening a PR: `npm run lint`,
`npm run typecheck` and `npm test`. Keep changes focused, document new
environment variables in `.env.example`, and add tests for anything touching queue payloads.

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file
for details.
