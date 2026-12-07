# EdTech Platform

A four-app one-to-one tutoring platform: students browse approved teachers, request slots, pay through Razorpay test mode, join live classes, share class materials and private messages, use a moderated global chat, and submit feedback. Teachers manage availability, approve/reject bookings, connect their own Google Calendar, conduct classes, upload recordings, and view feedback. Admins manage users, roles, bookings, payments, meeting checks, chat moderation, notifications, integrations, and reports.

## Repository layout

| Path | Purpose | Port |
|---|---|---:|
| `home/` | Public marketing site | 5170 |
| `student/` | Student portal | 5175 |
| `teacher/` | Teacher portal | 5174 |
| `admin/` | Admin console | 5173 |
| `backend/` | Express API, PostgreSQL, Socket.IO | 4000 |
| `shared/api-contract.md` | Current HTTP and Socket.IO contract | — |

## Stack

- Frontend: React + Vite. Student is JavaScript; teacher/admin are TypeScript.
- Backend: Node.js, Express 5, PostgreSQL (`pg`), Socket.IO, Zod validation, JWT session cookies.
- Security: role-specific HttpOnly cookies, TOTP MFA, AES-256-GCM field encryption, append-only audit log, permission matrix.
- Payments: Razorpay test-mode orders, verification, webhook, full refunds.
- Meetings: per-teacher Google Calendar + Meet links (default), legacy Workspace Google Meet, or Jitsi; existing Zoom links remain readable. Admin meeting checks expose creation failures and allow a manual link fallback.
- Class resources: per-session materials (files or links) and a private teacher–student chat, both scoped to the paid booking.
- Recordings: consent-gated recording links or in-app WebM uploads, visible to the student after class.
- Notifications: SMTP or the Brevo HTTPS API, with a dev/test recipient allowlist.

## Local setup

Requirements: Node.js 22+, PostgreSQL, npm.

1. Copy the environment template and fill in the required values:

   ```powershell
   Copy-Item .env.example .env
   ```

   Generate secrets:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

   Put the first value in `JWT_SECRET` and the second in `FIELD_ENCRYPTION_KEY`. `BOOTSTRAP_ADMIN_PASSWORD` must be at least 12 characters. Never commit `.env`.

2. Install and initialize the API:

   ```powershell
   Set-Location backend
   npm install
   npm run db:migrate
   npm run db:seed
   ```

3. Start everything from the repository root:

   ```powershell
   .\start-dev.ps1
   ```

   Or start each app manually with `npm run dev` inside `backend`, `home`, `student`, `teacher`, and `admin`.

   `start-dev.ps1` installs missing dependencies automatically. If PostgreSQL is not already listening on port 5432, set `PG_CTL`, `PGDATA`, and optionally `PG_LOG_FILE` to your local installation; the script will otherwise look for PostgreSQL under your user profile. On Linux/macOS, `run-local.sh` accepts `PG_BIN_DIR`, `NODE_BIN_DIR`, `PGDATA`, and `PGSOCK` overrides. Vite proxies use `API_PROXY_TARGET` when set, so non-local API hosts are supported.

4. Open the apps:

   | App | URL | Demo sign-in |
   |---|---|---|
   | Public site | http://localhost:5170 | — |
   | Student portal | http://localhost:5175 | `student@edtech.test` / `Student@12345` |
   | Teacher portal | http://localhost:5174 | `teacher1@edtech.test` / `Teach@123456` |
   | Admin console | http://localhost:5173 | Bootstrap admin from `.env` |
   | API health | http://localhost:4000/api/health | — |

The API health endpoint checks the database. First-time users in every role enroll an authenticator app; later sign-ins require a one-time code.

## Environment variables

Backend variables are read from the root `.env` by `backend/src/config.js`.

| Variable | Purpose |
|---|---|
| `NODE_ENV`, `API_PORT` | Runtime mode and API port |
| `DATABASE_URL`, `PGSSLMODE` | PostgreSQL connection string and SSL mode (Neon needs SSL) |
| `JWT_SECRET`, `FIELD_ENCRYPTION_KEY` | Session signing and AES field encryption |
| `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | First super admin |
| `PUBLIC_ORIGIN` | Public origin of the single-domain deployment; used for OAuth callbacks and links |
| `ADMIN_ORIGIN`, `TEACHER_ORIGIN`, `STUDENT_ORIGIN`, `HOME_ORIGIN` | CORS and notification links |
| `PORTAL_ORIGIN` | Fallback portal origin for notifications |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Password reset and booking email |
| `BREVO_API_KEY` | HTTPS email delivery for hosts that block SMTP ports |
| `BOOKING_EMAIL_TEST_RECIPIENTS` | Comma-separated dev/test email allowlist |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay test credentials |
| `RAZORPAY_TEST_MODE` | Must be `true` for payments/refunds in dev/test |
| `MEETING_PROVIDER` | `google_calendar` (default, per-teacher), `google_meet` (legacy Workspace), or `jitsi` |
| `TEACHER_PORTAL_URL` | Optional teacher portal origin for OAuth completion links |
| `JITSI_TEST_MODE` | Enables public `meet.jit.si` test rooms in dev/test |
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_REDIRECT_URI`, `GOOGLE_CALENDAR_ID`, `GOOGLE_CALENDAR_SEND_UPDATES` | Per-teacher Google Calendar OAuth and event creation |
| `GOOGLE_MEET_CLIENT_ID`, `GOOGLE_MEET_CLIENT_SECRET`, `GOOGLE_MEET_REFRESH_TOKEN`, `GOOGLE_MEET_TEST_MODE` | Legacy single-account Google Meet OAuth |

Frontend variables can be set in each app's `.env.local` when running the Vite
dev servers. The Hostinger build sets them automatically:

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | API origin, e.g. `https://api.example.com`; leave empty for Vite proxy |
| `VITE_SOCKET_URL` | Socket.IO origin, e.g. `wss://api.example.com`; leave empty for Vite proxy |
| `VITE_STUDENT_PORTAL_URL` | Student portal origin used by the home/teacher/admin apps |
| `VITE_TEACHER_PORTAL_URL` | Teacher portal origin used by the home/student/admin apps |
| `VITE_ADMIN_PORTAL_URL` | Admin console origin used by the student/teacher apps |

## Main flows

### Authentication

- `POST /api/auth/register` creates student or teacher accounts, with different required fields per role.
- `POST /api/auth/login` is portal-aware; a student account cannot sign in through the teacher portal.
- Students, teachers, and admins complete TOTP enrollment or verification.
- Each login revokes the previous active session for that user.
- Auth routes are rate-limited per IP, email, and portal.
- Cookies are `edtech_student_session`, `edtech_teacher_session`, and `edtech_admin_session`.
- When portals share one domain, browser requests send `X-Portal` so the backend resolves the correct cookie and issues the matching Socket.IO handshake token. Without it, a browser holding more than one portal cookie can authenticate the wrong role.

### Booking, payment, and class

1. Student selects an availability window and requests a slot.
2. Teacher approves or rejects the request. If Razorpay is unavailable, an admin can record a bank transfer instead.
3. Student pays through Razorpay checkout; verification marks the booking `paid` and creates a class session.
4. Meeting creation is lazy: the teacher can prepare the link before the start time, or the student's join creates it at the scheduled time. Each paid class session gets its own Google Calendar event and Meet link on the teacher's connected calendar. Failures are retried and surfaced under **Meeting checks**, where an admin can also set a manual link.
5. Students can join from the scheduled start time. Teachers start and end the session; attendance is recorded.
6. Teachers can enable recording consent, attach a recording link, or upload a short WebM recording (25 MB limit). Students see recordings only for paid bookings.
7. After completion, the student can submit feedback.

### Class materials and private chat

- Each class session has a private resource panel for files, external links, and teacher–student messages.
- Access is limited to the paid booking's student and teacher (admins may read for support).
- Materials support uploaded files (stored in PostgreSQL) or HTTPS links.
- The private chat uses the class-scoped Socket.IO room; messages are stored and delivered live.
- If WebSockets are blocked, clients fall back to HTTP polling, and show an offline state with a Retry button instead of retrying silently.

### Google Calendar per teacher

1. Create a Google Cloud project and enable the **Google Calendar API**.
2. Configure the OAuth consent screen (External) with `openid`, `email`, and `https://www.googleapis.com/auth/calendar.events`.
3. Create a **Web application** OAuth client with the redirect URI `PUBLIC_ORIGIN/api/teacher/integrations/google/callback`.
4. Set `GOOGLE_CALENDAR_CLIENT_ID` and `GOOGLE_CALENDAR_CLIENT_SECRET`, then have each teacher use **Profile → Connect Google Calendar**.
5. While the OAuth app is in Testing mode, add each teacher's Google account under **Test users**, or publish the app to Production. Testing-mode refresh tokens expire after 7 days.

The platform never falls back to a shared Google account when `MEETING_PROVIDER=google_calendar`; a teacher must connect their own calendar before Meet links can be created.

### Chat and whiteboard

- Students and teachers join the `global` room automatically on Socket.IO connect.
- Teacher messages are tagged as `Teacher`; student messages are tagged as `Student`.
- Messages are stored, moderated, and censored server-side for ages 10–12.
- Admins with chat moderation permission see messages live in the console and can hide or delete them.
- Teachers and students in a paid active class can share a live whiteboard. Teachers draw; students view. Board state is temporary backend memory and expires after three hours idle.

### Admin

Admin roles are seeded as Super Admin, Operations Admin, Finance Admin, Support Admin, and Moderator. Permissions are checked server-side. The console includes dashboards, user directories, active sessions, roles/permissions, meeting checks, test notification tools, Razorpay test refunds, bank-transfer recording, reports, and module records.

## Hostinger deployment (current)

The repo now deploys as **one Hostinger Node.js Web App on a single domain**.
`npm run build` installs the backend and all four frontends, builds the Vite
apps with their subfolder base paths, and the Express server serves:

| URL | App |
|---|---|
| `/` | Marketing home |
| `/student/` | Student portal |
| `/teacher/` | Teacher portal |
| `/admin/` | Admin console |
| `/api`, `/socket.io` | Backend |

The database stays on external PostgreSQL (Neon). Full setup, environment
variables, archive creation, and troubleshooting: **[HOSTINGER.md](HOSTINGER.md)**.

The Hostinger build command is `npm run build`; the entry file is
`backend/src/server.js`. Use Node.js 22, set `PUBLIC_ORIGIN` to the deployed
origin, and leave `VITE_API_URL`/`VITE_SOCKET_URL` empty so every portal talks
to the same origin at `/api` and `/socket.io`. Set `SKIP_DB_MIGRATE=true` when
the build should not run the schema migration automatically.

## Vercel + Render deployment (legacy)

The previous deployment split the four frontends across Vercel projects and the
API on Render. It is kept for reference; the Hostinger layout above is the
current target.

The four frontend apps are static Vite builds and each includes a `vercel.json` with SPA rewrites. Create one Vercel project per app:

| Vercel project | Root Directory | Build Command | Output Directory |
|---|---|---|---|
| edtech-home | `home` | `npm run build` | `dist` |
| edtech-student | `student` | `npm run build` | `dist` |
| edtech-teacher | `teacher` | `npm run build` | `dist` |
| edtech-admin | `admin` | `npm run build` | `dist` |

Set the `VITE_*` variables listed above in each project. The API backend is a long-running Express + Socket.IO service with a PostgreSQL pool; deploy it to a Node host such as Render, Railway, or Fly.io, then set `VITE_API_URL`/`VITE_SOCKET_URL` in Vercel and the four `*_ORIGIN` variables on the API. Static Vercel projects do not host the Express/Socket.IO server.

Do not enable production payment or notification test flags. Razorpay refunds, Jitsi links, and Google Meet test spaces are restricted to development/test configuration.

## Checks

```bash
npm test                 # backend unit/integration tests
npm run build            # full single-domain build (backend + all portals)
npm --prefix admin run lint && npm --prefix admin run build
npm --prefix teacher run lint && npm --prefix teacher run build
npm --prefix student run build
npm --prefix home run build
```

For a production-like build without touching the database, set
`SKIP_DB_MIGRATE=true` first.

See `shared/api-contract.md` for endpoint and event details.
