import { diffWords } from "diff";
import { walkFields, type CopyPayload } from "@/lib/schemas/copy";

/**
 * Field-level diffs between two copy versions.
 *
 * The unit is the field, not the document, for the reason DESIGN.md §5.4 gives:
 * an approver shown a whole document re-reads nothing and signs everything. A
 * diff that says "the offer line changed, here is the word that moved" is the
 * anti-rubber-stamping mechanism.
 */
export type WordChange = { value: string; added?: boolean; removed?: boolean };

export type FieldDiff = {
  path: string;
  before: string;
  after: string;
  kind: "changed" | "added" | "removed";
  words: WordChange[];
};

export function diffPayloads(
  before: CopyPayload | null,
  after: CopyPayload | null,
): FieldDiff[] {
  const beforeFields = new Map(
    before ? walkFields(before).map((f) => [f.path, f.field.text]) : [],
  );
  const afterFields = new Map(
    after ? walkFields(after).map((f) => [f.path, f.field.text]) : [],
  );

  const paths = [...new Set([...beforeFields.keys(), ...afterFields.keys()])];
  const out: FieldDiff[] = [];

  for (const path of paths) {
    const b = beforeFields.get(path);
    const a = afterFields.get(path);
    if (b === a) continue;

    // A field that only ever held an empty string is noise, not a change.
    if (!b && !a) continue;

    out.push({
      path,
      before: b ?? "",
      after: a ?? "",
      kind: b === undefined ? "added" : a === undefined ? "removed" : "changed",
      words: diffWords(b ?? "", a ?? "").map((part) => ({
        value: part.value,
        ...(part.added ? { added: true } : {}),
        ...(part.removed ? { removed: true } : {}),
      })),
    });
  }

  return out.sort((x, y) => x.path.localeCompare(y.path));
}

/** One-line summary for a gate screen: what changed, without the detail. */
export function summariseDiff(diffs: FieldDiff[]): string {
  if (diffs.length === 0) return "No copy changes since then.";
  const shown = diffs.slice(0, 4).map((d) => d.path);
  const rest = diffs.length - shown.length;
  return `${diffs.length} field(s) changed: ${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}
