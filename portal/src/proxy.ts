import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/auth/session";

/**
 * First line of defence: any page except login and the Stripe webhook needs a valid session cookie.
 * Role, 2FA and permission checks happen on the server in requirePermission().
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname === "/setup" || pathname === "/setup-complete" || pathname.startsWith("/continue/") || pathname.startsWith("/onboard/") || pathname.startsWith("/contracts/copy/") || pathname.startsWith("/pay/") || pathname.startsWith("/receipt/") || pathname.startsWith("/refer/") || pathname.startsWith("/unsubscribe/") || pathname.startsWith("/api/leads/intake") || pathname.startsWith("/api/stripe/webhook") || pathname === "/api/health" || pathname.startsWith("/api/cron/") || pathname.startsWith("/api/meetings/calendar/")) return NextResponse.next();
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token && (await verifySession(token))) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", req.url));
}

// Static brand files (logo, icon) are public so the login and client pages can show them.
export const config = { matcher: "/((?!_next/static|_next/image|favicon.ico|icon.png|brand/).*)" };
