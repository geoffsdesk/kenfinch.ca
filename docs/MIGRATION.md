# Moving KenFinch.ca off Google Cloud

December 2026. The Google Cloud billing account behind the site was suspended, which took down hosting (Firebase App Hosting) and put Firestore, Secret Manager, the Maps key and the Gemini key behind the same suspension. This branch removes every one of those dependencies. What is left to do is operational: get the data out, stand up the new host and database, and repoint DNS.

## What replaced what

| Was (Google) | Now | Notes |
| --- | --- | --- |
| Firebase App Hosting | Vercel | Deployed by Vercel's Git integration; `master` is production. |
| Firestore | PostgreSQL | `db/schema.sql`. Leads and contacts are JSONB documents with their original ids. |
| Firebase Auth + `/admin` | removed | `/ken` (password) is the only dashboard. |
| Gemini valuation (Genkit) | request form to Ken | No automated estimate anywhere on the site. |
| Google Places autocomplete | Geoapify via `/api/address` | Optional; without a key the address field is plain text. |
| Secret Manager | host environment variables | See `.env.example`. |
| `deploy.yml` (Firebase deploy) | `ci.yml` (typecheck, tests, build) | Vercel does the deploying. |

Not moved, on purpose: the GA4 / Google Ads / Meta / TikTok tags (marketing accounts, not tied to Cloud billing), and the Gmail check inside the E2E suite. The GA4 traffic panel on `/ken` is now optional and off until `GA4_SERVICE_ACCOUNT_JSON` is set.

## Cutover

### 1. Get the data out of Firestore first

Do this before anything else. Google does not promise that resources stopped for billing stay recoverable.

```
cd scripts/migrate-from-firestore
npm install
node export.mjs --key ./serviceAccount.json
```

`serviceAccount.json` is a key generated in the Firebase console for project `oakville-home-seller-success` (Project settings, Service accounts, Generate new private key). The script is read-only and writes `firestore-export.json` at the repo root, then prints how many documents will go to each table. Both files are git-ignored; they contain leads and contacts, so delete them when the move is finished.

If the export is refused (permission or billing errors), the project is frozen along with the billing account. The data then has to wait for billing to be restored, or for the project to be linked to a different billing account, long enough to run the export once.

This script has been tested against stand-in data only. It could not be run against the live project from where it was written, so check its printed counts against what the Firestore console shows.

### 2. Create the database

Any PostgreSQL 14 or newer works. Neon is the low-friction choice on Vercel. Use the **pooled** connection string as `DATABASE_URL`, and keep the database in the same region as the Vercel functions.

```
DATABASE_URL=postgres://... npm run db:migrate
DATABASE_URL=postgres://... node scripts/migrate-from-firestore/import.mjs --file firestore-export.json --dry-run
DATABASE_URL=postgres://... node scripts/migrate-from-firestore/import.mjs --file firestore-export.json
```

The import runs in one transaction and keeps every id, so existing check-in links, unsubscribe links and Finmo `externalId`s still resolve. Re-running it leaves existing rows alone (`--overwrite` replaces them). Where things land:

- `leads`, `crm_contacts` → same-named tables
- `system/lead_automation`, `system/database_campaign` → `system_state`
- `contacts`, `users`, `users/*/valuations`, `chatbot_logs`, `buyer_leads` → `legacy_archive` (kept, not used by the app)
- `rate_limits`, `form_nonces` → not carried over

If the export cannot be had yet, skip the import: the site runs on an empty database and the import can be done later.

### 3. Create the Vercel project

Import `geoffsdesk/kenfinch.ca`, production branch `master`. The site is commercial, so it needs a paid plan. Node 22 comes from `package.json`.

Environment variables (full list with comments in `.env.example`):

| Variable | Needed | Where the value comes from |
| --- | --- | --- |
| `DATABASE_URL` | yes | step 2 |
| `DASHBOARD_PASSWORD` | yes | choose a new one; the old default was in a public repo |
| `RESEND_API_KEY` | yes | Resend dashboard (create a new key) |
| `CRON_SECRET` | yes | new random value; set the same value as the `CRON_SECRET` GitHub Actions secret |
| `LEAD_FORM_SECRET` | recommended | new random value |
| `GEOAPIFY_API_KEY` | recommended | Geoapify dashboard |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID`, `NEXT_PUBLIC_GOOGLE_ADS_*`, `NEXT_PUBLIC_META_PIXEL_ID`, `NEXT_PUBLIC_TIKTOK_PIXEL_ID` | for tracking | GA4 / Ads / Meta / TikTok accounts; the Ads conversion labels are listed in the `kenfinch-marketing` repo |
| `TWILIO_*`, `KEN_MOBILE_NUMBER` | if SMS was in use | Twilio console |

Scope `DATABASE_URL`, `RESEND_API_KEY` and the Twilio values to **Production only**. Preview deployments then cannot write to the live lead table or email Ken.

### 4. Check the deployment before touching DNS

On the Vercel URL:

- `/api/health` shows `"database": true`, `"dashboard": true`, `"cron": true`, `"mailProvider": "resend"`.
- Submit the contact form with a name containing `(ignore)`. It is quarantined as a test: stored, nothing emailed.
- Log in at `/ken` and find that lead in the inbox with status Spam.

### 5. Repoint the domain

DNS is at GoDaddy. Add `www.kenfinch.ca` and `kenfinch.ca` to the Vercel project and set the records Vercel asks for, replacing the current apex `A` record (35.219.200.206, Google) and the `www` record. Leave the `MX` and `TXT` records alone: they carry the mailboxes and Resend's sending-domain verification.

The app redirects the apex to `www` itself (`src/middleware.ts`).

### 6. After cutover

- Run the "Lead automation" workflow by hand in GitHub Actions and confirm it returns `ok`.
- Run the header probe in `docs/spam-defense.md` ("After deploy", step 1).
- `TEST_BASE_URL=https://www.kenfinch.ca npm run test:e2e`.
- Submit one real-looking lead from a phone and confirm Ken's email arrives.
- In Google Ads, retire the secondary "Valuation tool used" conversion; it no longer fires. Valuation requests count under "Lead form submitted".
- Delete the GitHub Actions secrets that nothing reads any more: `FIREBASE_SERVICE_ACCOUNT_OAKVILLE_HOME_SELLER_SUCCESS`, `NEXT_PUBLIC_FIREBASE_*`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `GEMINI_API_KEY`.
- Delete `firestore-export.json` and `serviceAccount.json`, and revoke that service-account key.

## What visitors and Ken will notice

- `/sell` and `/sell-condo-oakville` take a valuation request instead of returning a number. Ken gets the property details by email with the subject "Expert Opinion Request for: <address>", as before.
- `/admin` is gone.
- `/ken` shows no traffic figures until the GA4 service account is configured; lead counts, the inbox and the contact database work as before.
- The old dashboard password no longer works unless it is set again as `DASHBOARD_PASSWORD`.
