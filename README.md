# KenFinch.ca: Buyer-First Real Estate & Mortgage Platform

KenFinch.ca is the website for Ken Finch, an Oakville, Ontario real estate broker (Royal LePage Signature Realty) who is also a licensed mortgage agent (Canada Express-Mortgage Inc., FSRA #13241). As of September 2026 the site is buyer-centric: its job is to turn GTA home buyers into mortgage pre-approval leads that Ken works personally and hands into his Express Mortgage (Finmo) portal.

## Key Features

### For Home Buyers

*   **Two-minute pre-approval check:** A multi-step form (`BuyerLeadForm`) on the home page, `/buy`, `/mortgage`, every neighbourhood page and every buyer blog post. No credit check; captures plans, rough finances and contact details.
*   **Unified lead pipeline (`src/lib/leads`, `src/app/actions/leads.ts`):** every form (pre-approval, contact, valuation expert opinion, exit popup) calls `createLead`, which validates, stores one document in the `leads` Postgres table, emails Ken with `geoff.radian6@gmail.com` BCC'd, emails the lead a confirmation, texts Ken and the lead when Twilio is configured, and schedules a 48-hour "did Ken reach you?" check-in (cancelled when Ken marks the lead Contacted in /ken). Check-in replies (one-click email links or SMS YES/NO via `/api/twilio/inbound`) are recorded on the lead; a "no" nudges Ken immediately.
*   **Hourly automation (`/api/cron/leads`, called by `.github/workflows/lead-automation.yml`):** sends due check-ins during Toronto daytime and a daily 8am digest (new leads, untouched leads older than one business day, "no" replies, follow-ups due) to Geoff and Ken. Secured by the `CRON_SECRET` secret (host environment variable + GitHub secret).
*   **Lead inbox at `/ken`:** every lead with status, notes, next follow-up date, check-in result and delivery errors; "Needs attention" filter surfaces leads Ken has not touched.
*   **Express Mortgage hand-off:** On success the buyer is offered a "Continue to secure application" button that opens Ken's Finmo signup URL with `brokerId`, `brokerName`, and `externalId=<lead id>` so Ken can match the application to the site lead. The URL is built in `src/lib/site.ts`.
*   **Buyer landing pages:** `/buy` (buyer representation) and `/mortgage` (pre-approval, 2026 rules, FAQ).
*   **Neighbourhood buyer guides:** Twelve Oakville neighbourhoods with price ranges, schools, commute, "best for", and Ken's buying tip.
*   **Buyer & mortgage guides:** Categorised blog (`buying`, `mortgage`, `market`, `selling`) with first-time buyer, pre-approval, closing cost and city-comparison guides.

### For Home Sellers

*   **Home valuation request** at `/sell`: property details and contact details go to Ken, who prepares a comparative market analysis. There is no automated estimate. Address suggestions come from Geoapify through `/api/address`.
*   **Seller's Guide PDF** gated behind email capture on seller pages.

### For Ken

*   **Dashboard** at `/ken` (password protected, `DASHBOARD_PASSWORD`, no default): contact-form, valuation and mortgage-lead counts, the lead inbox and the contact database. GA4 traffic appears when `GA4_SERVICE_ACCOUNT_JSON` is set.

## Compliance notes

Every mortgage-related page renders `MortgageDisclosure` (brokerage authorized name + FSRA licence number + Ken's approved title) per FSRA/MBLAA advertising rules. All licensing strings live in `src/lib/site.ts`; confirm the approved title there against the FSRA public registry before launch.

## Technology Stack

*   **Framework:** [Next.js](https://nextjs.org/) with React & TypeScript (App Router)
*   **Styling:** [Tailwind CSS](https://tailwindcss.com/) with [ShadCN UI](https://ui.shadcn.com/)
*   **Database:** PostgreSQL (`pg`). Leads and contacts are JSONB documents; schema in `db/schema.sql`, access in `src/lib/db.ts`, `src/lib/docstore.ts` and the `store.ts` files.
*   **Email / SMS:** [Resend](https://resend.com/), optional [Twilio](https://www.twilio.com/)
*   **Address suggestions:** [Geoapify](https://www.geoapify.com/) (optional)
*   **Hosting:** [Vercel](https://vercel.com/), deployed by its Git integration (`master` is production). The hourly lead automation is a GitHub Actions schedule that calls `/api/cron/leads`.

The site ran on Firebase (App Hosting, Firestore, Auth) with Gemini and Google Maps until December 2026. `docs/MIGRATION.md` covers the move, including how to copy the data out of Firestore.

## Running locally

```
cp .env.example .env.local     # set DATABASE_URL and DASHBOARD_PASSWORD at least
npm install
npm run db:migrate             # creates the tables (safe to re-run)
npm run dev                    # http://localhost:9002
```

Checks: `npm run typecheck`, `npm run test:unit` (includes the database stores, run on an in-process Postgres; set `TEST_DATABASE_URL` to run them against a real scratch database), `npm run build`, and the Playwright suite in `e2e/` (`TEST_BASE_URL=http://localhost:9002 npm run test:e2e`).
