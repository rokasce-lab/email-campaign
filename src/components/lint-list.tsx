import { Note } from "@/components/note";
import type { LintFinding } from "@/lib/schemas/copy";
import { fieldLabel } from "@/lib/field-labels";
import { canAddFact } from "@/lib/spec/quotable";
import { isGuardrailRule, isTeamRuleId } from "@/lib/rules/rule-states";
import type { CampaignSpec } from "@/lib/spec/schema";

/**
 * Guardrail output. Failures block the stage; warnings need a human decision.
 * The offending span is shown because "a number is wrong somewhere" is not
 * actionable and "$0.98" is. An overridden failure is shown among the
 * warnings, with who overrode it and why; a dismissed warning stays listed,
 * marked with who dismissed it. A team check's finding shows the good example
 * its page gives, so the fix is in sight.
 */
const GROUNDING_RULES = new Set(["numeric_grounding", "coupon_grounding"]);

export function LintList({
  findings,
  addFact,
  setAside,
}: {
  findings: LintFinding[];
  /**
   * When set, a grounding failure offers to add its offending value to the
   * brief's fact sheet in one click — the fix for the commonest failure, for
   * the person who can make it (retention). Offered only for a value the
   * campaign's Deal (null without a spec) can take.
   */
  addFact?: { deal: CampaignSpec["details"]["deal"] | null; onAdd: (value: string) => void };
  /**
   * When set, the viewer may move the campaign on, and so may set a finding
   * aside: override a blocking one with a reason, dismiss a warning with an
   * optional one, or say its rule does not apply to this campaign.
   */
  setAside?: {
    onOverride: (finding: LintFinding) => void;
    onDismiss: (finding: LintFinding) => void;
    onSkip: (finding: LintFinding) => void;
  };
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
              {f.level === "fail" ? "Blocks" : f.override ? "Overridden" : f.dismissed ? "Dismissed" : "Check"}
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
            {f.example && (
              <span className="mt-1 block opacity-80">
                Good example: {f.example}
              </span>
            )}
            {f.override && (
              <span className="mt-1 block opacity-80">
                Overridden by {f.override.by}: {f.override.reason}
              </span>
            )}
            {f.dismissed && (
              <span className="mt-1 block opacity-80">
                Dismissed by {f.dismissed.by}
                {f.dismissed.reason ? `: ${f.dismissed.reason}` : ""}
              </span>
            )}
            {setAside && f.level === "fail" && (
              <button
                type="button"
                className="ml-2 rounded-xs border border-current px-1.5 py-0.5 bodyXs hover:bg-secondary/60"
                onClick={() => setAside.onOverride(f)}
                title="Let this finding through for this text, with your reason. Editing the field brings it back."
              >
                Override
              </button>
            )}
            {setAside && f.level === "warn" && !f.override && !f.dismissed && (
              <button
                type="button"
                className="ml-2 rounded-xs border border-current px-1.5 py-0.5 bodyXs hover:bg-secondary/60"
                onClick={() => setAside.onDismiss(f)}
                title="You read this warning and it can stand for this text. Your name is recorded; editing the field brings it back."
              >
                Dismiss
              </button>
            )}
            {setAside && (isGuardrailRule(f.rule) || isTeamRuleId(f.rule)) && (
              <button
                type="button"
                className="ml-2 rounded-xs border border-current px-1.5 py-0.5 bodyXs hover:bg-secondary/60"
                onClick={() => setAside.onSkip(f)}
                title="This rule does not apply to this campaign: silence it on every item of it, with your reason."
              >
                Doesn’t apply here
              </button>
            )}
          </Note>
        </li>
      ))}
    </ul>
  );
}
