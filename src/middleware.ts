import { NextResponse, type NextRequest } from "next/server";

/**
 * Signed-out requests to the app go to the sign-in page before any server
 * component runs. The cookie's *presence* is all that is checked here — the
 * edge runtime cannot open the database — so a stale cookie still reaches the
 * page, where `requireUser()` refuses it and the layout redirects.
 */
export function middleware(request: NextRequest) {
  if (request.cookies.has("cf_session")) return NextResponse.next();
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/campaigns/:path*", "/admin/:path*"],
};
