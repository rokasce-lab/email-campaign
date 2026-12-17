"use client";

import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useRef, useState } from "react";
import type { JiraEpic, JiraRead } from "@/lib/jira-epic";
import { errorMessage } from "@/lib/error-message";
import type { FillPatch } from "@/lib/knowledge/hub";
import { planJiraFill, type HoldBack, type JiraFillPlan } from "@/lib/jira-fill";
import type { CampaignDetails } from "@/lib/spec/schema";
import { fillFromJira, jiraEpic } from "@/server/actions/jira";

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;

const PILL = {
  new: "bg-tertiary text-secondary",
  indeterminate: "bg-accent-subtle text-accent",
  done: "bg-success-subtle text-success",
} as const;

/** The epic, read from Jira once the key stops changing. Null while reading, or when the key isn't one yet. */
function useJiraEpic(key: string): JiraRead | null {
  const [read, setRead] = useState<{ key: string; result: JiraRead } | null>(null);
  const valid = KEY.test(key);
  useEffect(() => {
    if (!valid) return;
    let live = true;
    const timer = setTimeout(() => {
      jiraEpic(key).then(
        (result) => live && setRead({ key, result }),
        (e) => live && setRead({ key, result: { ok: false, error: errorMessage(e) } }),
      );
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, valid]);
  return valid && read?.key === key ? read.result : null;
}

export type JiraFillProps = {
  details: CampaignDetails;
  onFill: (patch: FillPatch) => string[];
  canUndo: boolean;
  onUndo: () => void;
  holdBack?: HoldBack;
};

export function JiraEpicPanel({ jiraKey, fill }: { jiraKey: string; fill: JiraFillProps | null }) {
  const key = jiraKey.trim();
  const read = useJiraEpic(key);
  if (!KEY.test(key)) return null;
  return (
    <section aria-label="Epic in Jira" className="card space-y-2 p-3 bodySm">
      <h3 className="bodyXsBold text-tertiary">Epic in Jira</h3>
      {!read ? (
        <p className="bodyXs text-tertiary">Reading {key} from Jira…</p>
      ) : read.ok ? (
        <Epic epic={read.epic} fill={fill} />
      ) : (
        <p className="bodyXs text-tertiary">{read.error}</p>
      )}
    </section>
  );
}

function Epic({ epic, fill }: { epic: JiraEpic; fill: JiraFillProps | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{epic.summary}</span>
        <span className={`rounded-full px-2 py-0.5 bodyXs ${PILL[epic.status.category]}`}>{epic.status.name}</span>
        <a href={epic.url} target="_blank" rel="noreferrer" className="bodyXs text-accent underline">
          Open in Jira
        </a>
      </div>
      <dl className="grid gap-x-6 gap-y-1 bodyXs sm:grid-cols-3">
        <Fact label="Assignee" value={epic.assignee} />
        <Fact label="Due" value={epic.dueDate} />
        <Fact label="Activity end" value={epic.activityEndDate} />
      </dl>
      {epic.description ? (
        <div>
          <button type="button" className="bodyXs text-accent underline" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide description" : "Show description"}
          </button>
          {open && (
            <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-xs border border-secondary p-2 font-sans bodyXs">
              {epic.description}
            </pre>
          )}
        </div>
      ) : (
        <p className="bodyXs text-tertiary">The epic has no description.</p>
      )}
      {fill && <FillFromJira epicKey={epic.key} ticketUrl={(key) => epic.url.replace(/[^/]+$/, key)} fill={fill} />}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <dt className="text-tertiary">{label}</dt>
      <dd>{value ?? "Not set"}</dd>
    </div>
  );
}

type FillState =
  | { step: "idle" }
  | { step: "reading" }
  | { step: "error"; error: string }
  | { step: "done"; plan: JiraFillPlan; notes: string[]; read: { tasks: number; skipped: number; truncated: number }; undone: boolean };

function FillFromJira({ epicKey, ticketUrl, fill }: { epicKey: string; ticketUrl: (key: string) => string; fill: JiraFillProps }) {
  const [state, setState] = useState<FillState>({ step: "idle" });
  // The reading takes seconds; plan against the form as it is when the answer arrives, not when the button was pressed.
  const latest = useRef(fill);
  latest.current = fill;

  const run = async () => {
    setState({ step: "reading" });
    try {
      const read = await fillFromJira(epicKey);
      if (!read.ok) return setState({ step: "error", error: read.error });
      const plan = planJiraFill(latest.current.details, read.extracted, latest.current.holdBack);
      if (plan.filled.length > 0) latest.current.onFill(plan.patch);
      setState({ step: "done", plan, notes: read.extracted.notes, read: read.read, undone: false });
    } catch (e) {
      setState({ step: "error", error: errorMessage(e) });
    }
  };

  return (
    <div className="space-y-2 border-t border-secondary pt-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="accent" appearance="outline" size="sm" disabled={state.step === "reading"} loading={state.step === "reading"} startLoader onClick={run}>
          Fill from Jira
        </Button>
        <span className="bodyXs text-tertiary">
          {state.step === "reading"
            ? "Reading the epic and its tasks…"
            : "Fills empty fields from the epic and its tasks. Nothing already typed is changed, and nothing is written to Jira."}
        </span>
      </div>
      {state.step === "error" && <p className="bodyXs text-critical">{state.error}</p>}
      {state.step === "done" && <FillResult state={state} ticketUrl={ticketUrl} canUndo={fill.canUndo} onUndo={() => (fill.onUndo(), setState({ ...state, undone: true }))} />}
    </div>
  );
}

function FillResult({ state, ticketUrl, canUndo, onUndo }: { state: Extract<FillState, { step: "done" }>; ticketUrl: (key: string) => string; canUndo: boolean; onUndo: () => void }) {
  const { plan, notes, read, undone } = state;
  const nothing = plan.filled.length === 0 && plan.mismatches.length === 0 && plan.held.length === 0;
  return (
    <div className="space-y-2 bodyXs">
      <p className="text-tertiary">
        {`Read the epic and ${read.tasks} ${read.tasks === 1 ? "task" : "tasks"}`}
        {read.skipped > 0 && `, ${read.skipped} skipped for length`}
        {read.truncated > 0 && `, ${read.truncated} cut short`}
      </p>
      {nothing && (
        <p>{plan.same.length > 0 ? "Every field Jira states already matches the form." : "The epic and its tasks don't state anything the form can take."}</p>
      )}
      {plan.filled.length > 0 && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <p className="font-medium">{undone ? "Undone, the form is as it was." : `Filled ${plan.filled.length} ${plan.filled.length === 1 ? "field" : "fields"}`}</p>
            {!undone && canUndo && (
              <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onUndo}>
                Undo
              </Button>
            )}
          </div>
          {!undone && (
            <ul className="space-y-1">
              {plan.filled.map((f) => (
                <li key={f.label}>
                  <span className="font-medium">{f.label}:</span> {f.value}
                  <Quote text={f.quote} source={f.source} url={ticketUrl(f.source)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {plan.mismatches.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">Jira says something different. Nothing was changed.</p>
          <ul className="space-y-1">
            {plan.mismatches.map((m) => (
              <li key={m.label}>
                <span className="font-medium">{m.label}:</span> the form has {m.current}, Jira has {m.jira}
                <Quote text={m.quote} source={m.source} url={ticketUrl(m.source)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.held.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">Found in Jira but not filled</p>
          <ul className="space-y-1">
            {plan.held.map((h) => (
              <li key={h.label}>
                <span className="font-medium">{h.label}:</span> {h.value}. {h.reason}
                <Quote text={h.quote} source={h.source} url={ticketUrl(h.source)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.same.length > 0 && <p className="text-tertiary">Already matching: {plan.same.join(", ")}</p>}
      {notes.length > 0 && (
        <div>
          <p className="font-medium">Also in Jira</p>
          <ul className="list-disc space-y-0.5 pl-4 text-tertiary">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Quote({ text, source, url }: { text: string; source: string; url: string }) {
  return (
    <div className="bodyXs text-tertiary">
      From{" "}
      <a href={url} target="_blank" rel="noreferrer" className="underline">
        {source}
      </a>
      : “{text}”
    </div>
  );
}
