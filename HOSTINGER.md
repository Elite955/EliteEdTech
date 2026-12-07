# Hostinger deployment (single domain)

This repository is prepared to run as **one Hostinger Node.js Web App** on a
single domain. The Express server serves the API, Socket.IO, and all four
frontends from subfolders. No subdomains or CORS setup are required.

| URL | What is served |
|---|---|
| `https://your-domain/` | Marketing home (`home/dist`) |
| `https://your-domain/why-us.html` | Why Us page |
| `https://your-domain/student/` | Student portal |
| `https://your-domain/teacher/` | Teacher portal |
| `https://your-domain/admin/` | Admin console |
| `https://your-domain/api/*` | Express API |
| `https://your-domain/socket.io/*` | Socket.IO (chat, whiteboard, presence) |

The frontends call `/api` and `/socket.io` on the same origin, so login cookies
stay same-site and no API domain has to be configured. Session URLs in emails
and Razorpay callbacks use the same origin.

## What you need

- A Hostinger **Business, Cloud, or higher** plan (the plans that expose
  **Node.js Web App** in hPanel). Node 22 LTS recommended.
- The existing **Neon PostgreSQL** database, or any external PostgreSQL. Hostinger
  Web/Cloud hosting does **not** host PostgreSQL itself; MySQL is not compatible
  with this code without a rewrite.
- Environment values: database URL, secrets, payment/email/meeting keys.

## 1. Deploy the app

### Option A - GitHub (recommended)

1. Push this repository to GitHub (it is already the `main` branch).
2. hPanel -> **Websites** -> **Add Website** -> **Push your code, we host it**.
3. Connect GitHub, choose `Elite955/EliteEdTech`, branch `main`.
4. Use these deployment settings:

| Setting | Value |
|---|---|
| Framework | `Other` |
| Root directory | leave empty |
| Node.js version | `22` |
| Package manager | `npm` |
| Build command | `npm run build` |
| Output directory | leave empty |
| Entry file | `backend/src/server.js` |

The root `package.json` exists only to orchestrate the build. `npm run build`
installs `backend/` and the four Vite apps, builds them with the right base
paths, and validates the output. The app starts with `backend/src/server.js`
and listens on Hostinger's `PORT`.

Future pushes to `main` redeploy automatically.

### Option B - Upload an archive

1. Create the archive from this repository (do this on the machine that has the
   repo, not on Hostinger):

   ```bash
   ./scripts/make-hostinger-archive.sh /path/to/elite-edtech-hostinger.zip
   ```

   It excludes `.git`, `node_modules`, `dist`, logs, and `.env` files.
2. hPanel -> **Add Website** -> **Push your code, we host it** -> **Upload your
   files**, and upload the zip.
3. Use the same build settings as Option A.

## 2. Environment variables

Add these in the Hostinger app dashboard (**Deployments -> Deployment settings
-> Environment variables**). Keys are pre-filled from `.env.example`, but check
every value.

### Required

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon **pooled** PostgreSQL connection string |
| `PGSSLMODE` | `require` |
| `JWT_SECRET` | 48-byte random value (base64url) |
| `FIELD_ENCRYPTION_KEY` | base64-encoded 32-byte key |
| `PUBLIC_ORIGIN` | `https://your-domain` (use the temporary Hostinger domain until you add your own) |

Generate the two secrets with:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

The first goes in `JWT_SECRET`, the second in `FIELD_ENCRYPTION_KEY`.
**Never change `FIELD_ENCRYPTION_KEY` after the first use** - it decrypts stored
MFA secrets.

Set `PUBLIC_ORIGIN` to the public site origin only (no `/student` suffix). The
email links and admin password-reset links automatically add `/student/`,
`/teacher/`, or `/admin/`. Leave `ADMIN_ORIGIN`, `TEACHER_ORIGIN`, and
`STUDENT_ORIGIN` blank (or set them to the same origin) in this deployment.

### Database bootstrap

| Variable | Value |
|---|---|
| `BOOTSTRAP_ADMIN_NAME` | admin display name |
| `BOOTSTRAP_ADMIN_EMAIL` | admin login email |
| `BOOTSTRAP_ADMIN_PASSWORD` | 12+ characters |

When `DATABASE_URL` is present during the Hostinger build, `npm run build` runs
`db:migrate` automatically. The schema is idempotent. To skip it, set
`SKIP_DB_MIGRATE=true`.

Seed the roles and first admin once, from your own machine:

```bash
DATABASE_URL="postgresql://...neon.tech/...?sslmode=require" \
PGSSLMODE=require \
BOOTSTRAP_ADMIN_NAME="Platform Administrator" \
BOOTSTRAP_ADMIN_EMAIL="you@example.com" \
BOOTSTRAP_ADMIN_PASSWORD="at-least-12-characters" \
npm --prefix backend run db:seed
```

If you prefer to run it on Hostinger, use the app's SSH/terminal and run the
same command inside `~/domains/<domain>/hbuilds/current/nodejs`.

If the automatic build migration fails against the pooled Neon URL, set
`SKIP_DB_MIGRATE=true` in the Hostinger environment, redeploy, then run
`npm run db:migrate` locally with Neon's **direct** (non-pooled) connection
string. Use the pooled string for `DATABASE_URL` at runtime.

### Email

| Variable | Value |
|---|---|
| `BREVO_API_KEY` | Brevo HTTPS API key (recommended - Hostinger/Render block SMTP ports) |
| `SMTP_FROM` | verified sender, e.g. `ELITE <hello@your-domain>` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` | only if using SMTP |
| `BOOKING_EMAIL_TEST_RECIPIENTS` | optional comma-separated test recipients |

Verify the sender in Brevo before going live.

### Payments

| Variable | Value |
|---|---|
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay keys |
| `RAZORPAY_WEBHOOK_SECRET` | webhook secret |
| `RAZORPAY_TEST_MODE` | `true` until live KYC is complete |

Razorpay webhook URL:

```
https://your-domain/api/payments/webhook
```

Event: `payment.captured`.

### Meetings

| Variable | Value |
|---|---|
| `MEETING_PROVIDER` | `google_calendar` (recommended), `google_meet`, or `jitsi` |
| `JITSI_TEST_MODE` | `false` for production |
| `JAAS_APP_ID` / `JAAS_API_KEY_ID` / `JAAS_PRIVATE_KEY` | optional, automatic Jitsi moderator |
| `GOOGLE_CALENDAR_CLIENT_ID` / `_CLIENT_SECRET` | Google OAuth client used by every teacher |
| `GOOGLE_CALENDAR_REDIRECT_URI` | optional; defaults to `PUBLIC_ORIGIN/api/teacher/integrations/google/callback` |
| `GOOGLE_CALENDAR_ID` | usually `primary` |
| `GOOGLE_CALENDAR_SEND_UPDATES` | `all` to email the student an invitation |
| `TEACHER_PORTAL_URL` | optional; defaults to `PUBLIC_ORIGIN/teacher/` |
| `GOOGLE_MEET_CLIENT_ID` / `_CLIENT_SECRET` / `_REFRESH_TOKEN` | legacy single Workspace account only |

#### Per-teacher Google Calendar setup

1. In Google Cloud Console, create a project and enable **Google Calendar API**.
2. Configure the OAuth consent screen as **External**. Add the scopes
   `openid`, `email`, and `https://www.googleapis.com/auth/calendar.events`.
3. Create an **OAuth client ID** of type **Web application** with this exact
   redirect URI:

   ```
   https://your-domain/api/teacher/integrations/google/callback
   ```

4. Set `PUBLIC_ORIGIN=https://your-domain` and the
   `GOOGLE_CALENDAR_CLIENT_ID` / `GOOGLE_CALENDAR_CLIENT_SECRET` values in
   hPanel, then redeploy.
5. Each teacher signs in, opens **Profile**, and clicks **Connect Google
   Calendar** once. Their refresh token is encrypted with
   `FIELD_ENCRYPTION_KEY`; never rotate that key after teachers connect.
6. Publish the OAuth app to **Production** before real use. Testing-mode
   refresh tokens expire after 7 days. An unverified External app shows a
   warning and is capped at 100 users.

New paid classes create one Calendar event on that teacher's calendar and send
the student a normal invitation. The teacher is the Meet host. With the default
`TRUSTED` access type, invited students signed in to a Google account join
directly; guests without a Google account can join after the teacher admits
them. Consumer Gmail limits apply: 1:1 calls last up to 24 hours,
3+ participant calls up to 60 minutes, and Calendar-created meetings use the
`TRUSTED` access type (no `OPEN` without Google Workspace).

Do **not** set `VITE_*` variables in hPanel. The build script sets the portal
paths to `/student/`, `/teacher/`, and `/admin/` automatically.

## 3. Verify

```bash
curl https://your-domain/api/health
# {"status":"ok","database":"connected"}
```

Then open:

- `https://your-domain/`
- `https://your-domain/student/`
- `https://your-domain/teacher/`
- `https://your-domain/admin/`

Sign in with the admin account you seeded. Replace the default demo accounts
before sharing the site.

## 4. Notes for this hosting model

- **Cold starts:** Hostinger stops idle Node apps and wakes them on the next
  request. The first visit after a quiet period can take a few seconds. A
  Hostinger cron job that requests `/api/health` every 5-10 minutes keeps it
  warm if your plan allows it.
- **File storage:** recordings are stored in PostgreSQL (`BYTEA`), so no
  persistent disk is required. Keep the Neon size limit in mind.
- **HTTPS:** use Hostinger's free SSL. Cookies are `Secure` in production, so the
  site must be served over HTTPS.
- **Socket.IO:** works through Hostinger's Node proxy. If chat/whiteboard fails,
  check the browser console and Hostinger runtime logs first.
- **Database:** keep Neon (or another external PostgreSQL). MySQL is not
  supported by the current schema/queries.
- **Static caching:** hashed assets are cached for a year; `index.html` is
  revalidated on each request.

## 5. Troubleshooting

| Symptom | Check |
|---|---|
| Build fails on `npm ci` | The lockfiles are committed; make sure the archive included them |
| `Cannot find package 'express'` | Build command must be `npm run build`, not an empty build |
| `/student/` returns 404 | Build did not produce `student/dist`; check build logs |
| `JWT_SECRET` error | Value missing or shorter than 32 characters |
| Health check returns 500 | `DATABASE_URL` / `PGSSLMODE=require`; Neon IP allow-list if enabled |
| Login works but API says 401 | Open the site over HTTPS and use the same domain for all portals |
| Old Vercel/Render setup | See `DEPLOY.md`; it is kept for reference only |
