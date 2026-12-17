import { eq } from "drizzle-orm";
import { CopyWorkspace } from "@/components/copy-workspace";
import { changeRequests, type ItemView } from "@/components/copy-items";
import { db } from "@/server/db";
import { disclaimers as disclaimersTable } from "@/server/db/schema";
import {
  approvalsForCampaign,
  diffSinceLastApproval,
  getCampaign,
} from "@/server/actions/campaigns";
import { GateApproval } from "@/components/gate-approval";
import { CopyProgress } from "@/components/copy-progress";
import { CampaignMoves } from "@/components/campaign-moves";
import { currentBrief, currentSpec, itemsForCampaign, versionsForCampaign } from "@/server/actions/copy";
import { nothingBuilt } from "@/lib/spec/schema";
import { commentsForCampaign } from "@/server/actions/comments";
import { assetsForCampaign } from "@/server/actions/assets";
import { approvedAppImages } from "@/lib/spec/app-images";
import { aiStatus, generationStatus } from "@/server/actions/ai";
import { regenGroupFor } from "@/server/ai/scope";
import { getCurrentUser } from "@/server/auth";
import { copyRightsFor, pausedFor } from "@/server/workflow/rights";
import { positionOf, TERMINAL_STATES } from "@/server/workflow/states";
import { canAdvance, findTransition } from "@/server/workflow/transitions";
import { ruleExceptionsFor } from "@/server/actions/rule-exceptions";
import { RuleExceptions } from "@/components/rule-exceptions";
import type { Channel } from "@/lib/schemas/types";
import { touchpointsFor } from "@/lib/schemas/brief";
import { BLOCK_KINDS, type BlockKind } from "@/lib/schemas/blocks";
import { DEFAULT_BLOCK_LIMITS } from "@/lib/schemas/field-registry";
import { TEMPLATES } from "@/server/templates/registry";
import { axesFor } from "@/lib/schemas/brief";
import { variantDisplayLabel, variantTuples, encodeVariantKey } from "@/lib/schemas/variant-key";
import type { LintFinding } from "@/lib/schemas/copy";

export const dynamic = "force-dynamic";

export default async function CopyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [
    campaign,
    brief,
    items,
    user,
    disclaimerRows,
    approvals,
    comments,
    ai,
    versions,
    generation,
    spec,
    assetRows,
    exceptions,
  ] =
    await Promise.all([
      getCampaign(id),
      currentBrief(id),
      itemsForCampaign(id),
      getCurrentUser(),
      db.query.disclaimers.findMany({ where: eq(disclaimersTable.active, true) }),
      approvalsForCampaign(id),
      commentsForCampaign(id),
      aiStatus(),
      versionsForCampaign(id),
      generationStatus(id),
      currentSpec(id),
      assetsForCampaign(id),
      ruleExceptionsFor(id),
    ]);

  // Variant keys are canonical identifiers; only the brief knows the labels
  // they stand for, so resolve them here rather than shipping keys to the UI.
  const axes = brief ? axesFor(brief) : [];
  const touchpointNames = new Map(
    (brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.name || t.key]),
  );
  // The Template row is retention's, and it lives on the touchpoint rather than
  // in the copy payload. Resolve the display name here — the source document
  // shows "Standard with image", not the key.
  const templateNames = new Map(
    (brief ? touchpointsFor(brief) : []).map((t) => {
      const key = t.templateKey || brief?.templateKey || "";
      return [t.key, TEMPLATES[key as keyof typeof TEMPLATES]?.name ?? key];
    }),
  );

  // Order the way the brief document orders things: touchpoints in send order,
  // then EMAIL before its notifications, then variants. SQL sorts `channel`
  // alphabetically, which puts CONTENT CARD ahead of EMAIL.
  const touchpointOrder = new Map(
    (brief ? touchpointsFor(brief) : []).map((t, i) => [t.key, i]),
  );
  // Variants in *declared* axis order, not the order of their storage keys.
  // `encodeVariantKey` sorts axis keys alphabetically so the canonical form is
  // stable, which for vertical x pricing puts "pricing" first and sorts the
  // columns A·DP, B·DP, A·Main, B·Main. The document reads A·Main, A·DP,
  // B·Main, B·DP. `variantTuples` enumerates in declared order with the first
  // axis varying slowest, which is exactly that.
  const variantOrder = new Map(
    variantTuples(axes).map((t, i) => [encodeVariantKey(t), i]),
  );
  const ordered = [...items].sort((a, b) => {
    const tp =
      (touchpointOrder.get(a.touchpointKey) ?? 99) -
      (touchpointOrder.get(b.touchpointKey) ?? 99);
    if (tp !== 0) return tp;
    const block =
      BLOCK_KINDS.indexOf(a.channel as (typeof BLOCK_KINDS)[number]) -
      BLOCK_KINDS.indexOf(b.channel as (typeof BLOCK_KINDS)[number]);
    if (block !== 0) return block;
    const va = variantOrder.get(a.variantKey);
    const vb = variantOrder.get(b.variantKey);
    if (va !== undefined && vb !== undefined) return va - vb;
    return a.variantKey.localeCompare(b.variantKey);
  });

  // Declared character limits live on the brief's blocks; the editor shows
  // them as n/limit so a 40-character push title reads as over before lint says so.
  const touchpointBlocks = new Map(
    (brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.blocks]),
  );
  const limitsFor = (touchpointKey: string, channel: string) => {
    const kind = channel as BlockKind;
    const block = touchpointBlocks
      .get(touchpointKey)
      ?.find((b) => b.kind === kind);
    const defaults = DEFAULT_BLOCK_LIMITS[kind] ?? {
      titleLimit: null,
      bodyLimit: null,
    };
    return {
      titleLimit: block?.titleLimit ?? defaults.titleLimit,
      bodyLimit: block?.bodyLimit ?? defaults.bodyLimit,
    };
  };

  const views: ItemView[] = ordered.map((item) => ({
    id: item.id,
    channel: item.channel as Channel,
    touchpointKey: item.touchpointKey,
    variantKey: item.variantKey,
    touchpointName: touchpointNames.get(item.touchpointKey) ?? item.touchpointKey,
    variantLabel: variantDisplayLabel(axes, item.variantKey),
    templateName: templateNames.get(item.touchpointKey) ?? "",
    status: item.status,
    payload: item.version?.payload ?? null,
    lint: (item.version?.lint ?? []) as LintFinding[],
    versionNo: item.version?.versionNo ?? null,
    versionId: item.currentVersionId ?? null,
    ...limitsFor(item.touchpointKey, item.channel),
    regenGroupTuple:
      item.channel === "email" && brief ? regenGroupFor(brief, item) : null,
  }));

  const at = campaign ? positionOf(campaign) : null;
  const rights = copyRightsFor(at, user?.role);

  if (!brief)
    return (
      <p className="card p-6 bodySm text-tertiary">
        Save the brief first — copy items are created from its sends and variants.
      </p>
    );

  const unbuilt = nothingBuilt(spec);
  if (unbuilt) return <p className="card p-6 bodySm text-tertiary">{unbuilt}</p>;

  const inReview = campaign?.status === "COPY_REVIEW";
  // The same table the server checks: the move exists for this role and the campaign is not paused.
  const canSign = Boolean(at && user && findTransition(at, "OUTPUT", user.role));
  const canSend = Boolean(at && user && findTransition(at, "COPY_REVIEW", user.role));
  // Whoever may move the campaign on may also set a guardrail aside on it, with a reason.
  const canSetAside = Boolean(at && user && canAdvance(at, user.role));
  // At Output the copy is signed off: what was set aside can still be withdrawn, but nothing new is set aside there.
  const canSetAsideNew = canSetAside && at?.status !== "OUTPUT";
  // addQuotableFact is the requester's and refused once the campaign is done or cancelled.
  const canEditBrief =
    (user?.role === "retention" || user?.role === "admin") && !!at && !TERMINAL_STATES.includes(at.status);
  const atPreview = campaign?.status === "PREVIEW";
  const openBlocking = comments.filter(
    (c) => !c.resolvedAt && c.blocking,
  ).length;
  const approvedCount = views.filter((v) => v.status === "approved").length;
  const failingItems = views.filter((v) =>
    v.lint.some((l) => l.level === "fail"),
  ).length;

  return (
    <div className="space-y-6">
      {views.length > 0 && (
        <CopyProgress
          atPreview={atPreview}
          canSend={canSend}
          approved={approvedCount}
          withCopy={views.filter((v) => v.versionNo !== null).length}
          total={views.length}
          blockingComments={openBlocking}
          guardrailFailures={failingItems}
          changeRequests={changeRequests(views, comments)}
          itemsPath={`/campaigns/${id}/${inReview ? "review" : "copy"}`}
        >
          {inReview && user && (
            <GateApproval
              embedded
              campaignId={id}
              gate="copy"
              from="COPY_REVIEW"
              to="OUTPUT"
              sinceLast={await diffSinceLastApproval({
                campaignId: id,
                gate: "copy",
                userId: user.id,
              })}
              approvals={approvals}
              actionLabel="Sign off the copy"
              disabled={!canSign || openBlocking > 0}
              disabledReason={
                at?.paused
                  ? pausedFor("sign off the copy", user.role)
                  : !canSign
                  ? "Your role cannot sign off the copy."
                  : openBlocking > 0
                    ? `${openBlocking} open comment(s) must be resolved first.`
                    : undefined
              }
            />
          )}
        </CopyProgress>
      )}

      <RuleExceptions exceptions={exceptions} canWithdraw={canSetAside} />

      <CopyWorkspace
        campaignId={id}
        items={views}
        sender={brief.sender}
        urlOptions={brief.facts.urls.map((u) => ({
          key: u.key,
          label:
            u.label || (u.key === "url_primary" ? "Landing page" : u.key),
        }))}
        disclaimers={disclaimerRows.map((d) => ({ id: d.id, label: d.label }))}
        rights={rights}
        comments={comments}
        ai={ai}
        versions={versions}
        canEditBrief={canEditBrief}
        canSetAside={canSetAsideNew}
        deal={spec?.details.deal ?? null}
        inReview={inReview}
        initialGeneration={generation}
        appImages={spec ? approvedAppImages(spec, assetRows) : {}}
      />
      {user && at && <CampaignMoves campaignId={id} at={at} role={user.role} />}
    </div>
  );
}
