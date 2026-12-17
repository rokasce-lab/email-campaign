import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { CampaignList } from "@/components/campaign-list";
import { listCampaigns, listWorkstreams } from "@/server/actions/campaigns";
import { getCurrentUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export default async function CampaignsPage() {
  // A stale cookie gets past the middleware; the session check does not.
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const [campaigns, workstreams] = await Promise.all([listCampaigns(), listWorkstreams()]);
  const canCreate = user?.role === "retention" || user?.role === "admin";

  return (
    <Shell breadcrumb="Campaigns">
      <div>
        <h1 className="headingSm">Campaigns</h1>
        <p className="mt-1 bodySm text-tertiary">
          Details → visuals → preview → copywriter review → output. The details and the copy are each signed off before the campaign moves on.
        </p>
      </div>

      <CampaignList
        rows={campaigns.map((c) => ({
          id: c.id,
          name: c.name,
          status: c.status,
          paused: c.pausedAt !== null,
          quarterTag: c.quarterTag,
          workstream: c.workstream,
          owner: c.owner,
        }))}
        workstreams={workstreams.map((w) => ({ id: w.id, name: w.name }))}
        canCreate={canCreate}
      />
    </Shell>
  );
}
