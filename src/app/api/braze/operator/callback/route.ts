import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth";
import { finishSignIn } from "@/server/braze/operator-signin";

export const dynamic = "force-dynamic";

/** Where Braze sends the admin's browser back to. This exact address is what a Braze admin approves. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("Sign in to Content Factory first, then start the Braze sign-in again.", { status: 401 });
  if (user.role !== "admin") return new NextResponse("Only an admin signs the app in to Braze.", { status: 403 });
  const out = await finishSignIn(new URL(req.url).searchParams, user.id);
  if ("error" in out) return new NextResponse(out.error, { status: 400 });
  return new NextResponse("Content Factory is signed in to Braze's assistant. You can close this tab.", { status: 200 });
}
