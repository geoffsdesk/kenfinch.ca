-- KenFinch.ca database schema (PostgreSQL 14+).
--
-- The app was written against a document store, so leads and CRM contacts stay
-- documents: one JSONB column holding the same object the code already reads
-- and writes (src/lib/leads/types.ts, src/lib/contacts/types.ts), with the few
-- fields that are queried pulled into expression indexes. Ids are kept as text
-- so records imported from Firestore keep their original ids (they appear in
-- check-in links, unsubscribe links and Finmo `externalId`s).
--
-- Every statement is idempotent: `npm run db:migrate` can be re-run safely.

create table if not exists leads (
  id          text primary key,
  data        jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists leads_created_at_idx on leads (created_at desc);
create index if not exists leads_email_key_idx on leads ((data->>'emailKey'));

create table if not exists crm_contacts (
  id          text primary key,
  data        jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists crm_contacts_email_idx on crm_contacts ((data->>'email'));
create index if not exists crm_contacts_token_idx on crm_contacts ((data->>'token'));

-- Small singleton documents: 'lead_automation' (cron bookkeeping) and
-- 'database_campaign' (reactivation campaign settings).
create table if not exists system_state (
  key   text primary key,
  data  jsonb not null default '{}'::jsonb
);

-- Sliding-window counters for the lead spam defence. `id` is a hash, so raw
-- IPs and emails never appear here.
create table if not exists rate_limits (
  id            text primary key,
  scope         text not null,
  count         integer not null,
  window_start  timestamptz not null,
  expires_at    timestamptz not null
);
create index if not exists rate_limits_expires_at_idx on rate_limits (expires_at);

-- Single-use form-token nonces (replay protection).
create table if not exists form_nonces (
  id          text primary key,
  used_at     timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists form_nonces_expires_at_idx on form_nonces (expires_at);

-- Read-only archive of Firestore collections the site no longer uses
-- (contacts, users, users/*/valuations, chatbot_logs, buyer_leads). Filled once
-- by the import script so nothing is lost in the move; the app never reads it.
create table if not exists legacy_archive (
  collection  text not null,
  id          text not null,
  data        jsonb not null,
  primary key (collection, id)
);
