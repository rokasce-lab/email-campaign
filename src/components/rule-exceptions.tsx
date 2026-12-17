"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useRouter } from "next/navigation";
import { fieldLabel } from "@/lib/field-labels";
import { useAction } from "@/components/use-action";
import { withdrawRuleException, type RuleExceptionView } from "@/server/actions/rule-exceptions";

/**
 * The guardrails set aside on this campaign, each with who did it and why, so
 * a reviewer signing off sees them rather than finding them in the history.
 * Shown beside the findings and the sign-offs; nothing when there are none.
 */
export function RuleExceptions({
  exceptions,
  canWithdraw,
}: {
  exceptions: RuleExceptionView[];
  /** The viewer may move the campaign on, the same people who may set a guardrail aside. */
  canWithdraw: boolean;
}) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  if (exceptions.length === 0) return null;

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Guardrails set aside</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        An override lets one blocking finding through until its field is edited; a dismissal marks one warning as read, on
        the same terms. A rule that does not apply is silenced on this campaign only. What is set aside at Copywriter review
        applies again if the campaign goes back to Preview, and nothing new can be set aside once the copy is signed off.
      </p>
      <ul className="space-y-2 bodyXs">
        {exceptions.map((e) => (
          <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-secondary p-3">
            <div className="min-w-0">
              <p className="bodyXsMedium">
                {e.kind === "override" ? "Overridden" : e.kind === "dismiss" ? "Dismissed" : "Does not apply"}: {e.ruleLabel}
                {e.kind !== "skip" && e.itemLabel && (
                  <span className="text-tertiary">
                    {" "}
                    · {e.itemLabel}
                    {e.fieldPath ? ` · ${fieldLabel(e.fieldPath)}` : ""}
                  </span>
                )}
              </p>
              {e.reason && <p className="mt-0.5">{e.reason}</p>}
              <p className="mt-0.5 text-tertiary">
                {e.byName} · {e.createdAt.toLocaleString()}
              </p>
              {e.lapsed && (
                <p className="mt-0.5 text-warning">
                  The field or the campaign details have changed since, so this {e.kind === "dismiss" ? "dismissal" : "override"} no
                  longer applies. If the finding still shows, set it aside again with a reason.
                </p>
              )}
            </div>
            {canWithdraw && (
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await withdrawRuleException(e.id);
                    router.refresh();
                  })
                }
              >
                Withdraw
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-2 bodyXs text-critical">
          {error}
        </p>
      )}
    </section>
  );
}
