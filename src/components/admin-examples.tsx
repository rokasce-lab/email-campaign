"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { promoteToExample, setExampleActive, setExampleQuality } from "@/server/actions/admin";
import { decodeVariantKey } from "@/lib/schemas/variant-key";
import { percent, RESULT_SORTS, sortByResults, type ResultSort, type RowResults } from "@/lib/braze-results";

export type ExampleRow = {
  id: string;
  label: string;
  quality: string;
  source: string;
  active: boolean;
  workstreamName: string | null;
  touchpointKey: string | null;
  variantKey: string | null;
  block: string | null;
  /** Its campaign's latest results from Braze; absent while reading them is off. */
  results?: RowResults | null;
};

const RESULT_COLUMNS = [
  { key: "conversionRate", label: "conv", title: "Conversions per entry into the Canvas" },
  { key: "clickRate", label: "click", title: "Email clicks per delivered email" },
  { key: "openRate", label: "open", title: "Email opens per delivered email" },
] as const;

/** "Early renewal #2 · EMAIL · vertical: a, pricing: main" for a library row. */
function cellLabel(e: ExampleRow): string | null {
  if (!e.touchpointKey && !e.block) return null;
  const variant = e.variantKey
    ? Object.entries(decodeVariantKey(e.variantKey))
        .map(([axis, value]) => `${axis}: ${value}`)
        .join(", ")
    : "";
  return [e.touchpointKey, e.block?.replace(/_/g, " ").toUpperCase(), variant]
    .filter(Boolean)
    .join(" · ");
}

export function ExampleLibrary({
  examples,
  campaigns,
}: {
  examples: ExampleRow[];
  campaigns: Array<{ id: string; name: string }>;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [chosen, setChosen] = useState(campaigns[0]?.id ?? "");
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState<ResultSort>("newest");

  const gold = examples.filter((e) => e.quality === "gold" && e.active).length;
  const withResults = examples.some((e) => e.results);
  const sorted = sortByResults(examples, sort);
  const shown = showAll ? sorted : sorted.slice(0, 12);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Example library</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Gold examples are what the writer imitates — up to three campaigns per
        draft, preferring the campaign&rsquo;s own workstream.{" "}
        {gold === 0
          ? "None are marked gold, so drafts rely on the charter alone."
          : `${gold} cells marked gold.`}{" "}
        Only a person marks gold: promoting AI output nobody edited would teach
        the model from itself.
      </p>

      {campaigns.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <label className="space-y-1">
            <span className="label">Promote an exported campaign</span>
            <SelectField
              value={chosen}
              onChange={(value) => setChosen(value)}
              options={campaigns.map((c) => ({ value: c.id, label: c.name }))}
            />
          </label>
          <Button loading={pending} startLoader
            type="button"
            variant="neutral" appearance="outline" size="sm"
            disabled={pending || !chosen}
            onClick={() =>
              start(async () => {
                setMsg(null);
                try {
                  const { created } = await promoteToExample(chosen);
                  setMsg(
                    created === 0
                      ? "Nothing new to add — already in the library."
                      : `${created} example(s) added. Mark the good ones gold.`,
                  );
                } catch (e) {
                  setMsg(errorMessage(e));
                }
              })
            }
          >
            {pending ? "Working…" : "Promote"}
          </Button>
          {msg && <span className="bodyXs text-tertiary">{msg}</span>}
        </div>
      )}

      {examples.length === 0 ? (
        <p className="bodyXs text-tertiary">
          The library is empty. Run <code>npm run seed:examples</code> to load the
          three finished campaigns, or promote an exported one.
        </p>
      ) : (
        <>
          {withResults && (
            <div className="mb-2 flex flex-wrap items-end gap-2">
              <label className="space-y-1">
                <span className="label">Sort by</span>
                <SelectField
                  value={sort}
                  onChange={(value) => setSort(value as ResultSort)}
                  options={Object.entries(RESULT_SORTS).map(([value, label]) => ({ value, label }))}
                />
              </label>
              <span className="bodyXs text-tertiary">
                How each campaign did in Braze, as last read: conversions per entry, and email clicks and opens per delivered
                email. Rows from a campaign without results go last.
              </span>
            </div>
          )}
          <ul className="space-y-1">
            {shown.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center gap-2 rounded-sm px-2 py-1.5 bodyXs odd:bg-primary"
              >
                <Badge appearance="subtle" variant={e.quality === "gold" ? "warning" : "neutral"} size="sm">
                  {e.quality}
                </Badge>
                <span className="min-w-0 flex-1">
                  <span className={e.active ? "" : "line-through opacity-60"}>{e.label}</span>
                  {cellLabel(e) && (
                    <span className="ml-2 body2xs text-tertiary">{cellLabel(e)}</span>
                  )}
                </span>
                {withResults &&
                  RESULT_COLUMNS.map((c) => (
                    <span
                      key={c.key}
                      className="w-16 shrink-0 text-right body2xs tabular-nums text-tertiary"
                      title={e.results ? `${c.title}, read ${new Date(e.results.readAt).toLocaleDateString()}` : "No results from Braze for this campaign"}
                      suppressHydrationWarning
                    >
                      {e.results ? `${percent(e.results[c.key])} ${c.label}` : "—"}
                    </span>
                  ))}
                <span className="body2xs text-tertiary">
                  {e.workstreamName ?? "—"} · {e.source.replace(/_/g, " ")}
                </span>
                <Button
                  type="button"
                  variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      setMsg(null);
                      try {
                        await setExampleQuality(e.id, e.quality === "gold" ? "ok" : "gold");
                      } catch (err) {
                        setMsg(errorMessage(err));
                      }
                    })
                  }
                >
                  {e.quality === "gold" ? "Unmark gold" : "Mark gold"}
                </Button>
                <Button
                  type="button"
                  variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      setMsg(null);
                      try {
                        await setExampleActive(e.id, !e.active);
                      } catch (err) {
                        setMsg(errorMessage(err));
                      }
                    })
                  }
                >
                  {e.active ? "Retire" : "Restore"}
                </Button>
              </li>
            ))}
          </ul>
          {examples.length > shown.length && (
            <Button type="button" variant="neutral" appearance="outline" size="sm" className="mt-2" onClick={() => setShowAll(true)}>
              Show all {examples.length}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
