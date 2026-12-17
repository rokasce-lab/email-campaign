import { sqlite } from "@/server/db";

export const dynamic = "force-dynamic";

/** Platform health check — verifies the volume is readable, not just that Node is up. */
export async function GET() {
  try {
    sqlite.prepare("select 1").get();
    return Response.json({ ok: true, db: "up" });
  } catch (error) {
    return Response.json(
      { ok: false, db: "down", error: String(error) },
      { status: 503 },
    );
  }
}
