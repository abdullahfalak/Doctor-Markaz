# Doctor Markaz — Staging Deployment & Configuration Guide

> **Product Scope:** Peshawar, Pakistan only.
> **Security Rule:** Never commit real credentials, tokens, database URLs, or `.env` files. Only environment variable **names** are listed below.

---

## 1. Implementation vs External Readiness Status

### Code Implemented in Repository
- Express 5 MVC backend (`backend/app.js`, `backend/server.js`) with Socket.IO `/video-signaling` support, `SIGTERM`/`SIGINT` graceful shutdown with safety timeout, `/api/health` liveness, and `/api/ready` database readiness check.
- Production `JWT_SECRET` startup validation (`backend/config/env.js`), strict production CORS via `ALLOWED_ORIGINS` (`backend/app.js`), and session-fingerprint (`sv`) revocation (`backend/middleware/authMiddleware.js`).
- Next.js 16 App Router frontend (`frontend/`) with `error.tsx`, `global-error.tsx`, `/privacy`, `/terms`, and Peshawar-only directory filtering (`backend/utils/locationUtils.js`).
- GitHub Actions cron workflows reading `BACKEND_BASE_URL` and `CRON_SECRET` ([`.github/workflows/pmdc-expiry.yml`](../.github/workflows/pmdc-expiry.yml), [`.github/workflows/appointment-reminders.yml`](../.github/workflows/appointment-reminders.yml)).

### External Account Setup Required
- Stateful Node.js hosting provider for `backend/` (supporting long-lived WebSocket/Socket.IO connections — e.g., Railway, Render, Fly.io, or VPS).
- Vercel project for `frontend/`.
- Neon PostgreSQL project with staging branch + automated snapshot/PITR retention.
- Cloudinary account for profile images and private `authenticated` verification documents.
- Metered TURN account for cross-network WebRTC NAT traversal.

### External Configuration Required
- Environment variables on stateful Node host, Vercel frontend, and GitHub Actions repository secrets (`BACKEND_BASE_URL`, `CRON_SECRET`).
- Neon migration parity verification + applying pending migrations in dependency order on staging branch.
- Owner confirmation of legal entity, registered Peshawar address, and support contact placeholders in [`frontend/app/privacy/page.tsx`](../frontend/app/privacy/page.tsx) and [`frontend/app/terms/page.tsx`](../frontend/app/terms/page.tsx).

### Not Verified
- Live Neon production/staging schema parity.
- Live external two-network (`4G/CGNAT` ↔ Wi-Fi) WebRTC call through staging TURN.
- Live Cloudinary `type: "authenticated"` private PDF delivery on target account.
- Live GitHub Actions scheduled cron execution against remote stateful backend.
- Neon backup/restore drill and multi-user load benchmark.

---

## 2. Hosting Architecture Requirements

### Backend (Stateful Node.js Process Required)
- **Why Vercel serverless cannot host the full backend:** `backend/server.js` binds an `http.Server` and Socket.IO `/video-signaling` namespace only when `DISABLE_SERVER_LISTEN !== "true"` and `VERCEL` / `VERCEL_ENV` are **unset**. Persistent Socket.IO rooms and server-pushed video call state require a continuously running stateful Node.js process (`npm start` → `node server.js` inside `backend/`).
- Ensure `VERCEL` is unset on the backend host, Node.js `>=20` is selected, WebSockets are enabled, and `>=4 MB` request bodies are permitted.
- **Graceful Shutdown & Process Lifecycle:** `backend/server.js` traps `SIGTERM` and `SIGINT`, marks the app as shutting down (returning HTTP `503` on `/api/ready` and pausing new `/api/cron/*` triggers), closes Socket.IO sockets and idle HTTP connections, drains the PostgreSQL pool (`pool.end()`), and enforces a `10s` safety timeout.
- **Single-Instance Limitation:** `express-rate-limit` (`backend/middleware/rateLimitMiddleware.js`) and Socket.IO currently use in-memory stores. Run `1` instance during controlled pilot; add sticky sessions + Redis/Upstash adapters before horizontal scaling.

### Frontend (Vercel)
- Deploy `frontend/` to Vercel with root directory `frontend`.
- Required public variable:
  - `NEXT_PUBLIC_API_URL` — exact HTTPS origin of the deployed stateful backend (no trailing slash), e.g., your staging/production backend URL. Used by both REST `fetch` calls and Socket.IO `/video-signaling` connections (`frontend/lib/api.ts`).

---

## 3. Environment Variables Reference (Names Only)

### Backend Core & Database
- `NODE_ENV` — must be `production` on staging/production backend (`enables` strict `JWT_SECRET`, strict CORS, SSL DB selection, and disables `/uploads` local disk).
- `PORT` — HTTP listening port (set automatically by most PaaS hosts; defaults to `5000`).
- `DATABASE_URL` — primary Neon PostgreSQL connection string (`sslmode=require`). Fallbacks inspected if `DATABASE_URL` is absent: `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `NEON_DATABASE_URL`.
- `DB_POOL_MAX` — optional pool size override (default `10`).

### Authentication, Security & CORS
- `JWT_SECRET` — **required** at production startup (`>=32` characters, non-placeholder, sufficient character diversity; backend aborts startup cleanly if weak or missing).
- `ALLOWED_ORIGINS` — comma-separated list of exact `https://` frontend origins (e.g., Vercel production/staging domain and custom domain). Never set `*`; `localhost` origins are disabled automatically in `NODE_ENV=production`.
- `REQUIRE_SESSION_FINGERPRINT` — optional boolean flag (session `sv` claim validation is already strictly enforced whenever `NODE_ENV=production`).
- `OTP_HMAC_SECRET` — optional until SMS/OTP is enabled (`>=64` characters required when used).

### Cron & Scheduled Jobs
- `CRON_SECRET` — bearer secret shared between the backend and GitHub Actions (`verifyCronSecret` returns HTTP `503` if unset on backend and HTTP `401` on mismatch).

### Cloudinary Uploads & Private Documents
- `CLOUDINARY_CLOUD_NAME` — Cloudinary cloud name (**required** in production; `/api/doctor/upload-image`, `/api/admin/upload-image`, and verification uploads fail with `503` when missing).
- `CLOUDINARY_API_KEY` — Cloudinary API key.
- `CLOUDINARY_API_SECRET` — Cloudinary API secret.
- `CLOUDINARY_ALLOW_PRIVATE_PDF` — keep unset/`false` unless raw authenticated PDF delivery has been verified on the Cloudinary account; otherwise production allows verified `JPG`/`PNG`/`WEBP` verification files (`<=4 MB`) and blocks PDFs with `503`.

### WebRTC / Video Consultation & TURN
- `VIDEO_CONSULTATION_ENABLED` — must be explicitly `"true"` in production/staging to enable video consultation booking & rooms (defaults `false` when unset in `NODE_ENV=production`).
- `VIDEO_PROVIDER` — optional (default `webrtc_p2p`).
- `VIDEO_JOIN_EARLY_MINUTES` — optional join window lead time in minutes (default `30`).
- `VIDEO_JOIN_LATE_MINUTES` — optional join window expiry in minutes (default `180`).
- `WEBRTC_STUN_URLS` — comma-separated `stun:` URLs.
- `WEBRTC_TURN_URLS` — comma-separated `turn:` / `turns:` URLs (UDP, TCP, TLS).
- `WEBRTC_TURN_SHARED_SECRET` — **preferred** HMAC-SHA1 secret for short-lived dynamic TURN credentials (`WEBRTC_TURN_TTL_SECONDS`, default `3600`).
- `WEBRTC_TURN_USERNAME` & `WEBRTC_TURN_CREDENTIAL` — static TURN credential pair (used only when `WEBRTC_TURN_SHARED_SECRET` is unset).

### Deferred Pilot Integrations (Leave Unset Unless Explicitly Integrated)
- SMS/OTP: `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER_ID` (intentionally returns HTTP `503`).
- Online Payments: `ONLINE_PAYMENT_ENABLED`, `ONLINE_PAYMENT_PROVIDER`, `ONLINE_PAYMENT_SECRET_KEY`, `ONLINE_PAYMENT_WEBHOOK_SECRET` (defaults to `Cash at Clinic`).

---

## 4. GitHub Actions Secrets & Cron Workflows

Configure the following **GitHub Repository Secrets** (`Settings → Secrets and variables → Actions`):
1. `BACKEND_BASE_URL` — base HTTPS URL of the stateful backend host (e.g., `https://api-staging.example.com`, with or without trailing slash — workflows strip trailing slashes safely).
2. `CRON_SECRET` — strong random bearer token matching `CRON_SECRET` on the backend.

Active workflows:
- [`.github/workflows/appointment-reminders.yml`](../.github/workflows/appointment-reminders.yml) — runs every 15 minutes (`*/15 * * * *`) → `GET ${BACKEND_BASE_URL}/api/cron/appointment-reminders`
- [`.github/workflows/pmdc-expiry.yml`](../.github/workflows/pmdc-expiry.yml) — runs daily at `19:05 UTC` (`00:05 AM PKT`) → `POST ${BACKEND_BASE_URL}/api/cron/pmdc-expiry`

---

## 5. Health & Readiness Endpoints

| Endpoint | Purpose | Success Response | Failure / Shutdown | Sensitivity |
|---|---|---|---|---|
| `GET /` | Legacy health check | `200` JSON message | N/A | Public, read-only |
| `GET /api/health` | Lightweight process liveness probe | `200` (`status: "ok"`, `uptime_seconds`) | Non-responsive process | Public, no DB query, no secrets |
| `GET /api/ready` | Database readiness probe (`SELECT 1`, 2.5s timeout) | `200` (`status: "ready"`, `ready: true`, `database: "connected"`) | `503` (`ready: false`, `database: "unavailable"`) when DB down/timed out or during shutdown | Public, read-only, never leaks DB URLs/SQL errors/stacks |
| `GET /api/db-test` | Local development diagnostic only | Disabled in `NODE_ENV=production` (`404`) | `404` in production | Never enabled in prod |

Configure your Node hosting platform's readiness/health probe against `GET /api/ready` (or `GET /api/health` for basic container liveness).

---

## 6. Neon Migration & Backup Prerequisites

1. **Create Neon Staging Branch & Verify PITR:** Branch Neon from main before making any schema changes; verify snapshot/point-in-time recovery retention in the Neon Console.
2. **Audit Baseline & `schema_migrations`:** Read [`backend/migrations/README.md`](../backend/migrations/README.md) first. Inspect `public.schema_migrations` and existing constraints in staging before running any SQL.
3. **Apply Missing Migrations in Dependency Order:** Follow the exact dependency order in `backend/migrations/README.md` (not alphabetical order).
4. **Verify Peshawar Localities:** Confirm `areas` contains the active Peshawar localities (`Hayatabad`, `University Town`, `Saddar`, `Peshawar Cantt`, `Dabgari Gardens`, `Board Bazaar`, `Peshawar City`) before smoke testing search/registration.
5. **Restore Drill:** Restore one Neon snapshot/branch into a disposable test branch and validate `/api/ready` and `/api/doctors` before opening the pilot.
