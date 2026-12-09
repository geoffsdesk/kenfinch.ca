import { NextResponse } from 'next/server';
import { mailProvider } from '@/lib/mail';
import { TEMPLATE_VERSION } from '@/lib/campaigns/reactivation';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

const DB_PING_TIMEOUT_MS = 3000;

/** True when the lead database answers and the schema is in place. Never throws. */
async function databaseOk(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), DB_PING_TIMEOUT_MS);
    });
    // Touches a real table, so a database without the schema reads as unhealthy.
    await Promise.race([getDb().query('select 1 from leads limit 1'), timeout]);
    return true;
  } catch (err) {
    console.error('health: database check failed:', (err as Error).message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Public, secret-free health check: which integrations are configured on this
 * build, whether the database answers, plus an echo of the caller's own request
 * headers so we can see what the host's edge passes through (User-Agent,
 * forwarded IP). See docs/spam-defense.md.
 */
export async function GET(req: Request) {
  const database = await databaseOk();
  return NextResponse.json({
    ok: database,
    database,
    platform: process.env.VERCEL === '1' ? 'vercel' : 'other',
    mailProvider: mailProvider(),
    sms: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_FROM),
    cron: !!process.env.CRON_SECRET,
    dashboard: !!process.env.DASHBOARD_PASSWORD,
    addressLookup: !!process.env.GEOAPIFY_API_KEY,
    formTokens: !!(process.env.LEAD_FORM_SECRET || process.env.CRON_SECRET),
    spamEnforced: process.env.SPAM_ENFORCE !== 'false',
    templateVersion: TEMPLATE_VERSION,
    host: req.headers.get('host'),
    forwardedHost: req.headers.get('x-forwarded-host'),
    callerUa: req.headers.get('user-agent'),
    callerXff: req.headers.get('x-forwarded-for'),
    callerRealIp: req.headers.get('x-real-ip'),
    callerLang: req.headers.get('accept-language'),
    callerVia: req.headers.get('via'),
    callerFetchSite: req.headers.get('sec-fetch-site'),
    at: new Date().toISOString(),
  });
}
