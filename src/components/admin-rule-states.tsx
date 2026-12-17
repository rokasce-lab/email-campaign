"use client";

import { SelectField } from "@/components/select-field";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { saveRuleStates } from "@/server/actions/rules";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";
import { RulesImpactPreview } from "@/components/rules-impact";
import { scopeLabel, type Product, type RuleScope, type TeamRules } from "@/lib/rules/team-rules";
import {
  GUARDRAIL_RULE_IDS,
  GUARDRAIL_RULES,
  RULE_GROUPS,
  RULE_STATE_LABELS,
  RULE_STATES,
  type RuleState,
  type RuleStates,
} from "@/lib/rules/rule-states";

/** One scope's states: a rule set to nothing takes what all products say, or its default. */
function ScopeStates({ scope, rules }: { scope: RuleScope; rules: TeamRules }) {
  const router = useRouter();
  const initial: RuleStates = (scope === "all" ? rules.ruleStates.all : rules.ruleStates.products[scope]) ?? {};
  const { value, setValue, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // What a rule left unset does here, named in the "unset" option so the admin sees it without looking elsewhere.
  const unset = (id: (typeof GUARDRAIL_RULE_IDS)[number]): string => {
    const fallback = rules.ruleStates.all[id];
    if (scope !== "all" && fallback) return `As for all products (${RULE_STATE_LABELS[fallback]})`;
    return `Default (${RULE_STATE_LABELS[GUARDRAIL_RULES[id].defaultState]})`;
  };

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        {RULE_GROUPS.map((group) => (
          <fieldset key={group} className="rounded-sm border border-secondary p-3">
            <legend className="px-1 bodyXsMedium">{group}</legend>
            <div className="space-y-2">
              {GUARDRAIL_RULE_IDS.filter((id) => GUARDRAIL_RULES[id].group === group).map((id) => (
                <label key={id} className="flex items-center justify-between gap-2 bodyXs">
                  <span className="min-w-0 text-tertiary">{GUARDRAIL_RULES[id].label}</span>
                  <SelectField
                    className="w-44 shrink-0"
                    aria-label={GUARDRAIL_RULES[id].label}
                    disabled={pending}
                    value={value[id] ?? ""}
                    onChange={(next) => {
                      setMsg(null);
                      const rest = Object.fromEntries(Object.entries(value).filter(([rule]) => rule !== id));
                      setValue(next ? { ...rest, [id]: next as RuleState } : rest);
                    }}
                    options={[
                      { value: "", label: unset(id) },
                      ...RULE_STATES.map((s) => ({ value: s, label: RULE_STATE_LABELS[s] })),
                    ]}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {dirty && (
        <div className="mt-4">
          <RulesImpactPreview change={{ kind: "states", scope, states: value }} />
        </div>
      )}
      <SaveRow
        pending={pending}
        dirty={dirty}
        message={msg}
        error={error}
        onSave={() =>
          start(async () => {
            setMsg(null);
            setError(null);
            try {
              const out = await saveRuleStates({ scope, states: value });
              if (!out.ok) return setError(out.error);
              adopt();
              setMsg(out.version ? `Saved as version ${out.version}.` : "Saved.");
              router.refresh();
            } catch (e) {
              setError(errorMessage(e));
            }
          })
        }
      />
    </>
  );
}

/**
 * Which guardrail rules run, and whether a finding blocks or only advises,
 * per product. Kept with the team rules, so every change is a version under
 * Rules that Restore can undo.
 */
export function RuleStatesSetting({ rules, products }: { rules: TeamRules; products: Product[] }) {
  const [scope, setScope] = useState<RuleScope>("all");

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Rule states</h2>
      <p className="mb-4 mt-1 bodyXs text-tertiary">
        Block holds a campaign until the copy is fixed or someone who can move it on overrides the finding with a reason.
        Advise shows the finding as a warning. Off does not check. A product&rsquo;s own choice wins over all products.
        Changes apply to the next save or re-check, not to copy already written.
      </p>
      <label className="mb-4 flex items-center gap-2 bodyXs">
        Applies to
        <SelectField
          className="w-auto"
          value={scope}
          onChange={(value) => setScope(value)}
          options={["all", ...products.map((p) => p.id)].map((s) => ({
            value: s,
            label: s === "all" ? "All products" : `${scopeLabel(s, products)} campaigns`,
          }))}
        />
      </label>
      <ScopeStates key={scope} scope={scope} rules={rules} />
    </section>
  );
}
