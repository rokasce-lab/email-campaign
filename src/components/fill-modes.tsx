"use client";

import { Chip } from "@aurora-reactkit/components/chip";
import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useState } from "react";
import { Tabs } from "@/components/tabs";
import { FILL_MODES, SAMPLE_BRIEF, copyPatch, fromPastedBrief, type FillMode } from "@/lib/spec/demo-fill";
import {
  anglePatch,
  dealPatch,
  dealSummary,
  typePatch,
  typeSummary,
  type FillPatch,
  type KnowledgeHub,
} from "@/lib/knowledge/hub";
import type { CampaignDetails } from "@/lib/spec/schema";

/**
 * DEMO. Five ways to get to a filled Campaign details form, side by side, so
 * the people who fill it can say which they would use. Each one fills the form
 * below and leaves every field editable. The switches choose which ways are on
 * show, and are remembered in this browser.
 */

const STORE = "cf-demo-fill-modes";
const ALL = FILL_MODES.map((m) => m.id);

export type PastCampaign = { id: string; name: string; details: CampaignDetails };

export function FillModes({
  details,
  past,
  hub,
  hubLink,
  quarter,
  onFill,
  onUndo,
  canUndo,
}: {
  details: CampaignDetails;
  past: PastCampaign[];
  /** Where the types, deals and angles come from. */
  hub: KnowledgeHub;
  /** True when the hub has its own page to send people to. */
  hubLink: boolean;
  /** The campaign's quarter, which a type's name is built with. */
  quarter: string | null;
  /** Applies a patch to the form and returns the names of the fields it changed. */
  onFill: (patch: FillPatch) => string[];
  onUndo: () => void;
  canUndo: boolean;
}) {
  const [shown, setShown] = useState<FillMode[]>(ALL);
  const [active, setActive] = useState<string>(ALL[0]);
  const [result, setResult] = useState<{ how: string; filled: string[] } | null>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORE) ?? "null") as unknown;
      if (Array.isArray(saved)) setShown(ALL.filter((m) => saved.includes(m)));
    } catch {
      // A broken setting means every way is shown.
    }
  }, []);
  const toggle = (mode: FillMode) => {
    const next = shown.includes(mode) ? shown.filter((m) => m !== mode) : ALL.filter((m) => m === mode || shown.includes(m));
    setShown(next);
    window.localStorage.setItem(STORE, JSON.stringify(next));
  };

  const fill = (how: string, patch: FillPatch) => setResult({ how, filled: onFill(patch) });
  /** A name someone already typed is theirs: a type only names a campaign that has none. */
  const ownName = ({ campaignName, ...rest }: FillPatch): FillPatch =>
    details.campaignName.trim() || !campaignName ? rest : { campaignName, ...rest };
  const body: Record<FillMode, React.ReactNode> = {
    type: (
      <Options
        options={hub.types.map((t) => ({ id: t.id, name: t.name, text: typeSummary(hub, t), onPick: () => fill(`the ${t.name} type`, ownName(typePatch(hub, t, quarter))) }))}
      />
    ),
    copy: <CopyPast past={past} onPick={(c) => fill(c.name, copyPatch(c.details))} />,
    paste: <PasteBrief onRead={(text) => fill("your brief", fromPastedBrief(text))} />,
    deal: (
      <Options
        options={hub.deals.map((d) => ({ id: d.id, name: d.name, text: dealSummary(d), onPick: () => fill(`the ${d.name} deal`, dealPatch(d)) }))}
      />
    ),
    angle: (
      <Options
        options={hub.angles.map((a) => ({ id: a.id, name: a.name, text: a.pitch, onPick: () => fill(`the angle "${a.name}"`, anglePatch(a, details)) }))}
      />
    ),
  };
  const modes = FILL_MODES.filter((m) => shown.includes(m.id));
  const current = modes.find((m) => m.id === active) ?? modes[0];

  return (
    <section className="card border-dashed p-5" aria-labelledby="fill-modes-heading">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="fill-modes-heading" className="bodyMdBold">
          Ways to fill this in
        </h2>
        <Badge appearance="subtle" variant="warning" size="sm">
          Demo
        </Badge>
        <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="Ways on show">
          <span className="bodyXs text-tertiary">On show:</span>
          {FILL_MODES.map((m) => {
            const on = shown.includes(m.id);
            return (
              <Chip key={m.id} selected={on} onClick={() => toggle(m.id)}>
                {m.label}
              </Chip>
            );
          })}
        </div>
      </div>

      {modes.length === 0 ? (
        <p className="mt-3 bodySm text-tertiary">Every way is switched off, so the form is filled in by hand, as it is today.</p>
      ) : (
        <div className="mt-3">
          <Tabs
            label="Ways to fill this in"
            dense
            active={current.id}
            onActiveChange={setActive}
            tabs={modes.map((m) => ({
              id: m.id,
              label: m.label,
              content: (
                <div className="space-y-3 pt-1">
                  <p className="bodyXs text-tertiary">
                    {m.blurb}
                    {hubLink && (m.id === "type" || m.id === "deal" || m.id === "angle") && (
                      <>
                        {" "}
                        These come from the{" "}
                        <a className="text-accent underline" href="/knowledge">
                          knowledge hub
                        </a>
                        .
                      </>
                    )}
                  </p>
                  {body[m.id]}
                </div>
              ),
            }))}
          />
        </div>
      )}

      {result && (
        <p role="status" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm bg-accent-subtle px-3 py-2 bodyXs text-accent">
          <span className="min-w-0 flex-1 basis-64">
            {result.filled.length === 0
              ? `Nothing changed: the form already says what ${result.how} would fill in.`
              : `Filled ${result.filled.length} field${result.filled.length === 1 ? "" : "s"} from ${result.how}: ${result.filled.join(", ")}. Check them below, then save.`}
          </span>
          {canUndo && result.filled.length > 0 && (
            <button
              type="button"
              className="font-medium underline"
              onClick={() => {
                onUndo();
                setResult(null);
              }}
            >
              Undo
            </button>
          )}
        </p>
      )}
    </section>
  );
}

function Options({ options }: { options: Array<{ id: string; name: string; text: string; onPick: () => void }> }) {
  if (options.length === 0) return <p className="bodySm text-tertiary">The knowledge hub has none of these yet.</p>;
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={o.onPick}
          className="rounded-sm border border-secondary bg-secondary p-3 text-left hover:border-accent hover:bg-accent-subtle/40"
        >
          <span className="block bodySmMedium">{o.name}</span>
          <span className="mt-0.5 block bodyXs text-tertiary">{o.text}</span>
        </button>
      ))}
    </div>
  );
}

function CopyPast({ past, onPick }: { past: PastCampaign[]; onPick: (campaign: PastCampaign) => void }) {
  const [id, setId] = useState(past[0]?.id ?? "");
  const chosen = past.find((c) => c.id === id);
  if (past.length === 0) return <p className="bodySm text-tertiary">No other campaign has its details filled in yet.</p>;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1 basis-64">
        <label className="label" htmlFor="fill-copy-from">
          Campaign to copy
        </label>
        <SelectField
          id="fill-copy-from"
          value={id}
          onChange={(value) => setId(value)}
          options={past.map((c) => ({ value: c.id, label: c.name }))}
        />
      </div>
      <Button type="button" variant="accent" appearance="outline" size="sm" disabled={!chosen} onClick={() => chosen && onPick(chosen)}>
        Copy its details
      </Button>
      <p className="basis-full bodyXs text-tertiary">Everything is copied except the Jira ticket and the campaign name.</p>
    </div>
  );
}

function PasteBrief({ onRead }: { onRead: (text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <div className="space-y-2">
      <label className="label" htmlFor="fill-paste">
        Your notes or brief
      </label>
      <Textarea
        id="fill-paste"
        size="sm" wrapperClassName="min-h-36" inputClassName="font-mono"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste the ticket text, a message, or the old brief document."
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="accent" appearance="outline" size="sm" disabled={!text.trim()} onClick={() => onRead(text)}>
          Fill the form from this
        </Button>
        <button type="button" className="bodyXs text-accent underline" onClick={() => setText(SAMPLE_BRIEF)}>
          Use a sample brief
        </button>
      </div>
      <p className="bodyXs text-tertiary">
        In this demo the text is read by simple patterns, so it finds labelled lines, prices, links and channel names. The real one would be read by the AI.
      </p>
    </div>
  );
}
