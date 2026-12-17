import { notFound, redirect } from "next/navigation";
import { getConfig } from "@/server/config";
import { FocusOnLoad } from "@/components/focus-on-load";
import { CampaignMoves } from "@/components/campaign-moves";
import { SpecForm } from "@/components/spec-form";
import { getCampaign, listCampaigns } from "@/server/actions/campaigns";
import { envFlag } from "@/server/env";
import { getHub, knowledgeHubEnabled } from "@/server/knowledge/store";
import type { KnowledgeHub } from "@/lib/knowledge/hub";
import { currentSpec } from "@/server/actions/copy";
import { getCurrentUser } from "@/server/auth";
import { readContentBlocks } from "@/server/braze/content-blocks";
import { can, refusal } from "@/server/workflow/rights";
import { productTemplateKit } from "@/server/product-kit";
import { positionOf } from "@/server/workflow/states";

export const dynamic = "force-dynamic";

export default async function DetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ focus?: string }>;
}) {
  const { id } = await params;
  const { focus } = await searchParams;
  const [campaign, spec, user, blocks, config] = await Promise.all([
    getCampaign(id),
    currentSpec(id),
    getCurrentUser(),
    readContentBlocks(),
    getConfig(),
  ]);
  if (!campaign) notFound();
  if (!spec) redirect(`/campaigns/${id}/brief`);

  const at = positionOf(campaign);
  const editable = can(at, user?.role, "details");

  // DEMO: the fill modes shown to the team, with the campaigns one could copy from.
  let demoFill: { past: Array<{ id: string; name: string; details: typeof spec.details }>; hub: KnowledgeHub; hubLink: boolean; quarter: string | null } | null = null;
  if (editable && envFlag("DEMO_FILL_MODES", false)) {
    const others = (await listCampaigns()).filter((c) => c.id !== id);
    const specs = await Promise.all(others.map(async (c) => ({ c, spec: await currentSpec(c.id) })));
    demoFill = {
      hub: await getHub(),
      hubLink: knowledgeHubEnabled(),
      quarter: campaign.quarterTag,
      past: specs.flatMap(({ c, spec: s }) => (s?.details.promotedAction.trim() ? [{ id: c.id, name: c.name, details: s.details }] : [])),
    };
  }

  return (
    <div className="space-y-6">
      {!editable && user && <p className="bodyXs text-tertiary">{refusal(at, "details", user.role)}</p>}
      <FocusOnLoad path={focus} />
      <SpecForm
        campaignId={id}
        initial={spec}
        readOnly={!editable}
        blocks={blocks}
        teamRules={config.teamRules}
        productId={campaign.workstreamId}
        templateKit={await productTemplateKit(campaign.workstreamId)}
        demoFill={demoFill}
      />
      {user && <CampaignMoves campaignId={id} at={at} role={user.role} showEditDetails />}
    </div>
  );
}
