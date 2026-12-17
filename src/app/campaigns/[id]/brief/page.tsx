import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { BriefForm } from "@/components/brief-form";
import { db } from "@/server/db";
import { disclaimers as disclaimersTable, contentItems } from "@/server/db/schema";
import { getCampaign } from "@/server/actions/campaigns";
import { currentBriefVersion } from "@/server/actions/copy";
import { assetsForCampaign } from "@/server/actions/assets";
import { getCurrentUser } from "@/server/auth";
import { can, refusal } from "@/server/workflow/rights";
import { positionOf } from "@/server/workflow/states";
import { briefPayload } from "@/lib/schemas/brief";
import { materialiseLegacy } from "@/lib/brief-builder";
import { decodeVariantKey } from "@/lib/schemas/variant-key";
import { TEMPLATES, TEMPLATE_KEYS } from "@/server/templates/registry";

export const dynamic = "force-dynamic";

export default async function BriefPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [campaign, version, user, assetRows, disclaimerRows, items] = await Promise.all([
    getCampaign(id),
    currentBriefVersion(id),
    getCurrentUser(),
    assetsForCampaign(id),
    db.query.disclaimers.findMany({ where: eq(disclaimersTable.active, true) }),
    db.query.contentItems.findMany({
      where: eq(contentItems.campaignId, id),
      columns: { touchpointKey: true, variantKey: true },
    }),
  ]);

  if (version?.spec) redirect(`/campaigns/${id}/details`);
  const brief = version?.payload ?? null;

  // Which structural keys existing copy is attached to. `saveBrief` refuses to
  // rename or remove these; the form disables exactly those controls.
  const axisValues: Record<string, string[]> = {};
  for (const item of items)
    for (const [axis, value] of Object.entries(decodeVariantKey(item.variantKey))) {
      const seen = (axisValues[axis] ??= []);
      if (!seen.includes(value)) seen.push(value);
    }
  const lockedKeys = {
    touchpoints: [...new Set(items.map((i) => i.touchpointKey))],
    axisValues,
  };

  const at = campaign ? positionOf(campaign) : null;
  const editable = can(at, user?.role, "details");

  // Reference images are context rather than structure, so they can be added
  // as long as the campaign is alive — a designer mid-visuals included.
  const references = assetRows
    .filter((a) => a.kind === "reference")
    .map((a) => ({
      id: a.id,
      label: a.label,
      versionId: a.version?.id ?? null,
      filename: a.version?.filename ?? null,
      bytes: a.version?.bytes ?? null,
    }));
  const canUploadReference = can(at, user?.role, "references");

  // A brief saved before the builder, or a freshly created one, has only a
  // name and the legacy matrix — give the form explicit sends to edit.
  const initial = materialiseLegacy(
    brief ?? briefPayload.parse({ campaignName: campaign?.name ?? "" }),
    items.length > 0,
  );

  return (
    <div className="space-y-6">
      {!editable && user && at && (
        <p className="bodyXs text-tertiary">{refusal(at, "details", user.role)}</p>
      )}
      <BriefForm
        campaignId={id}
        initial={initial}
        templates={TEMPLATE_KEYS.map((k) => ({ key: k, name: TEMPLATES[k].name }))}
        disclaimers={disclaimerRows.map((d) => ({ id: d.id, label: d.label, text: d.text }))}
        lockedKeys={lockedKeys}
        readOnly={!editable}
        references={references}
        canUploadReference={canUploadReference}
      />
    </div>
  );
}
