# Cloud Run Deployment & Production Readiness Guide

This document describes the production architecture, required configuration, external blockers, and deployment procedure for **The Unreliable Narrator (V3)**.

> **Important:** Do not commit secrets or `.env` files to source control. Never deploy or enable paid resources without verifying billing and promotional credits first.

## 1. Current Production Readiness Summary

| Component | Status | Notes |
|---|---|---|
| Container (`Dockerfile`) | Ready | Pinned `node:24-alpine`, non-root `USER node`, `/app/server/data/runtime` owned `700`, `HEALTHCHECK` on `/api/ready`. |
| Graceful Shutdown | Ready | 8-second forced drain timeout closing HTTP connections and database handles cleanly. |
| Readiness & Health Probes | Ready | `GET /api/health` and `GET /api/ready` (pings DB + verifies 7 campaign cases loaded). |
| Production Admin CLI | Ready | Compiled to `dist/provision-admin.js` (no `tsx` needed at runtime). |
| Voice Permissions Policy | Ready | `Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=()`. |
| Server-side Gemini Isolation | Ready | `GEMINI_API_KEY` stays strictly server-side with secret redaction, fallback logging, and fatal-error cooldown. |
| Durable Production Database | **Code Ready — Driver & Host Required** | Full PostgreSQL pool client, advisory-locked migrations (`v1`–`v5`), and all 4 repositories (`profile`, `session`, `account`, `room`) are implemented in `server/repositories/postgres*.ts`. Requires installing `pg` (and `@types/pg`) plus supplying `DATABASE_URL` and `DB_PROVIDER=postgres`. |
| Firebase Google Sign-In | **External Setup Required** | Local email/password auth + guest mode work fully today. `GET /api/auth/providers` reports honest readiness. Real Google Sign-In requires installing `firebase` + `firebase-admin`, creating a Firebase project, and setting env vars. |
| Multi-instance Co-op SSE | **External Setup Required** | Private Co-op Rooms work on a single instance using SQLite + SSE. Horizontal scaling across multiple Cloud Run instances requires a shared pub/sub broker (e.g. Redis / Cloud Memorystore) plus PostgreSQL. |

## 2. Environment Variables (Names Only — Never Commit Values)

### Required for Production
- `NODE_ENV` — `production`
- `PORT` — `8080` (default set in `Dockerfile`)
- `APP_URL` — canonical public HTTPS URL (e.g. `https://<service>.a.run.app`)
- `GEMINI_API_KEY` — stored in Secret Manager, injected only into the server container
- `GEMINI_MODEL` — defaults to `gemini-helium`
- `SESSION_SECRET` — strong random 64-hex string stored in Secret Manager

### Database (Neon PostgreSQL Target)
Configured target project metadata (no credentials stored here):
- **Provider:** Neon (Free plan — auto-suspends after inactivity)
- **Region:** AWS Asia Pacific 1 (Singapore) — pair Cloud Run with `asia-southeast1` (or `asia-south1`)
- **Branch / Database / Role:** `production` / `neondb` / `neondb_owner` (Primary compute)

Environment variables:
- `DB_PROVIDER` — `sqlite` (local default), `json` (legacy fallback), or `postgres` (production durable PostgreSQL; **never** falls back silently)
- `SQLITE_PATH` — path for local SQLite file
- `DATABASE_URL` — Neon **pooled** (or direct) connection string (`postgresql://...?sslmode=require`), stored in Secret Manager or local `.env` (never logged or committed)
- `DIRECT_DATABASE_URL` — recommended Neon **direct** (non-`-pooler`) connection string used strictly for advisory-locked DDL migrations (`runPostgresMigrations()`) so session-level locks never collide with PgBouncer transaction pooling
- `DB_POOL_MAX` — max pool connections per instance (default `5`; keep small for Cloud Run, e.g. `3–5`, so `max_instances × DB_POOL_MAX` stays below your Neon connection limit)
- `DB_CONNECT_TIMEOUT_MS` — connection timeout in ms (default `10000` to absorb Neon Free-plan wake-up latency from auto-suspend)
- `DB_IDLE_TIMEOUT_MS` — idle client release timeout in ms (default `30000`)
- `DB_QUERY_TIMEOUT_MS` — query timeout in ms (default `15000`)
- `DB_SSL_MODE` — optional override; TLS (`rejectUnauthorized: true`) is **automatically enabled** for `*.neon.tech` endpoints, `sslmode=require|verify-full|verify-ca` URLs, and all `NODE_ENV=production` runs unless explicitly set to `disable`
- `DB_SSL_REJECT_UNAUTHORIZED` — `true` (default; keep `true` for Neon managed TLS certificates)

## 2B. PostgreSQL Migrations, Live Tests, Backups & Recovery
1. **Installed driver:** `pg` (`^8.23.1`, MIT license) is already installed in `dependencies` (zero native build step). No `@types/pg` is required.
2. **Pooled vs. direct connection guidance:**
   - **Runtime (`DATABASE_URL`):** Use Neon's **pooled** (`-pooler`) URL for high-concurrency / Cloud Run deployments.
   - **Migrations (`DIRECT_DATABASE_URL`):** Use Neon's **direct** (non-`-pooler`) URL because `pg_advisory_lock(84270427)` is a session-level lock.
3. **Standalone pre-startup migration command (run only after configuring `.env` locally):**
   ```bash
   npx tsx server/scripts/migrate-postgres.ts
   ```
   - Safe on repeated runs (`appliedVersions: []`, `skippedVersions: [1,2,3,4,5]`).
   - Startup (`createRepositoriesAsync`) also applies pending migrations automatically under `pg_advisory_lock(84270427)`, using `DIRECT_DATABASE_URL` when present.
4. **Opt-in live PostgreSQL integration verification (run locally only after explicit approval):**
   ```bash
   RUN_LIVE_PG_TESTS=1 npx tsx tests/verify-postgres.ts
   ```
   *(Without `RUN_LIVE_PG_TESTS=1` and `DATABASE_URL`, live write tests are skipped cleanly and only mocked tests run.)*
5. **Backup & recovery (Neon):**
   - Use Neon's branch/PITR restore points before destructive schema operations or major releases.
   - Never run destructive DDL directly against the `production` branch without taking a fresh Neon branch snapshot first.
   - Remember Neon Free-plan computes auto-suspend after idle periods; expect a brief first-query wake-up latency (absorbed by `DB_CONNECT_TIMEOUT_MS=10000`).

### Optional Future Firebase Google Sign-In
- `FIREBASE_PROJECT_ID` — Firebase project ID (backend token verification)
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` — public client web config once enabled

## 3. Local Production Build & Smoke Check

```bash
npm run lint
npm run validate:cases
npm run build
NODE_ENV=production node dist/server.js
```

Verify probes locally:
- `GET http://127.0.0.1:8080/api/health` → `200 OK`
- `GET http://127.0.0.1:8080/api/ready` → `200 OK`, `"ready": true`, `"loadedCases": 7`
- `GET http://127.0.0.1:8080/api/auth/providers` → `200 OK`

Verify container (when Docker is installed):
```bash
docker build -t unreliable-narrator:v3 .
docker run --rm -p 8080:8080 -e NODE_ENV=production -e PORT=8080 unreliable-narrator:v3
```

## 4. Google Cloud Run Deployment (Run Only After Approval & Cost Check)

### ₹0 Personal Spend Checklist
1. Confirm promotional credits are active and linked to the target billing account in Google Cloud Console.
2. Set a budget alert at `$1` (or lowest threshold) before enabling any API.
3. Keep Cloud Run `--min-instances=0`, `--max-instances=1` (while using SQLite/in-process SSE), `--cpu=1`, `--memory=512Mi`.
4. Store `GEMINI_API_KEY` and `SESSION_SECRET` in Secret Manager (check free-tier secret version limits).

### Deployment Command Reference (Do Not Execute Until Approved)
```bash
gcloud run deploy unreliable-narrator \
  --source . \
  --region asia-south1 \
  --platform managed \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --memory 512Mi \
  --set-env-vars NODE_ENV=production,DB_PROVIDER=sqlite,GEMINI_MODEL=gemini-helium \
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SECRET=SESSION_SECRET:latest
```

## 5. Post-Deployment Smoke Tests
1. `GET /api/ready` returns `200` with `database: true`, `cases: true`, `loadedCases: 7`.
2. Landing page renders all 5 chapters on desktop and mobile with zero console/network errors.
3. Start Case 0427, inspect an exhibit, ask Priya a question, check `aiMode`, and verify `/api/investigation/intelligence` returns zero secret keys.
4. Submit accusation (`60/60`) and reveal confession; confirm zero cookie leaks and `Strict-Transport-Security` header on HTTPS.
5. Verify `/api/auth/me` returns `401 AUTH_REQUIRED` cleanly in guest state.

## 6. Rollback Guidance
```bash
gcloud run revisions list --service unreliable-narrator --region asia-south1
gcloud run services update-traffic unreliable-narrator \
  --region asia-south1 \
  --to-revisions <PREVIOUS_HEALTHY_REVISION>=100
```
