import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Redirect non-www to www to avoid duplicate content issues.
 * Google Search Console flagged https://www.kenfinch.ca/ as a
 * "duplicate without user-selected canonical" because both
 * www and non-www resolve to the same page.
 */
export function middleware(request: NextRequest) {
  // Prefer x-forwarded-host: behind some hosts the `host` header is an internal
  // backend name, so a plain host check would never match and the apex would
  // keep serving a duplicate site. On Vercel both carry the visitor's hostname.
  const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '').split(':')[0].toLowerCase();

  // Redirect non-www -> www (production only)
  if (host === 'kenfinch.ca') {
    // Build the target from scratch so no internal host or port can leak into the redirect.
    const target = new URL(request.nextUrl.pathname + request.nextUrl.search, 'https://www.kenfinch.ca');
    return NextResponse.redirect(target, 301);
  }

  return NextResponse.next();
}

export const config = {
  // Run on all routes except static files and Next.js internals
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
