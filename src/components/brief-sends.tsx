"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState } from "react";
import { canonicalTemplateKey } from "@/lib/email-layout";
import type { BriefPayload, BriefTouchpoint } from "@/lib/schemas/brief";
import { BLOCK_KINDS, type BlockKind } from "@/lib/schemas/blocks";
import {
  addPeriodBlock,
  addSend,
  dayAxisFor,
  moveSend,
  parseTiming,
  patchSend,
  removeSend,
  setCopyOnVisualNeeded,
  setSendChannels,
  setSendTiming,
} from "@/lib/brief-builder";

type Update = (fn: (b: BriefPayload, keep: Set<string>) => BriefPayload) => void;

const CHANNEL_NAMES: Record<BlockKind, string> = {
  email: "Email",
  push: "Push",
  modal: "Modal",
  slide_up: "Slide-up",
  content_card: "Content card",
  ucp_banner: "UCP banner",
};

/**
 * When it goes out. One card per send: a name, a timing, the channels it uses.
 * Template, disclaimer and link default to the campaign's and can be changed
 * per send; character limits and per-send topics sit under Advanced.
 */
export function BriefSends({
  brief,
  readOnly,
  lockedKeys,
  templates,
  disclaimers,
  urlOptions,
  update,
}: {
  brief: BriefPayload;
  readOnly: boolean;
  lockedKeys: { touchpoints: string[] };
  templates: Array<{ key: string; name: string }>;
  disclaimers: Array<{ id: string; label: string }>;
  urlOptions: Array<{ key: string; label: string }>;
  update: Update;
}) {
  const sends = [...brief.touchpoints].sort((a, b) => a.order - b.order);
  const [newName, setNewName] = useState("");

  return (
    <section id="section-sends" className="card space-y-4 p-5">
      <div>
        <h2 className="bodyMdBold">Sends — when it goes out</h2>
        <p className="mt-1 bodyXs text-tertiary">
          One card per email send, with the notifications that go with it. A
          timing like &ldquo;24/43 days before expiration&rdquo; is read as one
          day count per vertical.
        </p>
      </div>

      <div className="space-y-1 md:max-w-sm" id="field-templateKey">
        <label className="label">Email template (default for every send)</label>
        <SelectField
          disabled={readOnly}
          value={canonicalTemplateKey(brief.templateKey)}
          onChange={(value) => update((b) => ({ ...b, templateKey: value }))}
          options={templates.map((t) => ({ value: t.key, label: t.name }))}
        />
      </div>

      {sends.length === 0 && (
        <p className="rounded-xs border border-dashed border-secondary p-3 bodyXs text-tertiary">
          No sends yet. Add one below.
        </p>
      )}

      {sends.map((tp, i) => (
        <SendCard
          key={tp.key}
          tp={tp}
          index={i}
          count={sends.length}
          brief={brief}
          readOnly={readOnly}
          locked={lockedKeys.touchpoints.includes(tp.key)}
          templates={templates}
          disclaimers={disclaimers}
          urlOptions={urlOptions}
          update={update}
        />
      ))}

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2 border-t border-secondary pt-4">
          <Input
            size="sm" wrapperClassName="max-w-64"
            placeholder="Name of the send, e.g. Early renewal #1"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button
            type="button"
            variant="accent" appearance="outline" size="sm"
            onClick={() => {
              const name = newName.trim() || `Send ${sends.filter((s) => s.scope === "touchpoint").length + 1}`;
              update((b, keep) => addSend(b, { name, channels: ["email"] }, keep));
              setNewName("");
            }}
          >
            + Add a send
          </Button>
          {!brief.touchpoints.some((t) => t.scope === "period") && (
            <Button
              type="button"
              variant="neutral" appearance="outline" size="sm"
              title="A content card shown for the whole period, not tied to one send"
              onClick={() => update((b, keep) => addPeriodBlock(b, keep))}
            >
              + Add a whole-period content card
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function SendCard({
  tp,
  index,
  count,
  brief,
  readOnly,
  locked,
  templates,
  disclaimers,
  urlOptions,
  update,
}: {
  tp: BriefTouchpoint;
  index: number;
  count: number;
  brief: BriefPayload;
  readOnly: boolean;
  locked: boolean;
  templates: Array<{ key: string; name: string }>;
  disclaimers: Array<{ id: string; label: string }>;
  urlOptions: Array<{ key: string; label: string }>;
  update: Update;
}) {
  const [advanced, setAdvanced] = useState(false);
  const has = (kind: BlockKind) => tp.blocks.some((b) => b.kind === kind);
  const days = parseTiming(tp.timing, brief.axes);
  const dayAxis = dayAxisFor(brief.axes);
  const isPeriod = tp.scope === "period";
  const emailBlock = tp.blocks.find((b) => b.kind === "email");
  const disclaimerDefault = disclaimers.find((d) => d.id === brief.facts.disclaimerIds[0])?.label;

  return (
    <div id={`send-${tp.key}`} className="space-y-3 rounded-sm border border-secondary p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-1 flex-wrap gap-3">
          <div className="min-w-56 flex-1 space-y-1">
            <label className="label">{isPeriod ? "Whole-period block" : `Send ${index + 1}`}</label>
            <Input
              size="sm" inputClassName="font-medium"
              disabled={readOnly}
              value={tp.name}
              placeholder={isPeriod ? "For the whole period" : "Early renewal #1"}
              onChange={(e) => update((b) => patchSend(b, tp.key, { name: e.target.value }))}
            />
          </div>
          {!isPeriod && (
            <div className="min-w-56 flex-1 space-y-1">
              <label className="label">Timing</label>
              <Input
                size="sm"
                disabled={readOnly}
                value={tp.timing}
                placeholder="24/43 days before expiration"
                onChange={(e) => update((b) => setSendTiming(b, tp.key, e.target.value))}
              />
              {days.length > 0 && (
                <p className="bodyXs text-tertiary">
                  {days
                    .map((d) => {
                      const axisKey = Object.keys(d.axisValues)[0];
                      const value = dayAxis?.values.find((v) => v.key === d.axisValues[axisKey]);
                      return axisKey
                        ? `${dayAxis?.label || axisKey} ${value?.label || d.axisValues[axisKey]}: ${d.daysBefore} days`
                        : `${d.daysBefore} days before`;
                    })
                    .join(" · ")}
                </p>
              )}
            </div>
          )}
        </div>
        {!readOnly && (
          <div className="flex gap-1">
            <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" disabled={index === 0} aria-label="Move up"
              onClick={() => update((b) => moveSend(b, tp.key, -1))}>↑</Button>
            <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" disabled={index === count - 1} aria-label="Move down"
              onClick={() => update((b) => moveSend(b, tp.key, 1))}>↓</Button>
            <Button
              type="button"
              variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
              disabled={locked}
              title={locked ? "Copy already exists for this send" : undefined}
              onClick={() => update((b) => removeSend(b, tp.key))}
            >
              Remove
            </Button>
          </div>
        )}
      </div>

      <div>
        <span className="label">Channels</span>
        <div className="mt-1 flex flex-wrap gap-3">
          {BLOCK_KINDS.map((kind) => (
            <Checkbox
              key={kind}
              disabled={readOnly || (locked && has(kind))}
              checked={has(kind)}
              onChange={(on) =>
                update((b, keep) =>
                  setSendChannels(
                    b,
                    tp.key,
                    on
                      ? [...tp.blocks.map((bl) => bl.kind), kind]
                      : tp.blocks.map((bl) => bl.kind).filter((k) => k !== kind),
                    keep,
                  ),
                )
              }
              label={<span className="bodySm">{CHANNEL_NAMES[kind]}</span>}
            />
          ))}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        {emailBlock && (
          <div className="space-y-1">
            <label className="label">Template</label>
            <SelectField
              disabled={readOnly}
              value={canonicalTemplateKey(tp.templateKey)}
              onChange={(value) => update((b) => patchSend(b, tp.key, { templateKey: value }))}
              options={[
                { value: "", label: `Default (${templates.find((t) => t.key === canonicalTemplateKey(brief.templateKey))?.name ?? "campaign"})` },
                ...templates.map((t) => ({ value: t.key, label: t.name })),
              ]}
            />
          </div>
        )}
        <div className="space-y-1">
          <label className="label">Disclaimer</label>
          <SelectField
            disabled={readOnly}
            value={tp.disclaimerId ?? ""}
            onChange={(value) => update((b) => patchSend(b, tp.key, { disclaimerId: value || null }))}
            options={[
              { value: "", label: disclaimerDefault ? `Default (${disclaimerDefault})` : "None" },
              ...disclaimers.map((d) => ({ value: d.id, label: d.label })),
            ]}
          />
        </div>
        <div className="space-y-1">
          <label className="label">Link</label>
          <SelectField
            disabled={readOnly}
            value={tp.urlRef}
            onChange={(value) => update((b) => patchSend(b, tp.key, { urlRef: value }))}
            options={[
              { value: "", label: urlOptions.length ? "Default (landing page)" : "None yet" },
              ...urlOptions.map((u) => ({ value: u.key, label: u.label })),
            ]}
          />
        </div>
        {emailBlock && (
          <div className="flex items-end pb-2">
            <Checkbox
              disabled={readOnly}
              checked={tp.copyOnVisualNeeded}
              onChange={(on) => update((b, keep) => setCopyOnVisualNeeded(b, tp.key, on, keep))}
              label={<span className="bodySm">Needs copy on the visual</span>}
            />
          </div>
        )}
      </div>

      <button
        type="button"
        className="bodyXs text-tertiary underline"
        onClick={() => setAdvanced((o) => !o)}
      >
        {advanced ? "Hide" : "Advanced:"} character limits, notes for this send only
      </button>
      {advanced && (
        <div className="space-y-3 rounded-xs bg-primary p-3">
          <div className="grid gap-3 md:grid-cols-2">
            <Textarea size="sm" disabled={readOnly} value={tp.mainTopic}
              placeholder="Main topic for this send only (replaces the campaign's)"
              onChange={(e) => update((b) => patchSend(b, tp.key, { mainTopic: e.target.value }))} />
            <Textarea size="sm" disabled={readOnly} value={tp.otherElements}
              placeholder="Other elements to mention for this send only"
              onChange={(e) => update((b) => patchSend(b, tp.key, { otherElements: e.target.value }))} />
          </div>
          {tp.blocks.filter((b) => b.kind !== "email").map((block) => (
            <div key={block.kind} className="grid items-end gap-3 md:grid-cols-3">
              <span className="bodyXsMedium">{CHANNEL_NAMES[block.kind]} limits</span>
              {(["titleLimit", "bodyLimit"] as const).map((which) => (
                <div key={which} className="space-y-1">
                  <label className="label">{which === "titleLimit" ? "Title (characters)" : "Body (characters)"}</label>
                  <Input size="sm" type="number" min={1} placeholder="none" disabled={readOnly}
                    value={block[which] ?? ""}
                    onChange={(e) =>
                      update((b) =>
                        patchSend(b, tp.key, {
                          blocks: tp.blocks.map((bl) =>
                            bl.kind === block.kind
                              ? { ...bl, [which]: e.target.value ? Number(e.target.value) : null }
                              : bl,
                          ),
                        }),
                      )
                    } />
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
