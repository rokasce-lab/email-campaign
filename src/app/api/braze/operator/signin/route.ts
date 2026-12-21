import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth";
import { startSignIn } from "@/server/braze/operator-signin";

export const dynamic = "force-dynamic";

/**
 * Sends an admin's browser to Braze to sign the app in to Braze's assistant,
 * as the dedicated Braze user the build acts as. Done once, and again only
 * when Braze ends the sign-in.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("Sign in first.", { status: 401 });
  if (user.role !== "admin") return new NextResponse("Only an admin signs the app in to Braze.", { status: 403 });
  const out = await startSignIn(user.id);
  if ("error" in out) return new NextResponse(out.error, { status: 400 });
  return NextResponse.redirect(out.url);
}
