import { Note } from "@/components/note";
import type { LintFinding } from "@/lib/schemas/copy";
import { fieldLabel } from "@/lib/field-labels";
import { canAddFact } from "@/lib/spec/quotable";
import type { CampaignSpec } from "@/lib/spec/schema";

/**
 * Guardrail output. Failures block the stage; warnings need a human decision.
 * The offending span is shown because "a number is wrong somewhere" is not
 * actionable and "$0.98" is.
 */
const GROUNDING_RULES = new Set(["numeric_grounding", "coupon_grounding"]);

export function LintList({
  findings,
  addFact,
}: {
  findings: LintFinding[];
  /**
   * When set, a grounding failure offers to add its offending value to the
   * brief's fact sheet in one click — the fix for the commonest failure, for
   * the person who can make it (retention). Offered only for a value the
   * campaign's Deal (null without a spec) can take.
   */
  addFact?: { deal: CampaignSpec["details"]["deal"] | null; onAdd: (value: string) => void };
}) {
  if (findings.length === 0)
    return (
      <p className="bodyXs text-success">
        All guardrails pass.
      </p>
    );

  const fails = findings.filter((f) => f.level === "fail");
  const warns = findings.filter((f) => f.level === "warn");

  return (
    <ul className="space-y-1.5 bodyXs">
      {[...fails, ...warns].map((f, i) => (
        <li key={`${f.rule}-${i}`}>
          <Note tone={f.level === "fail" ? "critical" : "warning"}>
            <span className="font-medium">
              {f.level === "fail" ? "Blocks" : "Check"}
            </span>{" "}
            {f.detail}
            {f.span && (
              <code className="ml-1 rounded-xs bg-secondary/70 px-1 py-0.5">{f.span}</code>
            )}
            {f.fieldPath && (
              <span className="ml-1 opacity-60">({fieldLabel(f.fieldPath)})</span>
            )}
            {addFact && f.span && GROUNDING_RULES.has(f.rule) && canAddFact(f.span, addFact.deal) && (
              <button
                type="button"
                className="ml-2 rounded-xs border border-current px-1.5 py-0.5 bodyXs hover:bg-secondary/60"
                onClick={() => addFact.onAdd(f.span!)}
                title="Add this value to the brief's fact sheet and re-check"
              >
                Add “{f.span}” to the fact sheet
              </button>
            )}
          </Note>
        </li>
      ))}
    </ul>
  );
}
