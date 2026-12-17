import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { assetVersions } from "@/server/db/schema";
import { storage } from "@/server/assets/store";
import { getCurrentUser } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * Serves an uploaded image to a signed-in user, so the Visuals tab and the
 * brief can show what was uploaded instead of a filename. Production emails
 * never point here — they need the public URL recorded on the version.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ versionId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("Sign in to view assets", { status: 401 });

  const { versionId } = await params;
  const version = await db.query.assetVersions.findFirst({
    where: eq(assetVersions.id, versionId),
  });
  if (!version) return new NextResponse("Not found", { status: 404 });

  let bytes: Buffer;
  try {
    bytes = await storage.get(version.storageKey);
  } catch {
    // The row exists but the file does not — a volume restored without its
    // assets, or a seed that never wrote one. The export marks the same case
    // with a .MISSING.txt; here a 404 keeps the <img> a broken image, not a
    // server error.
    return new NextResponse("The file for this version is missing from storage", { status: 404 });
  }
  // `?download=1` saves the file under its brand filename — the developer's
  // route to the Braze media library while there is no CDN.
  const download = new URL(req.url).searchParams.get("download") === "1";
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": version.mime,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${version.filename}"`,
    },
  });
}
