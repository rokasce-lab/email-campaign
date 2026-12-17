import { and, eq, notInArray } from "drizzle-orm";
import { db } from "@/server/db";
import { briefs, briefVersions, campaigns, contentItems, contentVersions, exampleLibrary, workstreams } from "@/server/db/schema";
import { cellFindings, lintSettings } from "@/server/copy/write-version";
import { activeExceptions, applyExceptions } from "@/server/guardrails/exceptions";
import { TERMINAL_STATES } from "@/server/workflow/states";
import { parseBriefVersion } from "@/lib/spec/gaps";
import { ruleLabel } from "@/lib/rules/rule-states";
import type { TeamRules } from "@/lib/rules/team-rules";
import type { LintFinding } from "@/lib/schemas/copy";

/**
 * What a change to the team rules would do to the copy already written: every
 * open campaign's current copy and every gold example is checked against the
 * rules in use and against the rules as they would be after the change, and
 * the findings that differ are counted per campaign and rule. Nothing is
 * written, not even the stored findings, so an admin can look as often as
 * they like; and nothing here stops the save.
 *
 * Both sides are worked out now, rather than the stored findings being taken
 * as the "before", so a fact sheet edited since the copy was last checked does
 * not show up as the rules' doing. A campaign's overrides and skips apply to
 * both sides, as they would to its next check.
 */

/** One rule on one campaign: findings that would appear, disappear, or stay at another level. */
export type RuleImpact = {
  rule: string;
  label: string;
  newly: number;
  stopped: number;
  nowBlocking: number;
  nowAdvising: number;
};

export type ImpactTarget = {
  kind: "campaign" | "example";
  /** The campaign's id, or for a gold example the name of the campaign its cells came from. */
  id: string;
  name: string;
  product: string | null;
  rules: RuleImpact[];
};

export type RulesImpact = {
  /** How many open campaigns and gold example campaigns were checked. */
  checked: { campaigns: number; examples: number };
  /** Only those where something would change, in the order checked. */
  targets: ImpactTarget[];
};

type Cell = { key: string; before: LintFinding[]; after: LintFinding[] };

const findingKey = (cell: string, f: LintFinding) => `${cell}|${f.rule}|${f.fieldPath ?? ""}|${f.span ?? ""}`;

/** The findings that differ between the two sides of every cell, by rule, in the order the rules first differ. */
export function compareFindings(cells: Cell[]): RuleImpact[] {
  const byRule = new Map<string, RuleImpact>();
  const of = (rule: string) => {
    if (!byRule.has(rule)) byRule.set(rule, { rule, label: ruleLabel(rule), newly: 0, stopped: 0, nowBlocking: 0, nowAdvising: 0 });
    return byRule.get(rule)!;
  };
  for (const cell of cells) {
    const before = new Map(cell.before.map((f) => [findingKey(cell.key, f), f]));
    const after = new Map(cell.after.map((f) => [findingKey(cell.key, f), f]));
    for (const [key, f] of after) {
      const was = before.get(key);
      if (!was) of(f.rule).newly++;
      else if (was.level !== f.level) of(f.rule)[f.level === "fail" ? "nowBlocking" : "nowAdvising"]++;
    }
    for (const [key, f] of before) if (!after.has(key)) of(f.rule).stopped++;
  }
  return [...byRule.values()];
}

export async function rulesImpact(proposed: TeamRules): Promise<RulesImpact> {
  const now = await lintSettings();
  const next = { ...now, config: { ...now.config, teamRules: proposed } };
  const productName = new Map((await db.select({ id: workstreams.id, name: workstreams.name }).from(workstreams)).map((p) => [p.id, p.name]));
  const targets: ImpactTarget[] = [];

  const open = await db
    .select({ id: campaigns.id, name: campaigns.name, productId: campaigns.workstreamId, payload: briefVersions.payload, spec: briefVersions.spec })
    .from(campaigns)
    .innerJoin(briefs, eq(briefs.campaignId, campaigns.id))
    .innerJoin(briefVersions, eq(briefVersions.id, briefs.currentVersionId))
    .where(notInArray(campaigns.status, TERMINAL_STATES))
    .orderBy(campaigns.createdAt);
  for (const campaign of open) {
    const brief = parseBriefVersion(campaign).payload;
    const exceptions = await activeExceptions(campaign.id);
    const rows = await db
      .select({ item: contentItems, payload: contentVersions.payload })
      .from(contentItems)
      .innerJoin(contentVersions, eq(contentVersions.id, contentItems.currentVersionId))
      .where(eq(contentItems.campaignId, campaign.id));
    const cells = rows.map(({ item, payload }) => {
      const check = (settings: typeof now) =>
        applyExceptions(cellFindings({ item, payload, brief, productId: campaign.productId }, settings), exceptions, {
          contentItemId: item.id,
          payload,
        });
      return { key: item.id, before: check(now), after: check(next) };
    });
    const rules = compareFindings(cells);
    if (rules.length)
      targets.push({ kind: "campaign", id: campaign.id, name: campaign.name, product: productName.get(campaign.productId) ?? null, rules });
  }

  // The example library keeps one row per cell; a gold campaign is the rows of one brief for one product.
  const gold = await db
    .select()
    .from(exampleLibrary)
    .where(and(eq(exampleLibrary.active, true), eq(exampleLibrary.quality, "gold")))
    .orderBy(exampleLibrary.createdAt);
  const examples = new Map<string, typeof gold>();
  for (const row of gold) {
    const key = `${row.workstreamId ?? ""}|${row.briefPayload.campaignName}`;
    examples.set(key, [...(examples.get(key) ?? []), row]);
  }
  for (const [key, rows] of examples) {
    const cells = rows.map((row) => {
      const check = (settings: typeof now) =>
        cellFindings({ item: row, payload: row.approvedCopyPayload, brief: row.briefPayload, productId: row.workstreamId }, settings);
      return { key: row.id, before: check(now), after: check(next) };
    });
    const rules = compareFindings(cells);
    const productId = rows[0].workstreamId;
    if (rules.length)
      targets.push({
        kind: "example",
        id: key,
        name: rows[0].briefPayload.campaignName,
        product: productId ? (productName.get(productId) ?? null) : null,
        rules,
      });
  }

  return { checked: { campaigns: open.length, examples: examples.size }, targets };
}

