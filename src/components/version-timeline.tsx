"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { useMemo, useState } from "react";
import { diffPayloads } from "@/lib/diff";
import type { CopyPayload } from "@/lib/schemas/copy";
import { diffPathLabel } from "@/lib/field-labels";

export type VersionRow = {
  id: string;
  versionNo: number;
  authorType: "human" | "ai" | "system";
  authorName: string | null;
  changeSummary: string | null;
  lintFails: number;
  lintWarns: number;
  createdAt: Date;
  payload: CopyPayload;
};

/**
 * The version history of one item, with a field-level diff between any two.
 *
 * `content_versions` has been append-only since the first commit and nothing
 * ever showed it, which meant the audit trail existed but nobody could read it —
 * and a reviewer had no way to see what changed since they last looked.
 */
export function VersionTimeline({ versions }: { versions: VersionRow[] }) {
  const [rightId, setRightId] = useState(versions[0]?.id ?? "");
  const [leftId, setLeftId] = useState(versions[1]?.id ?? versions[0]?.id ?? "");

  const left = versions.find((v) => v.id === leftId) ?? null;
  const right = versions.find((v) => v.id === rightId) ?? null;

  const diffs = useMemo(
    () =>
      left && right && left.id !== right.id
        ? diffPayloads(left.payload, right.payload)
        : [],
    [left, right],
  );

  if (versions.length === 0) return null;

  return (
    <div className="card p-5">
      <h3 className="bodyMdBold">Version history</h3>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Versions are append-only. Compare any two to see exactly which fields
        moved.
      </p>

      <ul className="space-y-1">
        {versions.map((v) => (
          <li
            key={v.id}
            className="flex flex-wrap items-center gap-2 rounded-sm px-2 py-1.5 bodyXs odd:bg-primary"
          >
            <span className="w-9 font-mono">v{v.versionNo}</span>
            <Badge appearance="subtle" variant={v.authorType === "ai" ? "accent" : "neutral"} size="sm">
              {v.authorType === "ai" ? "AI" : (v.authorName ?? v.authorType)}
            </Badge>
            <span className="flex-1 text-tertiary">
              {v.changeSummary ?? "—"}
            </span>
            {v.lintFails > 0 && (
              <span className="text-critical">{v.lintFails} fail</span>
            )}
            {v.lintWarns > 0 && (
              <span className="text-warning">{v.lintWarns} warn</span>
            )}
            <span className="body2xs text-tertiary">
              {v.createdAt.toLocaleString()}
            </span>
          </li>
        ))}
      </ul>

      {versions.length > 1 && (
        <>
          <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-secondary pt-4">
            <label className="space-y-1 bodyXs">
              <span className="label">From</span>
              <SelectField
                value={leftId}
                onChange={(value) => setLeftId(value)}
                options={versions.map((v) => ({ value: v.id, label: `v${v.versionNo}` }))}
              />
            </label>
            <label className="space-y-1 bodyXs">
              <span className="label">To</span>
              <SelectField
                value={rightId}
                onChange={(value) => setRightId(value)}
                options={versions.map((v) => ({ value: v.id, label: `v${v.versionNo}` }))}
              />
            </label>
          </div>

          <FieldDiffList diffs={diffs} />
        </>
      )}
    </div>
  );
}

/** Shared with the gate screens, which show the same shape. */
export function FieldDiffList({
  diffs,
  emptyNote = "These two versions are identical.",
}: {
  diffs: ReturnType<typeof diffPayloads>;
  emptyNote?: string;
}) {
  if (diffs.length === 0)
    return (
      <p className="mt-3 bodyXs text-tertiary">{emptyNote}</p>
    );

  return (
    <ul className="mt-3 space-y-2">
      {diffs.map((d) => (
        <li key={d.path} className="rounded-sm border border-secondary p-2">
          <p className="body2xsMedium text-tertiary">
            {diffPathLabel(d.path)}
            {d.kind !== "changed" ? ` · ${d.kind}` : ""}
          </p>
          <p className="mt-1 bodyXs">
            {d.words.map((w, i) => (
              <span
                key={i}
                className={
                  w.added
                    ? "bg-success-subtle text-success"
                    : w.removed
                      ? "bg-critical-subtle text-critical line-through"
                      : ""
                }
              >
                {w.value}
              </span>
            ))}
          </p>
        </li>
      ))}
    </ul>
  );
}
