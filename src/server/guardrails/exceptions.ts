import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/server/db";
import { ruleExceptions, users } from "@/server/db/schema";
import { findingKey, type CopyPayload, type LintFinding } from "@/lib/schemas/copy";

/**
 * Overrides and skips: how a campaign gets past a guardrail without the rule
 * changing for everyone else. No rule is a hard stop, so every blocking
 * finding can be set aside, but only by a named person with a recorded reason.
 * Dismissals are the same record for a warning: nothing is held by one, so
 * the reason is optional, but who read it and let it stand is kept.
 *
 * They are applied where the findings are worked out (`lintFor`), so the
 * stored findings, the workflow gate and every screen that shows them agree.
 */

export type ActiveException = {
  id: string;
  kind: "override" | "dismiss" | "skip";
  rule: string;
  contentItemId: string | null;
  fieldPath: string | null;
  fieldHash: string | null;
  /** The finding it was given for (`findingKey`); null on one from before that was kept, which covers every finding of its rule on the field. */
  findingKey: string | null;
  reason: string;
  byName: string;
  createdAt: Date;
};

const isCopyField = (v: unknown): v is { text: string } =>
  Boolean(v) && typeof v === "object" && typeof (v as { text?: unknown }).text === "string" && "locked" in (v as object);

/**
 * The text a finding on `path` was raised against: the field's words, or for
 * a path over several fields ("body") all of their words. Who edited a field
 * and whether it is locked are left out, so approving a line does not undo an
 * override on it, and changing its words does.
 */
export function fieldText(payload: CopyPayload, path: string | null | undefined): string {
  let at: unknown = payload;
  for (const key of path ? path.split(".") : [])
    at = at && typeof at === "object" ? (at as Record<string, unknown>)[key] : undefined;
  return JSON.stringify(at ?? null, (_key, value: unknown) => (isCopyField(value) ? value.text : value));
}

export const fieldHash = (payload: CopyPayload, path: string | null | undefined): string =>
  createHash("sha256").update(fieldText(payload, path)).digest("hex");

/**
 * The findings on one item's copy with its campaign's exceptions applied. A
 * skipped rule's findings are dropped. A blocking finding with an override for
 * this item, rule, field and finding becomes a warning naming who overrode it
 * and why, as long as the field's text is still the text it was given for;
 * once that text changes the override applies to nothing and the finding
 * blocks again. Another finding of the rule on the field, such as a second
 * price the fact sheet no longer has, is not covered by it. A warning with a
 * dismissal is marked with it on the same terms: it is shown as seen until the
 * field's text changes.
 */
export function applyExceptions(
  findings: LintFinding[],
  exceptions: ActiveException[],
  cell: { contentItemId: string; payload: CopyPayload },
): LintFinding[] {
  if (exceptions.length === 0) return findings;
  const skipped = new Set(exceptions.filter((e) => e.kind === "skip").map((e) => e.rule));
  const hashes = new Map<string, string>();
  const hashAt = (path: string | null) => {
    const key = path ?? "";
    if (!hashes.has(key)) hashes.set(key, fieldHash(cell.payload, path));
    return hashes.get(key)!;
  };
  return findings.flatMap((f): LintFinding[] => {
    if (skipped.has(f.rule)) return [];
    const path = f.fieldPath ?? null;
    const given = (kind: ActiveException["kind"]) =>
      exceptions.find(
        (e) =>
          e.kind === kind &&
          e.rule === f.rule &&
          e.contentItemId === cell.contentItemId &&
          e.fieldPath === path &&
          e.fieldHash === hashAt(path) &&
          (e.findingKey === null || e.findingKey === findingKey(f)),
      );
    const marker = (e: ActiveException) => ({ id: e.id, by: e.byName, reason: e.reason, at: e.createdAt.toISOString() });
    if (f.level !== "fail") {
      const dismissal = given("dismiss");
      return [dismissal ? { ...f, dismissed: marker(dismissal) } : f];
    }
    const override = given("override");
    if (!override) return [f];
    return [{ ...f, level: "warn", override: marker(override) }];
  });
}

/** A campaign's overrides, dismissals and skips that have not been withdrawn, oldest first, with who gave each. */
export async function activeExceptions(campaignId: string): Promise<ActiveException[]> {
  const rows = await db
    .select({
      id: ruleExceptions.id,
      kind: ruleExceptions.kind,
      rule: ruleExceptions.rule,
      contentItemId: ruleExceptions.contentItemId,
      fieldPath: ruleExceptions.fieldPath,
      fieldHash: ruleExceptions.fieldHash,
      findingKey: ruleExceptions.findingKey,
      reason: ruleExceptions.reason,
      byName: users.name,
      createdAt: ruleExceptions.createdAt,
    })
    .from(ruleExceptions)
    .innerJoin(users, eq(users.id, ruleExceptions.createdBy))
    .where(and(eq(ruleExceptions.campaignId, campaignId), isNull(ruleExceptions.withdrawnAt)))
    .orderBy(asc(ruleExceptions.createdAt));
  return rows;
}
