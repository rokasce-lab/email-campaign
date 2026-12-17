"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState } from "react";
import type { BriefPayload, BriefAxis } from "@/lib/schemas/brief";
import { BLOCK_LABELS, type BlockKind } from "@/lib/schemas/blocks";
import { BLOCK_ROWS, axesForField, renderLabel } from "@/lib/schemas/field-registry";
import { PRESETS, presetById, type PresetId } from "@/lib/schemas/brief-presets";
import {
  addAxisValue,
  addCustomAxis,
  patchAxis,
  patchAxisValue,
  removeAxis,
  removeAxisValue,
  rowId,
  togglePreset,
} from "@/lib/brief-builder";

type Update = (fn: (b: BriefPayload, keep: Set<string>) => BriefPayload) => void;

/**
 * What varies across the campaign — as cards to tick, not axes to key.
 *
 * Each card is a preset carrying the rule for which rows split on it; the rule
 * writes the per-row overrides the item grid reads. Everything the presets
 * decide can still be changed under Advanced, row by row, and a row changed
 * there is remembered so re-ticking a card does not undo it.
 */
export function BriefVariants({
  brief,
  readOnly,
  lockedKeys,
  update,
  manualRows,
  markManual,
}: {
  brief: BriefPayload;
  readOnly: boolean;
  lockedKeys: { touchpoints: string[]; axisValues: Record<string, string[]> };
  update: Update;
  manualRows: Set<string>;
  markManual: (id: string) => void;
}) {
  const [customLabel, setCustomLabel] = useState("");
  const [advanced, setAdvanced] = useState(false);

  const axisLocked = (axis: string, value?: string) =>
    value === undefined
      ? axis in lockedKeys.axisValues
      : (lockedKeys.axisValues[axis] ?? []).includes(value);
  const anyLocked = Object.keys(lockedKeys.axisValues).length > 0 || lockedKeys.touchpoints.length > 0;

  return (
    <section className="card space-y-5 p-5">
      <div>
        <h2 className="bodyMdBold">Variants — what varies</h2>
        <p className="mt-1 bodyXs text-tertiary">
          Tick what this campaign tests. Each card already knows which rows it
          changes: verticals and angles change everything, price shown / DP
          changes only the email body, reminders change subjects and headers
          but not the body.
        </p>
        {anyLocked && (
          <p className="mt-1 bodyXs text-warning">
            Copy has been written, so variants can be relabelled but not added or removed.
          </p>
        )}
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        {PRESETS.map((preset) => {
          const on = brief.axes.some((a) => a.preset === preset.id);
          const frozen = readOnly || (on ? axisLocked(brief.axes.find((a) => a.preset === preset.id)!.key) : anyLocked);
          return (
            <div
              key={preset.id}
              className={`rounded-sm border p-3 ${
                on ? "border-accent bg-accent-subtle/40" : "border-secondary"
              } ${frozen ? "opacity-70" : ""}`}
            >
              <Checkbox
                className="shrink-0"
                checked={on}
                disabled={frozen}
                onChange={(next) => update((b, keep) => togglePreset(b, preset.id, next, keep))}
                label={
                  <span>
                    <span className="block bodySmMedium">{preset.label}</span>
                    <span className="block bodyXs text-tertiary">{preset.summary}</span>
                  </span>
                }
              />
            </div>
          );
        })}
      </div>

      {!readOnly && !anyLocked && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm" wrapperClassName="max-w-64"
            placeholder="Something else that varies…"
            value={customLabel}
            onChange={(e) => setCustomLabel(e.target.value)}
          />
          <Button
            type="button"
            variant="accent" appearance="outline" size="sm"
            disabled={!customLabel.trim()}
            onClick={() => {
              update((b, keep) => addCustomAxis(b, customLabel.trim(), keep));
              setCustomLabel("");
            }}
          >
            Add a custom variant
          </Button>
        </div>
      )}

      {brief.axes.map((axis) => (
        <AxisCard
          key={axis.key}
          axis={axis}
          readOnly={readOnly}
          locked={axisLocked(axis.key)}
          valueLocked={(v) => axisLocked(axis.key, v)}
          update={update}
        />
      ))}

      {brief.axes.length > 0 && brief.touchpoints.length > 0 && (
        <div>
          <button
            type="button"
            className="bodyXs text-tertiary underline"
            onClick={() => setAdvanced((o) => !o)}
          >
            {advanced ? "Hide" : "Advanced:"} which rows vary by which variant
            {manualRows.size > 0 && ` (${manualRows.size} set by hand)`}
          </button>
          {advanced && (
            <RowAxisGrid
              brief={brief}
              readOnly={readOnly}
              update={update}
              manualRows={manualRows}
              markManual={markManual}
            />
          )}
        </div>
      )}
    </section>
  );
}

function AxisCard({
  axis,
  readOnly,
  locked,
  valueLocked,
  update,
}: {
  axis: BriefAxis;
  readOnly: boolean;
  locked: boolean;
  valueLocked: (valueKey: string) => boolean;
  update: Update;
}) {
  const preset = presetById(axis.preset);
  const showFacts = preset?.perValue.facts ?? axis.preset === "custom";
  const showTopic = preset?.perValue.topic ?? axis.preset === "custom";
  const canAddValues = !readOnly && !locked && (preset?.variableValues ?? true);
  const [newLabel, setNewLabel] = useState("");

  return (
    <div className="space-y-3 rounded-sm border border-secondary p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          size="sm" wrapperClassName="max-w-56" inputClassName="font-medium"
          disabled={readOnly}
          value={axis.label}
          placeholder="Name of this variant"
          onChange={(e) => update((b) => patchAxis(b, axis.key, { label: e.target.value }))}
        />
        {!readOnly && (
          <Button
            type="button"
            variant="accent" appearance="outline" size="sm"
            disabled={locked}
            title={locked ? "Copy already exists under this variant" : undefined}
            onClick={() => update((b, keep) => removeAxis(b, axis.key, keep))}
          >
            Remove
          </Button>
        )}
      </div>

      <div className="space-y-2">
        {axis.values.map((value) => {
          const patch = (p: Partial<typeof value>) =>
            update((b) => patchAxisValue(b, axis.key, value.key, p));
          return (
            <div key={value.key} className="rounded-xs bg-primary p-3">
              <div className="grid gap-2 md:grid-cols-[8rem_1fr_auto]">
                <Input
                  size="sm" inputClassName="font-medium"
                  disabled={readOnly}
                  value={value.label}
                  placeholder="Label"
                  onChange={(e) => patch({ label: e.target.value })}
                />
                <Input
                  size="sm"
                  disabled={readOnly}
                  value={value.instruction}
                  placeholder="What is different about this one — handed to the writer as written"
                  onChange={(e) => patch({ instruction: e.target.value })}
                />
                {canAddValues && (
                  <Button
                    type="button"
                    variant="accent" appearance="outline" size="sm"
                    disabled={axis.values.length <= 1 || valueLocked(value.key)}
                    title={valueLocked(value.key) ? "Copy already exists under this value" : undefined}
                    onClick={() => update((b) => removeAxisValue(b, axis.key, value.key))}
                    aria-label={`Remove ${value.label || value.key}`}
                  >
                    ✕
                  </Button>
                )}
              </div>
              {showFacts && (
                <div className="mt-2 grid gap-2 md:grid-cols-3">
                  <Input
                    size="sm"
                    placeholder="Price / month for this one"
                    disabled={readOnly}
                    value={value.facts.priceMonthly ?? ""}
                    onChange={(e) => patch({ facts: { ...value.facts, priceMonthly: e.target.value } })}
                  />
                  <Input
                    size="sm"
                    placeholder="Total price"
                    disabled={readOnly}
                    value={value.facts.priceTotal ?? ""}
                    onChange={(e) => patch({ facts: { ...value.facts, priceTotal: e.target.value } })}
                  />
                  <Input
                    size="sm"
                    placeholder="Timing (e.g. 24 days before)"
                    disabled={readOnly}
                    value={value.timing}
                    onChange={(e) => patch({ timing: e.target.value })}
                  />
                </div>
              )}
              {showTopic && (
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <Textarea
                    size="sm"
                    placeholder="Main topic for this one (replaces the campaign's)"
                    disabled={readOnly}
                    value={value.mainTopic}
                    onChange={(e) => patch({ mainTopic: e.target.value })}
                  />
                  <Textarea
                    size="sm"
                    placeholder="Other elements to mention for this one"
                    disabled={readOnly}
                    value={value.otherElements}
                    onChange={(e) => patch({ otherElements: e.target.value })}
                  />
                  <Input
                    size="sm"
                    placeholder="Copy on visual for this one (max 6 words)"
                    disabled={readOnly}
                    value={value.copyOnVisual}
                    onChange={(e) => patch({ copyOnVisual: e.target.value })}
                  />
                </div>
              )}
            </div>
          );
        })}
        {canAddValues && (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              size="sm" wrapperClassName="max-w-48"
              placeholder={axis.preset === "sequence" ? "Reminder 3" : "C"}
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
            <Button
              type="button"
              variant="accent" appearance="outline" size="sm"
              disabled={!newLabel.trim()}
              onClick={() => {
                update((b) => addAxisValue(b, axis.key, newLabel.trim()));
                setNewLabel("");
              }}
            >
              Add a value
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The per-row axis grid — the one control that repays understanding, kept for
 * the cases the presets do not cover. Early Renewal says "subjects without
 * prices, only the body has Main and DP"; that is a per-row axis map, and this
 * is where it can be said row by row when a preset does not already say it.
 */
function RowAxisGrid({
  brief,
  readOnly,
  update,
  manualRows,
  markManual,
}: {
  brief: BriefPayload;
  readOnly: boolean;
  update: Update;
  manualRows: Set<string>;
  markManual: (id: string) => void;
}) {
  const allAxisKeys = brief.axes.map((a) => a.key);
  return (
    <div className="mt-2 space-y-3">
      <p className="bodyXs text-tertiary">
        A ticked box means that row is written separately for each value of that
        variant. Rows the presets decided are pre-filled; anything you change
        here is kept.
      </p>
      {[...brief.touchpoints]
        .sort((a, b) => a.order - b.order)
        .map((tp) =>
          tp.blocks.map((block) => {
            const scope = tp.axes ?? allAxisKeys;
            const rows = BLOCK_ROWS[block.kind].filter((r) => r.filledBy === "copywriter");
            return (
              <div key={`${tp.key}/${block.kind}`} className="rounded-xs bg-primary p-3">
                <p className="bodyXsBold">
                  {tp.name || tp.key} · {BLOCK_LABELS[block.kind]}
                </p>
                <Table size="sm" bordered className="mt-2" aria-label={`${tp.name || tp.key}, ${BLOCK_LABELS[block.kind]}: which rows each variant changes`}>
                  <TableHeader>
                      <TableHead>Row</TableHead>
                      {brief.axes.map((a) => (
                        <TableHead key={a.key} className="w-28">
                          {a.label || a.key}
                        </TableHead>
                      ))}
                      <TableHead className="w-20">Needed</TableHead>
                  </TableHeader>
                  <TableBody>
                    {rows.map((spec) => {
                      const field = block.fields[spec.key];
                      const effective = axesForField(allAxisKeys, tp, block, spec.key);
                      const id = rowId(tp.key, block.kind as BlockKind, spec.key);
                      const setField = (patch: { axes?: string[] | null; needed?: boolean }) => {
                        markManual(id);
                        update((b) => ({
                          ...b,
                          touchpoints: b.touchpoints.map((t) =>
                            t.key !== tp.key
                              ? t
                              : {
                                  ...t,
                                  blocks: t.blocks.map((bl) =>
                                    bl.kind !== block.kind
                                      ? bl
                                      : {
                                          ...bl,
                                          fields: {
                                            ...bl.fields,
                                            [spec.key]: {
                                              value: field?.value ?? "",
                                              axes: field?.axes ?? effective,
                                              needed: field?.needed ?? true,
                                              ...patch,
                                            },
                                          },
                                        },
                                  ),
                                },
                          ),
                        }));
                      };
                      return (
                        <TableRow key={spec.key}>
                          <TableCell className="bodyXs">
                            {renderLabel(spec, block)}
                            {manualRows.has(id) && (
                              <span className="ml-1 body2xs text-tertiary">(set by hand)</span>
                            )}
                          </TableCell>
                          {brief.axes.map((a) => {
                            const inScope = scope.includes(a.key);
                            return (
                              <TableCell key={a.key}>
                                <Checkbox
                                  aria-label={`${renderLabel(spec, block)}: split by ${a.label || a.key}`}
                                  disabled={readOnly || !inScope}
                                  checked={effective.includes(a.key)}
                                  onChange={(on) =>
                                    setField({
                                      axes: on
                                        ? allAxisKeys.filter((k) => k === a.key || effective.includes(k))
                                        : effective.filter((k) => k !== a.key),
                                    })
                                  }
                                />
                              </TableCell>
                            );
                          })}
                          <TableCell>
                            <Checkbox
                              aria-label={`${renderLabel(spec, block)}: needed`}
                              disabled={readOnly}
                              checked={field?.needed ?? true}
                              onChange={(needed) => setField({ needed })}
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            );
          }),
        )}
    </div>
  );
}

export type { PresetId };
