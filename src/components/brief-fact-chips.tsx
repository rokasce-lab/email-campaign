"use client";

import { Chip } from "@aurora-reactkit/components/chip";
import type { FactCandidate } from "@/lib/schemas/brief-proposal";

/**
 * The values the brief text mentions, as things to tick rather than retype.
 * A filled chip is already in the fact sheet; an empty one is a suggestion; a
 * grey one is an internal link and can never be quoted.
 */
export function BriefFactChips({
  candidates,
  readOnly,
  onToggle,
}: {
  candidates: FactCandidate[];
  readOnly: boolean;
  onToggle: (candidate: FactCandidate, on: boolean) => void;
}) {
  if (candidates.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <p className="label">Facts found in your brief</p>
      <div className="flex flex-wrap gap-1.5">
        {candidates.map((c) => {
          const disabled = readOnly || c.internal;
          return (
            <Chip
              key={c.id}
              disabled={disabled}
              selected={c.quotable}
              title={
                c.internal
                  ? "An internal link — stays background, never quotable"
                  : c.quotable
                    ? "In the fact sheet. Click to remove."
                    : "Click to let copy quote this"
              }
              onClick={() => onToggle(c, !c.quotable)}
            >
              <span aria-hidden>{c.internal ? "⊘" : c.quotable ? "●" : "○"}</span>
              <span className="max-w-64 truncate font-medium">{c.value}</span>
              <span className="body2xs opacity-70">
                {c.internal ? "internal link" : c.label}
              </span>
            </Chip>
          );
        })}
      </div>
      <p className="bodyXs text-tertiary">
        Copy may quote a number, price or code only if it is in the fact sheet.
        Filled chips are; click an empty one to add it.
      </p>
    </div>
  );
}
