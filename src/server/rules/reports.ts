import { and, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/server/db";
import { approvals, campaigns, comments, contentItems, contentVersions, ruleExceptions, workstreams } from "@/server/db/schema";
import { ruleLabel } from "@/lib/rules/rule-states";
import { REASON_CODES } from "@/lib/schemas/copy";
import type { ReasonCode } from "@/lib/schemas/types";

/**
 * What the rules and the reviewers have been saying, for an admin deciding
 * which rules to loosen and which guidance to rewrite. Read-only: these only
 * count what the app already keeps.
 *
 * Rules are counted by the id on their findings, so a rule the app adds later
 * shows up here without a change, and one it has dropped keeps its old rows.
 */

/** One rule on one product's campaigns over a period. */
export type RuleNoiseRow = {
  rule: string;
  label: string;
  productId: string;
  product: string;
  /** Copy items (one message of one campaign) with the rule on any version written in the period. */
  fired: number;
  campaigns: number;
  /** Warnings on the rule that someone dismissed, each on one item's field. */
  dismissed: number;
  /**
   * Copy items signed off with the rule's warning still showing and not
   * dismissed. Before dismissals were recorded this was the only sign that a
   * warning was let stand, so it is kept for reading periods from before then.
   */
  signedOffPast: number;
  overridden: number;
  skipped: number;
};

const productNames = async () =>
  new Map((await db.select({ id: workstreams.id, name: workstreams.name }).from(workstreams)).map((p) => [p.id, p.name]));

const byProduct = <T extends { product: string }>(a: T, b: T) => a.product.localeCompare(b.product);

/** Every rule that fired, or was set aside, on a product's campaigns from `since` on: by product, then the rules that fire most. */
export async function ruleNoise(since: Date): Promise<RuleNoiseRow[]> {
  const names = await productNames();
  const rows = new Map<
    string,
    { rule: string; productId: string; items: Set<string>; campaigns: Set<string>; signedOff: Set<string>; dismissed: number; overridden: number; skipped: number }
  >();
  const row = (rule: string, productId: string) => {
    const key = `${productId}|${rule}`;
    if (!rows.has(key))
      rows.set(key, { rule, productId, items: new Set(), campaigns: new Set(), signedOff: new Set(), dismissed: 0, overridden: 0, skipped: 0 });
    return rows.get(key)!;
  };

  const written = await db
    .select({ lint: contentVersions.lint, itemId: contentItems.id, campaignId: campaigns.id, productId: campaigns.workstreamId })
    .from(contentVersions)
    .innerJoin(contentItems, eq(contentItems.id, contentVersions.contentItemId))
    .innerJoin(campaigns, eq(campaigns.id, contentItems.campaignId))
    .where(gte(contentVersions.createdAt, since));
  for (const v of written)
    for (const f of v.lint ?? []) {
      const r = row(f.rule, v.productId);
      r.items.add(v.itemId);
      r.campaigns.add(v.campaignId);
    }

  // The versions each copy sign-off in the period was given for, and the warnings on them it went past.
  const signOffs = await db
    .select({ versionIds: approvals.targetVersionIds, productId: campaigns.workstreamId })
    .from(approvals)
    .innerJoin(campaigns, eq(campaigns.id, approvals.campaignId))
    .where(and(eq(approvals.gate, "copy"), gte(approvals.createdAt, since)));
  const signed = new Map(signOffs.flatMap((s) => s.versionIds.map((id) => [id, s.productId] as const)));
  const signedVersions = signed.size
    ? await db
        .select({ id: contentVersions.id, itemId: contentVersions.contentItemId, lint: contentVersions.lint })
        .from(contentVersions)
        .where(inArray(contentVersions.id, [...signed.keys()]))
    : [];
  for (const v of signedVersions)
    for (const f of v.lint ?? [])
      // An overridden or dismissed finding reads as a warning too, but it is counted as the override or dismissal it is.
      if (f.level === "warn" && !f.override && !f.dismissed) row(f.rule, signed.get(v.id)!).signedOff.add(v.itemId);

  const exceptions = await db
    .select({ kind: ruleExceptions.kind, rule: ruleExceptions.rule, productId: campaigns.workstreamId })
    .from(ruleExceptions)
    .innerJoin(campaigns, eq(campaigns.id, ruleExceptions.campaignId))
    .where(gte(ruleExceptions.createdAt, since));
  const counted = { override: "overridden", dismiss: "dismissed", skip: "skipped" } as const;
  for (const e of exceptions) row(e.rule, e.productId)[counted[e.kind]]++;

  return [...rows.values()]
    .map((r) => ({
      rule: r.rule,
      label: ruleLabel(r.rule),
      productId: r.productId,
      product: names.get(r.productId) ?? "A product no longer listed",
      fired: r.items.size,
      campaigns: r.campaigns.size,
      dismissed: r.dismissed,
      signedOffPast: r.signedOff.size,
      overridden: r.overridden,
      skipped: r.skipped,
    }))
    .sort((a, b) => byProduct(a, b) || b.fired - a.fired || a.label.localeCompare(b.label));
}

/** One product's review comments in one calendar month (UTC), by reason code. */
export type ReasonRow = {
  productId: string;
  product: string;
  /** "2026-11" */
  month: string;
  counts: Record<ReasonCode, number>;
  total: number;
};

const noReasons = (): Record<ReasonCode, number> => Object.fromEntries(REASON_CODES.map((c) => [c, 0])) as Record<ReasonCode, number>;

/** Every comment from `since` on, counted per product per month, newest month first. */
export async function reviewReasons(since: Date): Promise<ReasonRow[]> {
  const names = await productNames();
  const written = await db
    .select({ reasonCode: comments.reasonCode, createdAt: comments.createdAt, productId: campaigns.workstreamId })
    .from(comments)
    .innerJoin(campaigns, eq(campaigns.id, comments.campaignId))
    .where(gte(comments.createdAt, since));
  const rows = new Map<string, ReasonRow>();
  for (const c of written) {
    const month = c.createdAt.toISOString().slice(0, 7);
    const key = `${c.productId}|${month}`;
    if (!rows.has(key))
      rows.set(key, { productId: c.productId, product: names.get(c.productId) ?? "A product no longer listed", month, counts: noReasons(), total: 0 });
    const r = rows.get(key)!;
    // A code the app has since dropped is still a comment; it counts as other.
    r.counts[REASON_CODES.includes(c.reasonCode) ? c.reasonCode : "other"]++;
    r.total++;
  }
  return [...rows.values()].sort((a, b) => byProduct(a, b) || b.month.localeCompare(a.month));
}
