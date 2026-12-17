import { walkFields, type CopyPayload } from "@/lib/schemas/copy";
import type { GenerateRequest } from "./provider";

/**
 * Lock-and-verify — the guarantee that makes the AI path safe to switch on.
 *
 * The request tells the model which fields a human wrote and must be returned
 * unchanged. That is a request, not an enforcement, so every locked field is
 * string-compared against the stored value here and the whole generation is
 * rejected if any differs.
 *
 * Without this, a regeneration can quietly discard a copywriter's edit, and one
 * occurrence is enough for the team to stop trusting the tool.
 */
export type VerifyResult =
  | { ok: true }
  | { ok: false; violations: Array<{ path: string; expected: string; got: string }> };

export function verifyLockedFields(
  resolved: Map<string, CopyPayload>,
  locked: GenerateRequest["lockedFields"],
): VerifyResult {
  if (locked.length === 0) return { ok: true };

  // Keyed off the RESOLVED payloads, not the raw response: locks live on
  // storage paths, and the wire format has no provenance leaves to compare
  // against. Derivation therefore has to have happened first.
  const byPath = new Map<string, string>();
  for (const [cell, payload] of resolved)
    for (const { path, field } of walkFields(payload))
      byPath.set(`${cell}.${path}`, field.text);

  const violations: Array<{ path: string; expected: string; got: string }> = [];
  for (const lock of locked) {
    const got = byPath.get(lock.path);
    // A missing path is a violation too — dropping a locked field is the same
    // failure as rewriting it.
    if (got === undefined)
      violations.push({ path: lock.path, expected: lock.text, got: "(missing)" });
    else if (got !== lock.text)
      violations.push({ path: lock.path, expected: lock.text, got });
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

export function describeViolations(result: VerifyResult): string {
  if (result.ok) return "";
  return [
    "The generation was rejected because it changed fields a human had locked:",
    ...result.violations.map(
      (v) => `  ${v.path}\n    expected: ${v.expected}\n    returned: ${v.got}`,
    ),
  ].join("\n");
}
