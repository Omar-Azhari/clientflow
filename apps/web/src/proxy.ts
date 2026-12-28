import { NextResponse, type NextRequest } from 'next/server';

/**
 * Cheap presence check so a signed-out visitor goes straight to sign-in
 * instead of seeing the workspace skeleton. The API still validates the
 * session on every request; this is a UX shortcut, not an auth check.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has('cf_session')) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = `?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    '/today/:path*',
    '/enquiries/:path*',
    '/calendar/:path*',
    '/clients/:path*',
    '/quotes/:path*',
    '/invoices/:path*',
    '/automations/:path*',
    '/reports/:path*',
    '/settings/:path*',
  ],
};
