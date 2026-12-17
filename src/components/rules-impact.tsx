"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { previewRulesChange, type RulesChange } from "@/server/actions/rules";
import type { RuleImpact, RulesImpact } from "@/server/rules/impact";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 new, 1 gone, 1 now blocks" */
const counts = (r: RuleImpact) =>
  [
    r.newly ? `${r.newly} new` : "",
    r.stopped ? `${r.stopped} gone` : "",
    r.nowBlocking ? `${r.nowBlocking} now ${r.nowBlocking === 1 ? "blocks" : "block"}` : "",
    r.nowAdvising ? `${r.nowAdvising} now only ${r.nowAdvising === 1 ? "advises" : "advise"}` : "",
  ]
    .filter(Boolean)
    .join(", ");

/**
 * What a rules change would do to the copy already written, before it is
 * saved: the findings that would appear, go, or change level on each open
 * campaign and gold example. It only reads, and the save beside it never
 * waits for it. With `auto` it looks as soon as it is shown.
 */
export function RulesImpactPreview({ change, auto = false }: { change: RulesChange | null; auto?: boolean }) {
  const [pending, start] = useTransition();
  // Kept with the change it was for, so an edit since then hides it rather than showing it for the wrong change.
  const [shown, setShown] = useState<{ for: string; impact?: RulesImpact; error?: string } | null>(null);
  const key = JSON.stringify(change);

  const run = () => {
    if (!change) return;
    start(async () => {
      try {
        const out = await previewRulesChange(change);
        setShown(out.ok ? { for: key, impact: out.impact } : { for: key, error: out.error });
      } catch (e) {
        setShown({ for: key, error: errorMessage(e) });
      }
    });
  };
  useEffect(() => {
    if (auto) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, key]);

  const current = shown?.for === key ? shown : null;
  const impact = current?.impact;
  const checked = impact
    ? `${plural(impact.checked.campaigns, "open campaign", "open campaigns")} and ${plural(impact.checked.examples, "gold example", "gold examples")}`
    : "";

  return (
    <div className="space-y-2 rounded-sm border border-secondary p-3">
      <div className="flex flex-wrap items-center gap-2">
        {!auto && (
          <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={!change || pending} onClick={run}>
            Preview the effect on campaigns
          </Button>
        )}
        <span className="bodyXs text-tertiary">
          {pending
            ? "Checking the open campaigns and gold examples…"
            : "Checks the copy of every open campaign and gold example against the rules with this change. Nothing is saved, and saving does not need it."}
        </span>
      </div>
      {current?.error && (
        <p role="alert" className="bodyXs text-critical">
          {current.error}
        </p>
      )}
      {impact &&
        (impact.targets.length === 0 ? (
          <p className="bodyXs">No finding would appear, go or change level on the {checked}.</p>
        ) : (
          <>
            <p className="bodyXs">
              Of the {checked}, the findings would change on {impact.targets.length === 1 ? "one" : impact.targets.length}:
            </p>
            <ul className="space-y-2">
              {impact.targets.map((t) => (
                <li key={`${t.kind}-${t.id}`} className="bodyXs">
                  <p>
                    <span className="font-medium">{t.name}</span>
                    <span className="text-tertiary">
                      {" "}
                      ({t.kind === "example" ? "gold example" : "open campaign"}
                      {t.product ? `, ${t.product}` : ""})
                    </span>
                  </p>
                  <ul className="ml-4 list-disc">
                    {t.rules.map((r) => (
                      <li key={r.rule}>
                        {r.label}: {counts(r)}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </>
        ))}
    </div>
  );
}
