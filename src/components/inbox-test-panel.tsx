"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Input } from "@aurora-reactkit/components/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useConfirm } from "@/components/dialog";
import { Note } from "@/components/note";
import { SelectField } from "@/components/select-field";
import { errorMessage } from "@/lib/error-message";
import {
  alreadyAccepted,
  countRefusal,
  PLACEMENT_LABELS,
  PLACEMENTS,
  placeable,
  tally,
  type Placement,
  type TallyRow,
} from "@/lib/inbox-placement";
import { recordPlacement, sendInboxTest, useTestedSubject } from "@/server/actions/inbox-test";
import type { InboxTestMessage, InboxTestRun, InboxTestView } from "@/server/braze/inbox-test";

/**
 * Step 5's inbox test: sends picked subjects and preheaders of one assembled
 * email to the team's test inboxes, then keeps where each one landed. Nothing
 * starts ticked, so no email goes out that someone did not pick.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NO_PREHEADER = "(no preheader)";

export function InboxTestPanel({ campaignId, view }: { campaignId: string; view: InboxTestView }) {
  const router = useRouter();
  const sending = view.runs.some((r) => !r.finished);

  // A test still sending fills in as the page reloads.
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [sending, router]);

  return (
    <section className="card p-4" aria-labelledby="inbox-test-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="inbox-test-heading" className="bodyMdBold">
          Inbox test
        </h2>
        <p className="bodyXs text-tertiary">Optional. It never blocks the upload or the export.</p>
      </div>
      <p className="mt-1 bodyXs text-tertiary">
        Sends this email with each picked subject and preheader to the team&apos;s test inboxes, so you can see where each lands. Then
        record what you see.
      </p>

      {view.emails.length > 0 && <Picker campaignId={campaignId} view={view} sending={sending} />}
      {view.emails.length === 0 && view.closed && <p className="mt-3 bodySm text-tertiary">{view.closed}</p>}

      {view.runs.length > 0 && (
        <div className="mt-5 space-y-5">
          {view.runs.map((run) => (
            <Run key={run.id} campaignId={campaignId} run={run} view={view} />
          ))}
        </div>
      )}
    </section>
  );
}

function Picker({ campaignId, view, sending }: { campaignId: string; view: InboxTestView; sending: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [renderId, setRenderId] = useState(view.emails[0].renderId);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [preheaders, setPreheaders] = useState<string[]>([]);
  const [inboxes, setInboxes] = useState<string[]>([]);
  const [result, setResult] = useState<{ tone: "success" | "critical"; text: string } | null>(null);
  const email = view.emails.find((e) => e.renderId === renderId) ?? view.emails[0];

  const pickEmail = (next: string) => {
    setRenderId(next);
    setSubjects([]);
    setPreheaders([]);
  };
  const count = subjects.length * preheaders.length * inboxes.length;
  const tooMany = count > 0 ? countRefusal(count) : null;
  const why = view.closed ?? email.notReady ?? (sending ? "A test is being sent. Wait until it finishes." : null) ?? tooMany;
  const sum = `${plural(subjects.length, "subject")} × ${plural(preheaders.length, "preheader")} × ${plural(inboxes.length, "inbox", "inboxes")} = ${plural(count, "email")}`;

  const send = async () => {
    const repeats = alreadyAccepted(
      view.runs.flatMap((r) => r.messages),
      { subjects, preheaders, externalIds: inboxes },
    );
    const ok = await confirm({
      title: `Send ${plural(count, "test email")}?`,
      body: (
        <>
          {sum}, from {view.workspace} as {view.sender}.
          {repeats > 0 && ` Braze already accepted ${plural(repeats, "of these", "of these")} in an earlier test, to the same inbox with the same subject and preheader.`}
        </>
      ),
      confirmLabel: `Send ${plural(count, "email")}`,
    });
    if (!ok) return;
    start(async () => {
      setResult(null);
      try {
        const out = await sendInboxTest(campaignId, { requestId: view.requestId, renderId, subjects, preheaders, externalIds: inboxes });
        if (!out.ok) setResult({ tone: "critical", text: `Nothing was sent. ${out.message}` });
        else {
          const states = out.run.messages.map((m) => m.state);
          const n = (s: string) => states.filter((x) => x === s).length;
          setResult({
            tone: n("failed") + n("unknown") ? "critical" : "success",
            text: `${out.repeated ? "This test was already sent; nothing was sent again. " : ""}${n("accepted")} accepted by Braze, ${n("failed")} failed, ${n("unknown")} unknown. Check the inboxes and record below where each landed.`,
          });
          setSubjects([]);
          setPreheaders([]);
          setInboxes([]);
        }
      } catch (e) {
        setResult({ tone: "critical", text: `${errorMessage(e)} Reload the page to see what was sent before you try again.` });
      }
      // Brings the new test and a new request id for the next one.
      router.refresh();
    });
  };

  return (
    <div className="mt-3 space-y-3">
      {view.closed && <p className="bodySm text-tertiary">{view.closed}</p>}
      <div className="max-w-md">
        <label className="label" htmlFor="inbox-test-email">
          Email
        </label>
        <SelectField
          id="inbox-test-email"
          value={renderId}
          onChange={pickEmail}
          options={view.emails.map((e) => ({ value: e.renderId, label: e.label }))}
        />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Choices legend="Subjects" values={email.subjects} picked={subjects} onChange={setSubjects} />
        <Choices legend="Preheaders" values={email.preheaders} picked={preheaders} onChange={setPreheaders} />
        <Choices
          legend="Inboxes"
          values={view.inboxes.map((i) => i.externalId)}
          labels={Object.fromEntries(view.inboxes.map((i) => [i.externalId, `${i.label} (${i.email})`]))}
          picked={inboxes}
          onChange={setInboxes}
          empty="No test inboxes yet."
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button loading={pending} startLoader type="button" variant="accent" size="sm" disabled={pending || count === 0 || why !== null} onClick={send}>
          {pending ? "Sending…" : "Send test"}
        </Button>
        <span className="bodySm" aria-live="polite">
          {sum}
          {view.workspace && <span className="text-tertiary"> · from {view.workspace}</span>}
        </span>
      </div>
      {why && !view.closed && <p className="bodyXs text-critical">{why}</p>}
      {result && (
        <Note tone={result.tone} role="status">
          {result.text}
        </Note>
      )}
    </div>
  );
}

function Choices({
  legend,
  values,
  labels,
  picked,
  onChange,
  empty,
}: {
  legend: string;
  values: string[];
  labels?: Record<string, string>;
  picked: string[];
  onChange: (next: string[]) => void;
  empty?: string;
}) {
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="label">{legend}</legend>
      {values.length === 0 && <p className="bodyXs text-tertiary">{empty}</p>}
      {values.map((v) => (
        <Checkbox
          key={v}
          checked={picked.includes(v)}
          onChange={(on) => onChange(on ? [...picked, v] : picked.filter((p) => p !== v))}
          label={<span className="bodySm [overflow-wrap:anywhere]">{labels?.[v] ?? (v || NO_PREHEADER)}</span>}
        />
      ))}
    </fieldset>
  );
}

const When = ({ at }: { at: string }) => (
  <time dateTime={at} suppressHydrationWarning>
    {new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
  </time>
);

function Run({ campaignId, run, view }: { campaignId: string; run: InboxTestRun; view: InboxTestView }) {
  const { bySubject, byPair } = tally(run.messages);
  return (
    <div className="rounded-sm border border-secondary p-3" aria-label={`Inbox test of ${run.emailLabel}`} role="group">
      <h3 className="bodySmMedium">
        {run.emailLabel} · <When at={run.at} /> · {run.sentBy} · {run.workspace}
        {!run.finished && <span className="text-warning"> · Still sending</span>}
      </h3>
      <Table size="sm" bordered className="mt-2" aria-label="Test emails">
        <TableHeader>
          <TableHead>Subject</TableHead>
          <TableHead>Preheader</TableHead>
          <TableHead>Inbox</TableHead>
          <TableHead>Braze</TableHead>
          <TableHead>Where it landed</TableHead>
        </TableHeader>
        <TableBody>
          {run.messages.map((m) => (
            <MessageRow key={m.id} message={m} />
          ))}
        </TableBody>
      </Table>
      <Tally title="By subject" rows={bySubject} campaignId={campaignId} run={run} view={view} />
      <Tally title="By subject and preheader" rows={byPair} />
    </div>
  );
}

const OUTCOME: Record<InboxTestMessage["state"], { text: string; tone: string }> = {
  queued: { text: "Waiting", tone: "text-tertiary" },
  sending: { text: "Sending", tone: "text-tertiary" },
  accepted: { text: "Accepted by Braze", tone: "text-success" },
  failed: { text: "Failed", tone: "text-critical" },
  unknown: { text: "Unknown", tone: "text-warning" },
};

function MessageRow({ message: m }: { message: InboxTestMessage }) {
  const router = useRouter();
  const [placement, setPlacement] = useState<Placement>(m.placement);
  const [note, setNote] = useState(m.note);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = placeable(m.state);

  const save = (next: { placement: Placement; note: string }) =>
    start(async () => {
      setStatus(null);
      try {
        const out = await recordPlacement(m.id, next);
        setStatus(out.ok ? "Saved" : out.message);
        if (out.ok) router.refresh();
      } catch (e) {
        setStatus(errorMessage(e));
      }
    });

  return (
    <TableRow>
      <TableCell className="bodyXs [overflow-wrap:anywhere]">{m.subject}</TableCell>
      <TableCell className="bodyXs [overflow-wrap:anywhere]">{m.preheader || NO_PREHEADER}</TableCell>
      <TableCell className="bodyXs whitespace-nowrap">{m.inbox}</TableCell>
      <TableCell className={`bodyXs ${OUTCOME[m.state].tone}`}>
        {OUTCOME[m.state].text}
        {m.reason && <span className="block text-tertiary">{m.reason}</span>}
      </TableCell>
      <TableCell className="min-w-56">
        {open ? (
          <div className="space-y-1">
            <SelectField
              aria-label={`Where it landed in ${m.inbox}`}
              value={placement}
              disabled={pending}
              onChange={(value) => {
                const next = value as Placement;
                setPlacement(next);
                save({ placement: next, note });
              }}
              options={PLACEMENTS.map((p) => ({ value: p, label: PLACEMENT_LABELS[p] }))}
            />
            <Input
              size="sm"
              aria-label={`Note for ${m.inbox}`}
              placeholder="Note"
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setStatus(null);
              }}
              onBlur={() => note !== m.note && save({ placement, note })}
              onKeyDown={(e) => e.key === "Enter" && note !== m.note && save({ placement, note })}
            />
            {(status || m.placedBy) && (
              <p className={`bodyXs ${status && status !== "Saved" ? "text-critical" : "text-tertiary"}`} role="status">
                {status ?? `Recorded by ${m.placedBy}`}
              </p>
            )}
          </div>
        ) : (
          <span className="bodyXs text-tertiary">{m.state === "failed" ? "Not sent" : "Not yet"}</span>
        )}
      </TableCell>
    </TableRow>
  );
}

function Tally({
  title,
  rows,
  campaignId,
  run,
  view,
}: {
  title: string;
  rows: TallyRow[];
  campaignId?: string;
  run?: InboxTestRun;
  view?: InboxTestView;
}) {
  const shown = PLACEMENTS.filter((p) => p !== "not_checked");
  return (
    <Table size="sm" bordered className="mt-3" aria-label={title}>
      <TableHeader>
        <TableHead>{title}</TableHead>
        {shown.map((p) => (
          <TableHead key={p}>{PLACEMENT_LABELS[p]}</TableHead>
        ))}
        <TableHead>Not checked</TableHead>
        <TableHead>Failed</TableHead>
        {run && <TableHead className="sr-only">Use</TableHead>}
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={`${r.subject}\n${r.preheader}`}>
            <TableCell className="bodyXs [overflow-wrap:anywhere]">
              {r.subject}
              {r.preheader !== null && <span className="block text-tertiary">{r.preheader || NO_PREHEADER}</span>}
            </TableCell>
            {shown.map((p) => (
              <TableCell key={p} className="bodyXs">
                {r.counts[p]}
              </TableCell>
            ))}
            <TableCell className="bodyXs">{r.counts.not_checked}</TableCell>
            <TableCell className="bodyXs">{r.failed}</TableCell>
            {run && view && campaignId && (
              <TableCell>
                <UseSubject campaignId={campaignId} run={run} view={view} subject={r.subject} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function UseSubject({ campaignId, run, view, subject }: { campaignId: string; run: InboxTestRun; view: InboxTestView; subject: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const plan = view.useSubject;
  if (view.chosen[run.contentItemId] === subject) return <span className="bodyXs text-success">In use</span>;

  const use = async () => {
    if (plan.kind === "refused") return;
    const what =
      plan.kind === "pick" ? "The subject changes in the copy." : "The copy editor gets a comment asking them to pick it, which holds the copy sign-off until it is resolved.";
    const ok = await confirm({
      title: `Use “${subject}”?`,
      body: plan.reopens
        ? `This reopens the copy and voids the copy sign-off. ${what} The emails then need a new assembly before upload or export.`
        : `${what} The emails then need a new assembly before upload or export.`,
      confirmLabel: plan.reopens ? "Reopen the copy and use it" : "Use this subject",
    });
    if (!ok) return;
    start(async () => {
      try {
        const out = await useTestedSubject(campaignId, run.contentItemId, subject);
        setMessage({ ok: out.ok, text: out.message });
        router.refresh();
      } catch (e) {
        setMessage({ ok: false, text: errorMessage(e) });
      }
    });
  };

  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="neutral"
        appearance="outline"
        size="sm"
        disabled={pending || plan.kind === "refused"}
        title={plan.kind === "refused" ? plan.reason : undefined}
        onClick={use}
      >
        Use this subject
      </Button>
      {message && (
        <p role="status" className={`bodyXs ${message.ok ? "text-success" : "text-critical"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
