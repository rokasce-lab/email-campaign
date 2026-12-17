import { VisualsPanel, type AppImageBrief } from "@/components/visuals-panel";
import { appImageSlots } from "@/lib/spec/app-images";
import { CHANNEL_LABELS } from "@/lib/spec/schema";
import { FocusOnLoad } from "@/components/focus-on-load";
import { CampaignMoves } from "@/components/campaign-moves";
import { VisualsForm } from "@/components/visuals-form";
import { assetsForCampaign, imageAiStatus } from "@/server/actions/assets";
import { SPECS } from "@/lib/schemas/asset-specs";
import { visualBrief } from "@/lib/spec/visuals";
import { currentBriefVersion, itemsForCampaign } from "@/server/actions/copy";
import { getCampaign } from "@/server/actions/campaigns";
import { commentsForCampaign } from "@/server/actions/comments";
import { getCurrentUser } from "@/server/auth";
import { can, visualsFormNote } from "@/server/workflow/rights";
import { positionOf } from "@/server/workflow/states";
import { getConfig } from "@/server/config";
import { templateFor } from "@/server/templates/registry";
import { emailIconBullets, emailImageSlots } from "@/server/templates/image-slots";

export const dynamic = "force-dynamic";

export default async function VisualsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ focus?: string }>;
}) {
  const { id } = await params;
  const { focus } = await searchParams;
  const [campaign, version, rows, user, config, items, imageAi, comments] = await Promise.all([
    getCampaign(id),
    currentBriefVersion(id),
    assetsForCampaign(id),
    getCurrentUser(),
    getConfig(),
    itemsForCampaign(id),
    imageAiStatus(),
    commentsForCampaign(id),
  ]);
  const brief = version?.payload ?? null;
  const spec = version?.spec ?? null;

  const template = templateFor(brief?.templateKey ?? "");
  const needsHero = template?.requiresHero ?? false;
  const needsSpot = template?.requiresSpot ?? false;

  const iconBullets = template?.supportsIcons ? emailIconBullets(items).map((b) => b.lead || b.text) : [];
  const iconsNeeded = iconBullets.length;

  const at = campaign ? positionOf(campaign) : null;
  const role = user?.role;
  const canEdit = can(at, role, "uploadAssets");
  const canApprove = can(at, role, "approveAssets");
  const canUploadReference = can(at, role, "references");

  // References from the brief are context, not slots: they sit outside the grid.
  const slots = rows.filter((a) => a.kind !== "reference");
  const references = rows.filter((a) => a.kind === "reference");

  const editsStep2 = can(at, role, "visuals");
  // The image slots are the email's, so a spec campaign generates them from the Email section.
  const email = spec ? visualBrief(spec, "email") : null;
  const slotReferences = email ? references.filter((r) => email.references.includes(r.id)) : references;

  const toRow = (a: (typeof rows)[number]) => ({
    id: a.id,
    kind: a.kind,
    label: a.label,
    status: a.status,
    spec: SPECS[a.kind],
    generationModel: a.generationModel,
    version: a.version
      ? {
          id: a.version.id,
          filename: a.version.filename,
          width: a.version.width,
          height: a.version.height,
          bytes: a.version.bytes,
          altText: a.version.altText,
          publicUrl: a.version.publicUrl,
          versionNo: a.version.versionNo,
          source: a.version.source,
          promptUsed: a.version.promptUsed,
        }
      : null,
    versions: a.versions.map((v) => ({
      id: v.id,
      versionNo: v.versionNo,
      filename: v.filename,
      source: v.source,
      width: v.width,
      height: v.height,
      bytes: v.bytes,
      createdAt: v.createdAt.toISOString(),
    })),
  });

  const appSlots = spec ? appImageSlots(spec) : [];
  const appBriefs = Object.fromEntries(
    appSlots.map(({ channel }) => {
      const b = visualBrief(spec!, channel);
      const brief: AppImageBrief = {
        section: CHANNEL_LABELS[channel],
        requirement: b.requirement,
        description: b.description,
        references: references.filter((r) => b.references.includes(r.id)).map(toRow),
      };
      return [channel, brief];
    }),
  );

  return (
    <div className="space-y-6">
      <FocusOnLoad path={focus} />
      {spec && !editsStep2 && user && at && (
        <p className="bodyXs text-tertiary">{visualsFormNote(at, user.role)}</p>
      )}
      {spec && (
        <VisualsForm
          campaignId={id}
          initial={spec}
          readOnly={!editsStep2}
          canUploadReference={canUploadReference}
          emailSlots={emailImageSlots(spec)}
          references={references.map((r) => ({
            id: r.id,
            label: r.label,
            versionId: r.version?.id ?? null,
            filename: r.version?.filename ?? null,
            bytes: r.version?.bytes ?? null,
          }))}
        />
      )}
      <VisualsPanel
        campaignId={id}
        needsHero={needsHero}
        needsSpot={needsSpot}
        takesIcons={template?.supportsIcons ?? false}
        heroSpec={SPECS.hero}
        iconsNeeded={iconsNeeded}
        iconBullets={iconBullets}
        publicBaseUrl={config.publicAssetBaseUrl}
        canEdit={canEdit}
        canApprove={canApprove}
        canUploadReference={canUploadReference}
        assets={slots.map(toRow)}
        references={slotReferences.map(toRow)}
        visualDirection={email ? email.description : (brief?.visualDirection ?? "")}
        imageAi={imageAi}
        step2={email && { section: "Email", requirement: email.requirement }}
        appSlots={appSlots}
        appBriefs={appBriefs}
        comments={comments.filter((c) => c.targetType === "asset_version")}
        canComment={can(at, role, "annotate")}
      />

      {at && user && <CampaignMoves campaignId={id} at={at} role={user.role} showEditDetails />}
    </div>
  );
}
