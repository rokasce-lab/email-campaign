"use client";

import { SelectField } from "@/components/select-field";
import { useEffect, useState } from "react";
import type { DealLookup, PlanOption } from "@/lib/deal-block";
import type { CampaignDetails } from "@/lib/spec/schema";
import { errorMessage } from "@/lib/error-message";
import { dealPlans } from "@/server/actions/braze";
import { fieldId } from "@/components/spec-fields";

type Deal = CampaignDetails["deal"];

/** The deal block's plans, read from Braze a moment after the name stops changing. Null while reading or off. */
export function useDealLookup(blockName: string, enabled: boolean): DealLookup | null {
  const name = blockName.trim();
  const [read, setRead] = useState<{ name: string; lookup: DealLookup } | null>(null);
  useEffect(() => {
    if (!enabled || !name) return;
    let live = true;
    const timer = setTimeout(() => {
      dealPlans(name).then(
        (lookup) => live && setRead({ name, lookup }),
        (e) => live && setRead({ name, lookup: { ok: false, message: errorMessage(e) } }),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [name, enabled]);
  return read?.name === name ? read.lookup : null;
}

export function DealPlanPicker({
  blockName,
  lookup,
  deal,
  disabled,
  onPick,
}: {
  blockName: string;
  lookup: DealLookup | null;
  deal: Deal;
  disabled: boolean;
  onPick: (option: PlanOption) => void;
}) {
  const id = fieldId("deal.plan");
  if (!blockName.trim()) return <p className="bodyXs text-tertiary">Enter the content block name to pick a plan from it.</p>;
  if (!lookup) return <p className="bodyXs text-tertiary">Reading {blockName.trim()} from Braze…</p>;
  if (!lookup.ok) return <p className="bodyXs text-tertiary">{lookup.message}</p>;

  const { deal: block } = lookup;
  const picked = block.plans.find(
    (p) => (p.vars.monthly ?? "") === deal.liquidPriceMonthly.trim() && (p.vars.total ?? "") === deal.liquidPriceTotal.trim(),
  );
  const typed = !picked && (deal.liquidPriceMonthly.trim() || deal.liquidPriceTotal.trim());
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={id}>
        Plan
      </label>
      {block.plans.length ? (
        <SelectField
          id={id}
          disabled={disabled}
          value={picked?.key ?? ""}
          onChange={(value) => {
            const option = block.plans.find((p) => p.key === value);
            if (option) onPick(option);
          }}
          options={[
            { value: "", label: typed ? "Variables typed by hand" : "Pick a plan", disabled: true },
            ...block.plans.map((p) => ({ value: p.key, label: p.label })),
          ]}
        />
      ) : (
        <p className="bodyXs text-warning">
          {block.block} sets no price_&lt;period&gt;_&lt;plan&gt; variables, so there is no plan to pick. It sets{" "}
          <span className="font-mono">{block.other.join(", ")}</span>.
        </p>
      )}
      <p className="bodyXs text-tertiary">
        {block.packageId ? (
          <>
            Package <span className="font-mono">{block.packageId}</span>
            {block.discountHint && <> ({block.discountHint}, by its name)</>}.{" "}
          </>
        ) : (
          `${block.block} sets no package_id. `
        )}
        Picking a plan sets its Braze variables together. Braze fills in each country&apos;s price at send time.
      </p>
    </div>
  );
}
