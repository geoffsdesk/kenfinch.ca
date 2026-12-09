/**
 * Unified lead model. Every form on the site (buyer pre-approval, contact,
 * valuation expert-opinion, exit popup) becomes one document in the `leads`
 * table with the same shape, so the dashboard, notifications,
 * check-ins and digest all work off a single pipeline.
 */

import { z } from 'zod';
import { SERVICE_AREAS } from '@/lib/site';

export const LEAD_TYPES = ['buyer', 'contact', 'valuation', 'popup'] as const;
export type LeadType = (typeof LEAD_TYPES)[number];

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'application_started', 'won', 'lost', 'spam'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  application_started: 'Application started',
  won: 'Won',
  lost: 'Lost',
  spam: 'Spam',
};

export const TYPE_LABELS: Record<LeadType, string> = {
  buyer: 'Mortgage / buyer',
  contact: 'Contact form',
  valuation: 'Valuation request',
  popup: 'Email capture',
};

// ─── Input schemas (what the forms send) ─────────────────────────────────────

export const attributionSchema = z
  .object({
    utm_source: z.string().max(200).optional(),
    utm_medium: z.string().max(200).optional(),
    utm_campaign: z.string().max(200).optional(),
    utm_term: z.string().max(200).optional(),
    utm_content: z.string().max(200).optional(),
    gclid: z.string().max(200).optional(),
    gbraid: z.string().max(200).optional(),
    wbraid: z.string().max(200).optional(),
    fbclid: z.string().max(200).optional(),
    msclkid: z.string().max(200).optional(),
    landingPage: z.string().max(300).optional(),
    referrer: z.string().max(300).optional(),
    firstSeenAt: z.string().max(40).optional(),
  })
  .optional();
export type LeadAttribution = z.infer<typeof attributionSchema>;

const base = {
  attribution: attributionSchema,
  email: z.string().trim().max(254).email('Please enter a valid email address.'),
  phone: z.string().trim().max(30).optional(),
  message: z.string().trim().max(2000).optional(),
  source: z.string().max(80).optional(),
  page: z.string().max(200).optional(),
  /** Database contact token (from campaign links, `?c=`), ties the lead back to the contact. */
  contactToken: z.string().regex(/^[a-f0-9]{32}$/i).optional(),
  /** Honeypot payload key; the DOM field is named referral_code. Any value is a spam signal. */
  hp: z.string().max(500).optional(),
  /** Signed form token issued when the form mounted (src/lib/leads/form-token.ts). */
  formToken: z.string().max(240).optional(),
  /** Client-side signals gathered by useFormGuard. Forgeable, so only ever a soft signal. */
  client: z
    .object({
      webdriver: z.boolean().optional(),
      interactions: z.number().int().min(0).max(1_000_000).optional(),
      msSinceMount: z.number().int().min(0).max(1_000_000_000).optional(),
    })
    .optional(),
};

export const buyerLeadInput = z.object({
  type: z.literal('buyer'),
  firstName: z.string().trim().min(1, 'Please enter your first name.').max(80),
  lastName: z.string().trim().min(1, 'Please enter your last name.').max(80),
  phone: z.string().trim().min(7, 'Please enter a phone number Ken can reach you at.').max(30),
  goal: z.enum(['first-home', 'move-up', 'investment', 'refinance', 'not-sure']),
  timeline: z.enum(['0-3', '3-6', '6-12', 'exploring']),
  priceRange: z.enum(['under-750k', '750k-1m', '1m-1.5m', '1.5m-2.5m', 'over-2.5m', 'not-sure']),
  areas: z.array(z.enum(SERVICE_AREAS)).min(1, 'Pick at least one area.'),
  firstTimeBuyer: z.enum(['yes', 'no']),
  downPayment: z.enum(['under-5', '5-10', '10-20', '20-plus', 'not-sure']),
  income: z.enum(['under-100k', '100k-150k', '150k-250k', 'over-250k', 'prefer-not']).optional(),
  employment: z.enum(['salaried', 'self-employed', 'contract', 'retired', 'other']).optional(),
  credit: z.enum(['excellent', 'good', 'fair', 'not-sure']).optional(),
  preApproved: z.enum(['yes', 'no']).optional(),
  consent: z.literal(true, { errorMap: () => ({ message: 'Please confirm you would like Ken to contact you.' }) }),
  email: base.email,
  message: base.message,
  source: base.source,
  page: base.page,
  attribution: base.attribution,
  contactToken: base.contactToken,
  hp: base.hp,
  formToken: base.formToken,
  client: base.client,
});

export const contactLeadInput = z.object({
  type: z.literal('contact'),
  name: z.string().trim().min(2, 'Please enter your name.').max(120),
  intent: z.string().trim().max(120).optional(),
  ...base,
});

export const valuationLeadInput = z.object({
  type: z.literal('valuation'),
  name: z.string().trim().min(2, 'Please enter your name.').max(120),
  address: z.string().trim().min(1).max(300),
  estimate: z.number().nonnegative().optional(),
  confidence: z.number().min(0).max(1).optional(),
  property: z
    .record(z.string().max(60), z.union([z.string().max(300), z.number(), z.boolean()]))
    .refine((o) => Object.keys(o).length <= 24, 'Too many fields')
    .optional(),
  ...base,
});

export const popupLeadInput = z.object({
  type: z.literal('popup'),
  name: z.string().trim().max(120).optional(),
  asset: z.string().trim().max(80),
  ...base,
});

export const leadInput = z.discriminatedUnion('type', [buyerLeadInput, contactLeadInput, valuationLeadInput, popupLeadInput]);
export type LeadInput = z.infer<typeof leadInput>;

// ─── Stored document ─────────────────────────────────────────────────────────

export interface LeadNote {
  at: string; // ISO
  text: string;
  by: 'ken' | 'system' | 'lead';
}

export type SpamVerdict = 'clean' | 'review' | 'spam';
export type SpamRule =
  | 'test' | 'honeypot' | 'email:prior-spam' | 'rate:ip' | 'rate:email'
  | 'token:invalid' | 'token:missing' | 'token:unsigned' | 'token:stale' | 'token:mismatch' | 'token:fast'
  | 'client:webdriver' | 'client:no-interaction' | 'renewal:forged'
  | 'name:random' | 'name:short' | 'email:gmail-dots' | 'email:vendor-domain'
  | 'message:digits' | 'message:equals-phone' | 'message:url-self' | 'message:url' | 'intent:empty' | 'ua:automation'
  | 'trust:contact-token' | 'trust:crm-email' | 'trust:name-in-email';

/** `detail` is at most 80 chars and never contains the message body. */
export interface SpamReason {
  rule: SpamRule;
  weight: number;
  detail?: string;
}

export interface SpamAssessment {
  version: 1;
  score: number; // plain sum, may be negative
  verdict: SpamVerdict;
  reasons: SpamReason[]; // every rule that fired, sorted by |weight| desc
  assessedAt: string; // ISO
  enforced: boolean; // false when SPAM_ENFORCE=false (verdict stored, not applied)
  releasedAt: string | null; // set by dashboard release
  releasedBy: 'ken' | null;
  overriddenTo: 'spam' | null; // Ken set status=spam via the select on a non-spam verdict
}

export interface LeadRequestMeta {
  ip: string | null; // chosen per pickClientIp
  /** 'vercel' = vouched for by the Vercel edge. The x-fah / xff-client-hop values are on leads captured on Firebase App Hosting. */
  ipSource: 'vercel' | 'x-fah-client-ip' | 'xff-client-hop' | 'xff-first' | null;
  ipHash: string | null; // sha256(`${salt}:${ip}`).slice(0,32)
  xff: string | null; // raw x-forwarded-for
  fahIp: string | null; // raw x-fah-client-ip (Firebase App Hosting era; null on newer leads)
  ua: string | null;
  lang: string | null; // accept-language
  referer: string | null;
  origin: string | null;
  fetchSite: string | null; // sec-fetch-site
  via: string | null;
  capturedAt: string;
  scrubbedAt: string | null; // cron nulls ip/xff/fahIp/ua after 60 days
}

export interface LeadClientSignals {
  webdriver: boolean | null;
  interactions: number | null;
  msSinceMount: number | null;
}

export interface LeadDoc {
  type: LeadType;
  name: string;
  email: string;
  /** normalizeEmail(email): the "same mailbox" key used for rate limits and prior-spam lookups. */
  emailKey: string;
  phone: string | null;
  summary: string;
  hot: boolean;
  details: Record<string, unknown>;
  source: string;
  page: string;
  attribution: NonNullable<LeadAttribution> | null;
  status: LeadStatus;
  statusUpdatedAt: string;
  notes: LeadNote[];
  nextFollowUpAt: string | null;
  followUp: {
    token: string;
    confirmationSentAt: string | null;
    checkinDueAt: string;
    checkinSentAt: string | null;
    checkinReply: 'yes' | 'no' | null;
    checkinRepliedAt: string | null;
  };
  notify: {
    kenEmailAt: string | null;
    kenSmsAt: string | null;
    /** Set by the hourly cron when the one-time "lead waiting 2 hours" nudge went to Ken. Absent on older docs. */
    kenNudgeAt?: string | null;
    errors: string[];
  };
  request: LeadRequestMeta | null;
  client: LeadClientSignals | null;
  /** null only on legacy docs created before spam scoring existed. */
  spam: SpamAssessment | null;
  createdAt: string;
  updatedAt: string;
}

/** Shape returned to the dashboard (doc + id). */
export interface LeadRecord extends LeadDoc {
  id: string;
}

// ─── Labels shared by emails and dashboard ───────────────────────────────────

export const BUYER_LABELS: Record<string, Record<string, string>> = {
  goal: {
    'first-home': 'Buying my first home',
    'move-up': 'Moving up / relocating',
    investment: 'Investment property',
    refinance: 'Refinance or renewal',
    'not-sure': 'Not sure yet',
  },
  timeline: { '0-3': 'Within 3 months', '3-6': '3-6 months', '6-12': '6-12 months', exploring: 'Just exploring' },
  priceRange: {
    'under-750k': 'Under $750K',
    '750k-1m': '$750K-$1M',
    '1m-1.5m': '$1M-$1.5M',
    '1.5m-2.5m': '$1.5M-$2.5M',
    'over-2.5m': 'Over $2.5M',
    'not-sure': 'Not sure',
  },
  downPayment: { 'under-5': 'Less than 5%', '5-10': '5-10%', '10-20': '10-20%', '20-plus': '20%+', 'not-sure': 'Not sure' },
  income: { 'under-100k': 'Under $100K', '100k-150k': '$100K-$150K', '150k-250k': '$150K-$250K', 'over-250k': 'Over $250K', 'prefer-not': 'Prefer not to say' },
  employment: { salaried: 'Salaried / hourly', 'self-employed': 'Self-employed', contract: 'Contract', retired: 'Retired', other: 'Other' },
  credit: { excellent: 'Excellent (760+)', good: 'Good (680-759)', fair: 'Fair (below 680)', 'not-sure': 'Not sure' },
};

export function buyerLabel(field: string, value?: string | null) {
  if (!value) return 'Not provided';
  return BUYER_LABELS[field]?.[value] ?? value;
}

/** Automated test submissions (Playwright suite, manual QA "(ignore)" leads). */
export function isTestSubmission(name: string | null | undefined, email: string | null | undefined): boolean {
  return /^e2e-[^@]*@kenfinch\.ca$/i.test(email ?? '') || /\bE2E\b|\(ignore\)/i.test(name ?? '');
}

// spam.ts imports only types from this file, so there is no runtime cycle.
export { normalizeEmail } from './spam';
