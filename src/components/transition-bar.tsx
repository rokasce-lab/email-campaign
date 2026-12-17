"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { saveThen } from "@/lib/unsaved-forms";
import { useConfirm } from "@/components/dialog";
import { tryMoveCampaign } from "@/server/actions/campaigns";
import { MoveRefusal, type Refusal } from "@/components/move-refusal";
import {
  PAUSED_WAITING,
  WAITING_ON,
  landingTab,
  type CampaignPosition,
} from "@/server/workflow/states";
import type { Move } from "@/server/workflow/transitions";

/**
 * Stage controls: one primary next step, everything else behind "More".
 *
 * Six equally weighted buttons made the next action a guess. The table still
 * decides what is legal; this only decides what is prominent. A rejected guard
 * is shown verbatim — the guard messages are written to tell the user what to
 * fix, so swallowing them into "something went wrong" would throw away the
 * useful half. When items hold the move, each is listed as a link to it.
 *
 * A move acts on what is saved, so every form on the page with unsaved edits
 * is saved first; a refused save stops the move and says why. A move onto a
 * step opens that step's tab, so the page shows where the campaign now is.
 */
export function TransitionBar({
  campaignId,
  at,
  options,
  primary: primaryMove,
  visible = [],
}: {
  campaignId: string;
  at: CampaignPosition;
  /** `confirm` is asked before the move, for one that is hard to undo. */
  options: Array<{ move: Move; label: string; confirm?: string }>;
  /** The forward move from here, or resuming a paused campaign; rendered as the one primary button. */
  primary?: Move;
  /** Moves shown as buttons of their own instead of inside More. */
  visible?: Move[];
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const fail = (reason: string) => setRefusal({ reason, blockers: [] });

  const isParking = (move: Move) => move === "pause" || move === "CANCELLED";
  const primary = options.find((o) => o.move === primaryMove);
  const shown = options.filter((o) => o !== primary && visible.includes(o.move));
  const others = options.filter((o) => o !== primary && !shown.includes(o) && !isParking(o.move));
  const parking = options.filter((o) => isParking(o.move));
  // No forward move for this role? Promote the first sideways one so the bar
  // never reads as nothing but "More".
  const lead = primary ?? others[0];
  const rest = others.filter((o) => o !== lead);
  // Nothing forward for this role: say who is being waited on instead of
  // showing a lone "More ▾" (or nothing at all).
  const waiting = !lead ? (at.paused ? PAUSED_WAITING : WAITING_ON[at.status]) : undefined;

  if (options.length === 0 && !waiting) return null;

  const confirm = useConfirm();
  const menu = useRef<HTMLDetailsElement>(null);
  const run = async (option: (typeof options)[number]) => {
    // A choice from the More menu closes it, so it is not left open behind the dialog.
    menu.current?.removeAttribute("open");
    if (option.confirm) {
      // The server words it "Label? What it voids."; the label is the title.
      const lead = `${option.label}?`;
      const body = option.confirm.startsWith(lead) ? option.confirm.slice(lead.length).trim() : option.confirm;
      const ok = await confirm({
        title: lead,
        body: body || undefined,
        confirmLabel: option.label,
        // "Cancel" beside "Cancel campaign" would be two ways to read one word.
        cancelLabel: option.move === "CANCELLED" ? "Keep campaign" : "Cancel",
        tone: option.move === "CANCELLED" ? "danger" : "default",
      });
      if (!ok) return;
    }
    setRefusal(null);
    start(async () => {
      try {
        const saved = await saveThen(async () => {
          const moved = await tryMoveCampaign(campaignId, option.move);
          if (!moved.ok) {
            setRefusal(moved);
            return;
          }
          const tab = landingTab(option.move);
          if (tab) router.push(`/campaigns/${campaignId}/${tab}`);
        });
        if (!saved.ok) fail(`Your changes did not save, so the campaign did not move. ${saved.message}`);
      } catch (e) {
        fail(errorMessage(e));
      }
    });
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        {lead && (
          <Button
            type="button"
            disabled={pending}
            onClick={() => run(lead)}
            variant="accent" appearance={lead === primary ? "fill" : "outline"} size="sm"
          >
            {lead.label}
          </Button>
        )}
        {shown.map((o) => (
          <Button key={o.move} type="button" disabled={pending} onClick={() => run(o)} variant="accent" appearance="outline" size="sm">
            {o.label}
          </Button>
        ))}
        {waiting && <span className="bodySm text-tertiary">{waiting}</span>}
        {(rest.length > 0 || parking.length > 0) && (
          <details ref={menu} className="relative">
            <Button asChild variant="neutral" appearance="outline" size="sm" className="list-none select-none">
              <summary>More ▾</summary>
            </Button>
            <div className="absolute left-0 z-10 mt-1 min-w-52 rounded-sm border border-secondary bg-secondary p-1 shadow-md">
              {rest.map((o) => (
                <button
                  key={o.move}
                  type="button"
                  disabled={pending}
                  onClick={() => run(o)}
                  className="block w-full rounded-xs px-3 py-1.5 text-left bodySm hover:bg-primary"
                >
                  {o.label}
                </button>
              ))}
              {rest.length > 0 && parking.length > 0 && (
                <hr className="my-1 border-secondary" />
              )}
              {parking.map((o) => (
                <button
                  key={o.move}
                  type="button"
                  disabled={pending}
                  onClick={() => run(o)}
                  className="block w-full rounded-xs px-3 py-1.5 text-left bodySm text-tertiary hover:bg-primary"
                >
                  {o.label}
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
      {refusal && (
        <div className="mt-3">
          <MoveRefusal campaignId={campaignId} step={at.status} refusal={refusal} />
        </div>
      )}
    </div>
  );
}
