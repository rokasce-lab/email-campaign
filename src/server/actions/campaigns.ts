"use server";

import { rulesFor } from "@/lib/rules/team-rules";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { userError } from "@/server/user-error";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/server/db";
import {
  approvals,
  briefs,
  briefVersions,
  campaigns,
  contentItems,
  contentVersions,
  events,
  users,
  workstreams,
} from "@/server/db/schema";
import { requireRole, requireUser } from "@/server/auth";
import { itemLabel } from "@/server/copy/expected-cells";
import { TEMPLATE_KEYS } from "@/server/templates/registry";
import type { LintFinding } from "@/lib/schemas/copy";
import { briefGaps, briefPayload, type BriefGap } from "@/lib/schemas/brief";
import type { ApprovalGate } from "@/lib/schemas/types";
import { diffPayloads, summariseDiff, type FieldDiff } from "@/lib/diff";
import { STATE_LABELS, TERMINAL_STATES, type CampaignState } from "@/server/workflow/states";
import { logEvent, transition, TransitionError } from "@/server/workflow/engine";
import { addApprovedExamples } from "@/server/examples/promote";
import { getConfig } from "@/server/config";
import { guidanceFor } from "@/server/ai/guidance";
import type { Blocker, Move } from "@/server/workflow/transitions";
import { campaignDetails, campaignSpec, blankSpec, type CampaignSpec } from "@/lib/spec/schema";
import { detailsGaps, type Gap } from "@/lib/spec/rules";
import { visualsGaps } from "@/lib/spec/visuals";
import { dealFieldFor, quotableField } from "@/lib/spec/quotable";
import { specToBrief } from "@/lib/spec/to-brief";
import { currentBriefVersion, currentSpec } from "./copy";
import { relintCurrentVersion } from "@/server/copy/write-version";
import { writeBriefVersion } from "@/server/brief/write-version";
import type { LostCopy } from "@/server/copy/expected-cells";
import { requireRightOn } from "@/server/workflow/require-right";
import { choiceText } from "@/lib/spec/labels";
import { productTemplateKit } from "@/server/product-kit";
import { draftDescription, type DescriptionDraft } from "@/server/ai/visuals/draft-description";

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);

export async function createCampaign(
  formData: FormData,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await requireRole("retention");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Give the campaign a name." };

  const ws = await db.query.workstreams.findFirst({
    where: eq(workstreams.id, String(formData.get("workstreamId") ?? "")),
  });
  if (!ws) return { ok: false, error: "Pick a product." };

  const base = slugify(name);
  const taken = await db.query.campaigns.findMany();
  const slug = taken.some((c) => c.slug === base)
    ? `${base}-${taken.length + 1}`
    : base;

  const [campaign] = await db
    .insert(campaigns)
    .values({
      workstreamId: ws.id,
      name,
      slug,
      quarterTag: String(formData.get("quarterTag") ?? "").trim() || null,
      status: "DETAILS" satisfies CampaignState,
      ownerUserId: user.id,
    })
    .returning();

  const [brief] = await db
    .insert(briefs)
    .values({ campaignId: campaign.id })
    .returning();

  const spec = blankSpec();

  const [version] = await db
    .insert(briefVersions)
    .values({
      briefId: brief.id,
      versionNo: 1,
      payload: specToBrief(spec),
      spec,
      createdBy: user.id,
    })
    .returning();

  await db
    .update(briefs)
    .set({ currentVersionId: version.id })
    .where(eq(briefs.id, brief.id));

  await logEvent({
    campaignId: campaign.id,
    actorId: user.id,
    type: "campaign.created",
    payload: { name, slug },
  });

  revalidatePath("/campaigns");
  return { ok: true, id: campaign.id };
}

/**
 * The brief as typed into the old form. It stores no spec, so a campaign saved
 * this way is judged by the brief itself from then on.
 */
export async function saveBrief(
  campaignId: string,
  payload: unknown,
): Promise<{ missing: string[]; gaps: BriefGap[] }> {
  const user = await requireUser();
  if (await currentSpec(campaignId))
    throw userError(
      "This campaign's brief is built from its Campaign details. Change it there, for example a price in Deal.",
    );
  const parsed = briefPayload.parse(payload);
  await writeBriefVersion(user, campaignId, parsed, null, "details");
  const gaps = briefGaps(parsed, { knownTemplateKeys: TEMPLATE_KEYS });
  return { missing: gaps.map((g) => g.label), gaps };
}

export type SaveDetailsResult =
  | { status: "saved"; gaps: Gap[] }
  | { status: "needs_confirmation"; items: LostCopy[] };

/**
 * Step 1 of the mind map. The brief the rest of the app reads is derived from the spec.
 * The translation tags wrapper is a Step 1 setting; left out, it keeps its saved value.
 *
 * A change that would drop written copy saves nothing and returns that copy to
 * confirm. Saving again with `removeCopy`, the ids the person saw, deletes it
 * and saves; if more copy would go than they saw, it asks again.
 */
export async function saveDetails(
  campaignId: string,
  input: unknown,
  translationWrapper?: boolean,
  removeCopy: unknown = [],
): Promise<SaveDetailsResult> {
  const user = await requireUser();
  const details = campaignDetails.parse(input);
  const wrapper = z.boolean().optional().parse(translationWrapper);
  const confirmed = new Set(z.array(z.string()).max(1000).parse(removeCopy));
  const current = (await currentSpec(campaignId)) ?? blankSpec();
  const spec: CampaignSpec = {
    ...current,
    details,
    translationWrapper: wrapper ?? current.translationWrapper,
  };
  const outcome = await writeBriefVersion(user, campaignId, specToBrief(spec), spec, "details", confirmed);
  if (outcome.status === "needs_confirmation") return outcome;
  const productId = (await getCampaign(campaignId))?.workstreamId;
  return {
    status: "saved",
    gaps: detailsGaps(spec, rulesFor((await getConfig()).teamRules, productId).naming, await productTemplateKit(productId)),
  };
}

const step2 = campaignSpec.pick({ visuals: true });

/**
 * Step 2 of the mind map: the visuals of each channel. It changes neither the
 * deal nor the sends, so the details sign-off stands.
 */
export async function saveVisuals(
  campaignId: string,
  input: unknown,
): Promise<{ gaps: Gap[] }> {
  const user = await requireUser();
  const { visuals } = step2.parse(input);
  const current = await currentSpec(campaignId);
  if (!current)
    throw userError("This campaign was started on the older brief form, which has no visuals form.");
  const spec: CampaignSpec = { ...current, visuals };
  await writeBriefVersion(user, campaignId, specToBrief(spec), spec, "visuals");
  return { gaps: visualsGaps(spec) };
}

const choiceValue = z.object({ choice: z.string().max(200), other: z.string().max(500) });

/**
 * "Write it for me" on the Step 2 email visual description: a draft from the
 * saved details and the visual type the form shows now, which may not be saved
 * yet. Nothing is stored; the requester edits the draft and saves as usual.
 */
export async function draftVisualDescription(campaignId: string, requirement: unknown): Promise<DescriptionDraft> {
  const user = await requireUser();
  await requireRightOn(campaignId, user.role, "visuals");
  const spec = await currentSpec(campaignId);
  if (!spec) return { ok: false, reason: "This campaign was started on the older brief form, which has no visuals form." };
  const picked = choiceValue.safeParse(requirement);
  const { visualRules, visualExamples } = guidanceFor(await getConfig(), (await getCampaign(campaignId))?.workstreamId);
  return draftDescription({ spec, requirement: picked.success ? choiceText(picked.data) : "", visualRules, examples: visualExamples });
}

/**
 * "Add $4.89 to the fact sheet" — from a guardrail finding, in one click.
 *
 * A spec campaign takes the value into the empty Deal field it fits, so the
 * brief the guardrails read is re-derived from the spec. A campaign without a
 * spec edits the brief's fact sheet directly. Either way it is a new brief
 * version, taken at any open step: past the details it voids the details
 * sign-off and sends the campaign back to step 1. Then it re-checks the item
 * that tripped the rule, so the red finding clears without anyone writing a
 * copy version they did not author.
 */
export async function addQuotableFact(args: {
  campaignId: string;
  value: string;
  label?: string;
  /** Re-lint this item afterwards and return its findings. */
  contentItemId?: string;
}): Promise<
  | {
      ok: true;
      findings: LintFinding[] | null;
      /** True when adding the fact voided the details sign-off and sent the campaign back to step 1. */
      revertedToDetails: boolean;
    }
  | { ok: false; reason: string }
> {
  const user = await requireRole("retention");
  const campaign = await db.query.campaigns.findFirst({
    where: eq(campaigns.id, args.campaignId),
  });
  if (!campaign) throw userError("Campaign not found");
  if (TERMINAL_STATES.includes(campaign.status))
    throw userError(`The campaign is ${STATE_LABELS[campaign.status].toLowerCase()}; its details no longer change.`);
  const version = await currentBriefVersion(args.campaignId);
  if (!version) throw userError("Save the brief first.");
  const value = args.value.trim();
  if (!value) throw userError("Nothing to add.");

  let reverted = false;
  if (version.spec) {
    const field = dealFieldFor(value, version.spec.details.deal);
    if (!field) return { ok: false, reason: `${value} fits no empty field in Deal. Put it in Deal on Campaign details.` };
    if (version.spec.details.deal[field] === "") {
      const next = structuredClone(version.spec);
      next.details.deal[field] = value;
      ({ reverted } = await writeBriefVersion(user, args.campaignId, specToBrief(next), next, "anywhere"));
    }
  } else {
    const field = quotableField(value);
    const next = structuredClone(version.payload);
    const f = next.facts;
    if (field && !f[field]) f[field] = value;
    else if (!f.extra.some((e) => e.value === value))
      f.extra.push({ label: args.label?.trim() || "Quotable value", value });
    ({ reverted } = await writeBriefVersion(user, args.campaignId, next, null, "anywhere"));
  }

  const item = args.contentItemId
    ? await db.query.contentItems.findFirst({
        where: and(eq(contentItems.id, args.contentItemId), eq(contentItems.campaignId, args.campaignId)),
      })
    : null;
  const findings = item ? await relintCurrentVersion(item) : null;
  return { ok: true, findings, revertedToDetails: reverted };
}

/**
 * Signed-off copy joins the example library, so the AI's examples grow with
 * every campaign. A failure here never undoes the sign-off; it is logged.
 */
async function keepAsExamples(campaignId: string, actorId: string): Promise<void> {
  try {
    const { created, updated } = await addApprovedExamples(campaignId);
    await logEvent({ campaignId, actorId, type: "example.promoted", payload: { created, updated, onSignOff: true } });
  } catch (e) {
    console.error(`[examples] sign-off of ${campaignId} added no examples:`, e);
  }
}

export type MoveResult = { ok: true } | { ok: false; reason: string; blockers: Blocker[] };

/**
 * A move from the page: the next step, a step back, a sign-off, or pausing,
 * resuming or cancelling. A refused move comes back as a result, with the
 * items that hold it, so the page can link to each one.
 */
export async function tryMoveCampaign(campaignId: string, move: Move, note?: string): Promise<MoveResult> {
  const user = await requireUser();
  let moved: { signed: ApprovalGate | null; lapsed: number };
  try {
    moved = transition({ campaignId, move, user, note });
  } catch (e) {
    if (e instanceof TransitionError) return { ok: false, reason: e.message, blockers: e.blockers };
    throw e;
  }
  if (moved.signed === "copy") await keepAsExamples(campaignId, user.id);
  // Exceptions given at Copywriter review lapsed with a move back before it: the copy is checked again without them.
  if (moved.lapsed > 0)
    for (const item of await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) }))
      if (item.currentVersionId) await relintCurrentVersion(item);
  revalidatePath(`/campaigns/${campaignId}`, "layout");
  return { ok: true };
}

/** `tryMoveCampaign` for scripts and tests: a refused move throws its reason. */
export async function moveCampaign(campaignId: string, move: Move, note?: string): Promise<void> {
  const result = await tryMoveCampaign(campaignId, move, note);
  if (!result.ok) throw new TransitionError(result.reason, result.blockers);
}

/**
 * What changed since this person last signed off this gate — DESIGN.md §5.4.
 *
 * An approver shown the whole document re-reads none of it. The diff is against
 * the versions their own previous approval was pinned to (voided ones included:
 * a voided approval is exactly the "last time you looked" marker), so each
 * reviewer sees their own delta rather than everyone's.
 */
export async function diffSinceLastApproval(args: {
  campaignId: string;
  gate: ApprovalGate;
  userId: string;
}): Promise<{ firstReview: boolean; diffs: FieldDiff[]; summary: string }> {
  await requireUser();
  const items = await db.query.contentItems.findMany({
    where: eq(contentItems.campaignId, args.campaignId),
  });

  const previous = await db.query.approvals.findMany({
    where: and(
      eq(approvals.campaignId, args.campaignId),
      eq(approvals.gate, args.gate),
      eq(approvals.approvedBy, args.userId),
    ),
    orderBy: [desc(approvals.createdAt)],
  });

  if (previous.length === 0)
    return {
      firstReview: true,
      diffs: [],
      summary: "Your first review of this campaign — read all of it.",
    };

  const approvedIds = new Set(previous[0].targetVersionIds ?? []);
  const diffs: FieldDiff[] = [];

  for (const item of items) {
    if (!item.currentVersionId) continue;

    const current = await db.query.contentVersions.findFirst({
      where: eq(contentVersions.id, item.currentVersionId),
    });
    if (!current) continue;

    // Which version of *this* item did they approve last time?
    const seen = await db.query.contentVersions.findMany({
      where: eq(contentVersions.contentItemId, item.id),
    });
    const approvedVersion = seen.find((v) => approvedIds.has(v.id));
    if (approvedVersion?.id === current.id) continue;

    const label = itemLabel(item);
    for (const d of diffPayloads(approvedVersion?.payload ?? null, current.payload))
      diffs.push({ ...d, path: `${label} · ${d.path}` });
  }

  return { firstReview: false, diffs, summary: summariseDiff(diffs) };
}

/* ------------------------------------------------------------------ reads */

export async function listCampaigns() {
  await requireUser();
  const rows = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      slug: campaigns.slug,
      status: campaigns.status,
      pausedAt: campaigns.pausedAt,
      quarterTag: campaigns.quarterTag,
      createdAt: campaigns.createdAt,
      workstream: workstreams.name,
      owner: users.name,
    })
    .from(campaigns)
    .innerJoin(workstreams, eq(workstreams.id, campaigns.workstreamId))
    .innerJoin(users, eq(users.id, campaigns.ownerUserId))
    .orderBy(desc(campaigns.createdAt));
  return rows;
}

export async function getCampaign(id: string) {
  return db.query.campaigns.findFirst({ where: eq(campaigns.id, id) });
}

export async function listWorkstreams() {
  return db.select().from(workstreams);
}

export async function campaignEvents(campaignId: string, limit = 50) {
  await requireUser();
  const rows = await db
    .select({
      id: events.id,
      type: events.type,
      payload: events.payload,
      createdAt: events.createdAt,
      actorName: users.name,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorId))
    .where(eq(events.campaignId, campaignId))
    .orderBy(desc(events.id))
    .limit(limit);
  return rows;
}

export async function approvalsForCampaign(campaignId: string) {
  await requireUser();
  return db
    .select({
      id: approvals.id,
      gate: approvals.gate,
      note: approvals.note,
      createdAt: approvals.createdAt,
      voidedAt: approvals.voidedAt,
      voidedReason: approvals.voidedReason,
      approverName: users.name,
      approverId: users.id,
    })
    .from(approvals)
    .innerJoin(users, eq(users.id, approvals.approvedBy))
    .where(eq(approvals.campaignId, campaignId))
    .orderBy(desc(approvals.createdAt));
}
