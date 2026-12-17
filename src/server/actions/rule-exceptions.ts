"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { campaigns, contentItems, contentVersions, ruleExceptions, users } from "@/server/db/schema";
import { requireUser, type SessionUser } from "@/server/auth";
import { userError } from "@/server/user-error";
import { insertEvent } from "@/server/workflow/event-row";
import { pausedFor } from "@/server/workflow/rights";
import { positionOf, STATE_LABELS, TERMINAL_STATES, type CampaignState } from "@/server/workflow/states";
import { canAdvance } from "@/server/workflow/transitions";
import { relintCurrentVersion } from "@/server/copy/write-version";
import { itemLabel } from "@/server/copy/expected-cells";
import { fieldHash } from "@/server/guardrails/exceptions";
import { isGuardrailRule, isTeamRuleId, ruleLabel } from "@/lib/rules/rule-states";
import { findingKey, type LintFinding } from "@/lib/schemas/copy";
import { currentBrief } from "@/server/actions/copy";

/**
 * Setting a guardrail aside on one campaign: an override lets one blocking
 * finding through, a dismissal records that a warning was read and let stand,
 * a skip says a rule does not apply to this campaign. Each is given by a named
 * person who may move the campaign on, with a one-line reason (optional for a
 * dismissal), and is written with its event in one transaction. The copy's
 * findings are re-checked straight after, so the gate and the screens see it.
 */

const reason = z
  .string()
  .trim()
  .min(1, "Say why in one line.")
  .max(300, "Keep the reason to one line of at most 300 characters.")
  .refine((r) => !/[\r\n]/.test(r), "Keep the reason to one line.");

const parseReason = (value: unknown): string => {
  const parsed = reason.safeParse(value);
  if (!parsed.success) throw userError(parsed.error.issues[0]?.message ?? "Say why in one line.");
  return parsed.data;
};

/** A dismissal's reason: none is fine, and is kept as an empty one. */
const parseOptionalReason = (value: unknown): string =>
  value === undefined || value === null || (typeof value === "string" && !value.trim()) ? "" : parseReason(value);

/** The person may move this campaign on from where it stands; refused in their words otherwise. Returns the step it stands at. */
async function requireAdvance(campaignId: string, user: SessionUser): Promise<CampaignState> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!campaign) throw userError("Campaign not found");
  const at = positionOf(campaign);
  if (canAdvance(at, user.role)) return at.status;
  if (at.paused) throw userError(pausedFor("set a guardrail aside", user.role));
  if (TERMINAL_STATES.includes(at.status))
    throw userError(`The campaign is ${STATE_LABELS[at.status].toLowerCase()}; nothing on it changes any more.`);
  throw userError(`At ${STATE_LABELS[at.status]}, only someone who can move the campaign on can set a guardrail aside.`);
}

/**
 * A new override, dismissal or skip may be given up to Copywriter review. At
 * Output the copy is signed off, and its findings stay as the copywriter
 * signed past them; reopening the copy is how they change.
 */
function refuseAfterSignOff(step: CampaignState): void {
  if (step === "OUTPUT")
    throw userError("The copy is signed off, so nothing more can be set aside at Output. To set a guardrail aside, click “Reopen the copy” first.");
}

/** Every item's findings after a re-check, keyed by item id. */
export type Relinted = Record<string, LintFinding[]>;

async function relint(campaignId: string, onlyItemId?: string | null): Promise<Relinted> {
  const items = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) });
  const out: Relinted = {};
  for (const item of items)
    if (item.currentVersionId && (!onlyItemId || item.id === onlyItemId)) out[item.id] = await relintCurrentVersion(item);
  return out;
}

const STALE = "This copy changed since you opened it. Reload to see its current findings.";

/** The findings of this rule on this field, and only the one named when `key` is given (`findingKey`). */
const findingsOn = (lint: LintFinding[] | null, rule: string, path: string | null, key: string | null | undefined): LintFinding[] =>
  (lint ?? []).filter((f) => f.rule === rule && (f.fieldPath ?? null) === path && (key == null || findingKey(f) === key));

/**
 * Lets one blocking finding through: the rule on this item's field, for the
 * finding named by `findingKey` (the first such finding when none is named)
 * and the field's text as it is now. Editing that field brings the finding
 * back, and any other finding of the rule there still blocks.
 */
export async function overrideFinding(args: {
  contentItemId: string;
  versionId: string;
  rule: string;
  fieldPath: string | null;
  findingKey?: string | null;
  reason: string;
}): Promise<{ findings: LintFinding[] }> {
  const user = await requireUser();
  const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, args.contentItemId) });
  if (!item) throw userError("Content item not found");
  const step = await requireAdvance(item.campaignId, user);
  refuseAfterSignOff(step);
  const why = parseReason(args.reason);
  if (!item.currentVersionId || item.currentVersionId !== args.versionId) throw userError(STALE);
  const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
  if (!version) throw userError(STALE);
  const path = args.fieldPath || null;
  const blocking = findingsOn(version.lint, args.rule, path, args.findingKey).find((f) => f.level === "fail");
  if (!blocking) throw userError("That finding no longer blocks this copy. Reload to see its current findings.");

  db.transaction((tx) => {
    const row = tx
      .insert(ruleExceptions)
      .values({
        campaignId: item.campaignId,
        kind: "override",
        rule: args.rule,
        contentItemId: item.id,
        fieldPath: path,
        fieldHash: fieldHash(version.payload, path),
        findingKey: findingKey(blocking),
        step,
        reason: why,
        createdBy: user.id,
      })
      .returning({ id: ruleExceptions.id })
      .get();
    insertEvent(tx, {
      campaignId: item.campaignId,
      actorId: user.id,
      type: "rule.overridden",
      payload: { exceptionId: row.id, rule: args.rule, contentItemId: item.id, fieldPath: path, versionId: version.id, reason: why },
    });
  });
  const findings = (await relint(item.campaignId, item.id))[item.id] ?? [];
  revalidatePath(`/campaigns/${item.campaignId}`, "layout");
  return { findings };
}

/**
 * Records that one warning was read and let stand: the rule on this item's
 * field, for the warning named by `findingKey` (the first one not yet
 * dismissed when none is named) and the field's text as it is now. The
 * warning stays on screen, marked with who dismissed it; editing that field
 * brings it back unmarked.
 */
export async function dismissFinding(args: {
  contentItemId: string;
  versionId: string;
  rule: string;
  fieldPath: string | null;
  findingKey?: string | null;
  reason?: string | null;
}): Promise<{ findings: LintFinding[] }> {
  const user = await requireUser();
  const item = await db.query.contentItems.findFirst({ where: eq(contentItems.id, args.contentItemId) });
  if (!item) throw userError("Content item not found");
  const step = await requireAdvance(item.campaignId, user);
  refuseAfterSignOff(step);
  const why = parseOptionalReason(args.reason);
  if (!item.currentVersionId || item.currentVersionId !== args.versionId) throw userError(STALE);
  const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
  if (!version) throw userError(STALE);
  const path = args.fieldPath || null;
  const warnings = findingsOn(version.lint, args.rule, path, args.findingKey).filter((f) => f.level === "warn" && !f.override);
  if (!warnings.length) throw userError("That warning is no longer on this copy. Reload to see its current findings.");
  const finding = warnings.find((f) => !f.dismissed);
  if (!finding) throw userError("That warning is already dismissed. Reload to see its current findings.");

  db.transaction((tx) => {
    const row = tx
      .insert(ruleExceptions)
      .values({
        campaignId: item.campaignId,
        kind: "dismiss",
        rule: args.rule,
        contentItemId: item.id,
        fieldPath: path,
        fieldHash: fieldHash(version.payload, path),
        findingKey: findingKey(finding),
        step,
        reason: why,
        createdBy: user.id,
      })
      .returning({ id: ruleExceptions.id })
      .get();
    insertEvent(tx, {
      campaignId: item.campaignId,
      actorId: user.id,
      type: "rule.dismissed",
      payload: { exceptionId: row.id, rule: args.rule, contentItemId: item.id, fieldPath: path, versionId: version.id, reason: why },
    });
  });
  const findings = (await relint(item.campaignId, item.id))[item.id] ?? [];
  revalidatePath(`/campaigns/${item.campaignId}`, "layout");
  return { findings };
}

/** Says a rule does not apply to this campaign: its findings are silenced on every item of it, and only it. */
export async function skipRule(args: { campaignId: string; rule: string; reason: string }): Promise<{ findings: Relinted }> {
  const user = await requireUser();
  if (!isGuardrailRule(args.rule) && !isTeamRuleId(args.rule)) throw userError("The app has no such rule. Reload the page and try again.");
  const step = await requireAdvance(args.campaignId, user);
  refuseAfterSignOff(step);
  const why = parseReason(args.reason);

  db.transaction((tx) => {
    const already = tx
      .select({ id: ruleExceptions.id })
      .from(ruleExceptions)
      .where(
        and(
          eq(ruleExceptions.campaignId, args.campaignId),
          eq(ruleExceptions.kind, "skip"),
          eq(ruleExceptions.rule, args.rule),
          isNull(ruleExceptions.withdrawnAt),
        ),
      )
      .get();
    if (already) throw userError(`“${ruleLabel(args.rule)}” is already set as not applying to this campaign.`);
    const row = tx
      .insert(ruleExceptions)
      .values({ campaignId: args.campaignId, kind: "skip", rule: args.rule, step, reason: why, createdBy: user.id })
      .returning({ id: ruleExceptions.id })
      .get();
    insertEvent(tx, {
      campaignId: args.campaignId,
      actorId: user.id,
      type: "rule.skipped",
      payload: { exceptionId: row.id, rule: args.rule, reason: why },
    });
  });
  const findings = await relint(args.campaignId);
  revalidatePath(`/campaigns/${args.campaignId}`, "layout");
  return { findings };
}

/** Takes an override, a dismissal or a skip back; the findings it set aside return on the re-check. */
export async function withdrawRuleException(id: string): Promise<{ findings: Relinted }> {
  const user = await requireUser();
  const row = await db.query.ruleExceptions.findFirst({ where: eq(ruleExceptions.id, id) });
  if (!row) throw userError("That exception is not on this campaign any more. Reload the page.");
  await requireAdvance(row.campaignId, user);
  if (row.withdrawnAt) throw userError("That was already withdrawn. Reload the page.");

  db.transaction((tx) => {
    tx.update(ruleExceptions)
      .set({ withdrawnAt: new Date(), withdrawnBy: user.id })
      .where(and(eq(ruleExceptions.id, id), isNull(ruleExceptions.withdrawnAt)))
      .run();
    insertEvent(tx, {
      campaignId: row.campaignId,
      actorId: user.id,
      type: "rule.exception_withdrawn",
      payload: { exceptionId: id, kind: row.kind, rule: row.rule, contentItemId: row.contentItemId, fieldPath: row.fieldPath },
    });
  });
  const findings = await relint(row.campaignId, row.kind === "skip" ? null : row.contentItemId);
  revalidatePath(`/campaigns/${row.campaignId}`, "layout");
  return { findings };
}

export type RuleExceptionView = {
  id: string;
  kind: "override" | "dismiss" | "skip";
  rule: string;
  ruleLabel: string;
  /** Overrides and dismissals: the item and field, as people know them. */
  itemLabel: string | null;
  contentItemId: string | null;
  fieldPath: string | null;
  /** Empty for a dismissal given without one. */
  reason: string;
  byName: string;
  createdAt: Date;
  /** An override or dismissal whose field has changed since, or whose finding is gone from it: it applies to nothing now. */
  lapsed: boolean;
};

/** A campaign's overrides, dismissals and skips still in force, newest first, for the screens that show findings and sign-offs. */
export async function ruleExceptionsFor(campaignId: string): Promise<RuleExceptionView[]> {
  await requireUser();
  const [rows, items, brief] = await Promise.all([
    db
      .select({ row: ruleExceptions, byName: users.name })
      .from(ruleExceptions)
      .innerJoin(users, eq(users.id, ruleExceptions.createdBy))
      .where(and(eq(ruleExceptions.campaignId, campaignId), isNull(ruleExceptions.withdrawnAt)))
      .orderBy(desc(ruleExceptions.createdAt)),
    db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) }),
    currentBrief(campaignId),
  ]);
  const views: RuleExceptionView[] = [];
  for (const { row, byName } of rows) {
    const item = items.find((i) => i.id === row.contentItemId);
    const version = item?.currentVersionId
      ? await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) })
      : undefined;
    views.push({
      id: row.id,
      kind: row.kind,
      rule: row.rule,
      ruleLabel: ruleLabel(row.rule),
      itemLabel: item ? itemLabel(item, brief ?? undefined) : null,
      contentItemId: row.contentItemId,
      fieldPath: row.fieldPath,
      reason: row.reason,
      byName,
      createdAt: row.createdAt,
      lapsed:
        row.kind !== "skip" &&
        (!version ||
          fieldHash(version.payload, row.fieldPath) !== row.fieldHash ||
          (row.findingKey !== null && findingsOn(version.lint, row.rule, row.fieldPath, row.findingKey).length === 0)),
    });
  }
  return views;
}
