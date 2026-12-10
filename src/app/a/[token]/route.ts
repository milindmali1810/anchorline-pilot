// Access-link route: /a/<token> → signed session cookie → role view. Invalid → bare 404 that reveals nothing.
import { NextResponse, connection, type NextRequest } from "next/server";
import { encodeSession, SESSION_COOKIE, sessionCookieOptions } from "@/auth/session";
import { DESTINATION, resolveAccessLink } from "@/auth/links";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer", // the token is in the URL; never leak it via Referer
  "X-Robots-Tag": "noindex, nofollow",
};

function notFound() {
  return new NextResponse("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS } });
}

export async function GET(request: NextRequest, ctx: RouteContext<"/a/[token]">) {
  await connection();
  const { token } = await ctx.params;
  let session = null;
  try {
    session = await resolveAccessLink(token);
  } catch {
    // DB unavailable: say "try again" rather than 404 a valid link. Reveals nothing about the token.
    return new NextResponse("Temporarily unavailable. Please try again in a minute.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "30", ...SECURITY_HEADERS },
    });
  }
  if (!session) return notFound();
  const res = NextResponse.redirect(new URL(DESTINATION[session.role], request.url), { status: 303, headers: SECURITY_HEADERS });
  res.cookies.set(SESSION_COOKIE, encodeSession(session), sessionCookieOptions);
  return res;
}
