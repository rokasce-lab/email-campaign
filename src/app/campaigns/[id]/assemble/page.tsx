import { AssemblePanel, type RenderRow } from "@/components/assemble-panel";
import { getCampaign } from "@/server/actions/campaigns";
import { previewImagesForCampaign, rendersForCampaign } from "@/server/actions/render";
import { getCurrentUser } from "@/server/auth";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { nothingBuilt } from "@/lib/spec/schema";
import { axesFor, touchpointsFor } from "@/lib/schemas/brief";
import { variantDisplayLabel } from "@/lib/schemas/variant-key";
import type { ValidationReport } from "@/lib/schemas/types";
import { exportable, positionOf, TERMINAL_STATES } from "@/server/workflow/states";
import { pausedFor } from "@/server/workflow/rights";
import { brazeStatus } from "@/server/braze/status";
import { inboxTestView } from "@/server/braze/inbox-test";

export const dynamic = "force-dynamic";

export default async function AssemblePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [campaign, rows, user, brief, previewImages, spec] = await Promise.all([
    getCampaign(id),
    rendersForCampaign(id),
    getCurrentUser(),
    currentBrief(id),
    previewImagesForCampaign(id),
    currentSpec(id),
  ]);
  const unbuilt = nothingBuilt(spec);
  if (unbuilt) return <p className="card p-6 bodySm text-tertiary">{unbuilt}</p>;

  // Only the brief knows that `t2 · pricing=dp|vertical=b` reads as
  // "Early renewal #2 · B · DP"; resolve the labels here rather than shipping keys.
  const axes = brief ? axesFor(brief) : [];
  const touchpointNames = new Map(
    (brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.name || t.key]),
  );

  const canAssemble =
    ["developer", "retention", "admin"].includes(user?.role ?? "") &&
    !["CANCELLED"].includes(campaign?.status ?? "");

  const canExport = campaign ? exportable(positionOf(campaign)) : false;
  const exportNote =
    !campaign || canExport || TERMINAL_STATES.includes(campaign.status)
      ? null
      : campaign.pausedAt
        ? pausedFor("download the export", user?.role)
        : "Export unlocks once the copy is signed off and the campaign is at Output.";
  const renders: RenderRow[] = rows.map((r) => ({
    id: r.id,
    html: r.html,
    plainText: r.plainText,
    htmlHash: r.htmlHash,
    status: r.status,
    report: r.report as ValidationReport,
    touchpointKey: r.touchpointKey,
    variantKey: r.variantKey,
    touchpointName: touchpointNames.get(r.touchpointKey) ?? r.touchpointKey,
    variantLabel: variantDisplayLabel(axes, r.variantKey),
    current: r.current,
  }));

  return (
    <AssemblePanel
      campaignId={id}
      renders={renders}
      previewImages={previewImages}
      canAssemble={canAssemble}
      canExport={canExport}
      exportNote={exportNote}
      campaignName={spec?.details.campaignName.trim() || campaign?.name || ""}
      braze={canExport && canAssemble ? await brazeStatus(id) : null}
      inboxTest={campaign && user && canAssemble ? await inboxTestView(id, positionOf(campaign), user.role) : null}
    />
  );
}
