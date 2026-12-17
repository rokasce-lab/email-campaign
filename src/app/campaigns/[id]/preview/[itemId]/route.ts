import { NextResponse } from "next/server";
import { previewImagesForCampaign, previewSend } from "@/server/actions/render";
import { getCurrentUser } from "@/server/auth";
import { previewHtml, withPlaceholderNote, withTemplateNote } from "@/lib/preview-html";

export const dynamic = "force-dynamic";

/** The email as Assemble would build it from the copy saved now, for the copy and review pages. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  if (!(await getCurrentUser())) return new NextResponse("Sign in to view the preview", { status: 401 });
  const { id, itemId } = await params;
  const preview = await previewSend(id, itemId);
  if (!preview) return new NextResponse("There is no email to preview for this item", { status: 404 });
  if ("refused" in preview) return new NextResponse(preview.refused, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const html = withTemplateNote(
    withPlaceholderNote(
      previewHtml(preview.html, await previewImagesForCampaign(id), preview.branch),
      preview.placeholders,
    ),
    preview.templateNote,
  );
  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Preview-Placeholders": preview.placeholders.join(", "),
    },
  });
}
