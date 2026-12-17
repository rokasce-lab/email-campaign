import { rulesFor } from "@/lib/rules/team-rules";
import Link from "next/link";
import { getConfig } from "@/server/config";
import { notFound, redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { StatusBadge } from "@/components/status-badge";
import { CampaignMoves } from "@/components/campaign-moves";
import { CampaignTabs } from "@/components/campaign-tabs";
import { getCampaign } from "@/server/actions/campaigns";
import { currentBriefVersion } from "@/server/actions/copy";
import { getCurrentUser } from "@/server/auth";
import { campaignGaps } from "@/lib/spec/gaps";
import { positionOf, STEP_TAB, stepIndex } from "@/server/workflow/states";
import { productTemplateKit } from "@/server/product-kit";
import { TEMPLATE_KEYS } from "@/server/templates/registry";

// Request-scoped: reads the session cookie and per-user rows. Declaring it
// keeps `next build` from attempting a prerender, which would run the query
// against whatever database the build host happens to have.
export const dynamic = "force-dynamic";

/**
 * The mind map's five steps, then the audit trail. Preview and review share one
 * workspace. A tab with a `step` is that step's screen and shows whether the
 * campaign has passed it, is at it, or has not reached it.
 */
const tabsFor = (hasSpec: boolean) => [
  // A campaign started before the details form is edited on the older brief form.
  { slug: hasSpec ? STEP_TAB.DETAILS : "brief", label: "Campaign details", step: 0 },
  { slug: STEP_TAB.VISUALS, label: "Visuals", step: 1 },
  { slug: STEP_TAB.PREVIEW, label: "Preview", step: 2 },
  { slug: STEP_TAB.COPY_REVIEW, label: "Copywriter review", step: 3 },
  { slug: STEP_TAB.OUTPUT, label: "Output", step: 4 },
  { slug: "activity", label: "Activity" },
];

export default async function CampaignLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [campaign, user] = await Promise.all([getCampaign(id), getCurrentUser()]);
  if (!campaign) notFound();
  if (!user) redirect("/login");

  const at = positionOf(campaign);
  const [version, config, kit] = await Promise.all([currentBriefVersion(id), getConfig(), productTemplateKit(campaign.workstreamId)]);
  const missing = campaignGaps(version, TEMPLATE_KEYS, rulesFor(config.teamRules, campaign.workstreamId).naming, kit);

  return (
    <Shell
      breadcrumb={
        <Link href="/campaigns" className="hover:underline">
          Campaigns
        </Link>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="headingSm">{campaign.name}</h1>
          {campaign.quarterTag && (
            <p className="bodyXs text-tertiary">{campaign.quarterTag}</p>
          )}
        </div>
        <StatusBadge status={at.status} paused={at.paused} />
      </div>

      <CampaignMoves campaignId={id} at={at} role={user.role} />

      <CampaignTabs
        campaignId={id}
        tabs={tabsFor(Boolean(version?.spec))}
        // A cancelled campaign sits outside the flow: no step is "current".
        currentStep={at.status === "CANCELLED" ? null : stepIndex(at.status)}
        missing={{ details: missing.details.length, visuals: missing.visuals.length }}
      />

      <div className="mt-6">{children}</div>
    </Shell>
  );
}
