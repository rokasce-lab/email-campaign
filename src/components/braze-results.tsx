"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { Button } from "@aurora-reactkit/components/button";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { percent, type ChannelStats } from "@/lib/braze-results";
import { refreshBrazeResults } from "@/server/actions/braze-results";
import type { ResultsView } from "@/server/braze/results";

/**
 * The linked Canvas's numbers as last read from Braze, under the reporting
 * link: the totals, then each variant and step behind a disclosure. Refresh
 * reads them again now; the schedule does the same every few hours once the
 * Canvas is launched. A read that fails leaves these numbers and their date.
 */

type Note = { tone: "ok" | "warn" | "fail"; lines: string[] };
const TONE = { ok: "text-success", warn: "text-warning", fail: "text-critical" };

const When = ({ at }: { at: string }) => (
  <time dateTime={at} suppressHydrationWarning>
    {new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
  </time>
);

const count = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : n.toLocaleString());
/** Unique where Braze gave it, as the totals are. */
const opensOf = (s: ChannelStats) => s.unique_opens ?? s.opens ?? s.direct_opens ?? null;
const clicksOf = (s: ChannelStats) => s.unique_clicks ?? s.clicks ?? s.total_clicks ?? null;

export function BrazeResults({ campaignId, results }: { campaignId: string; results: ResultsView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<Note | null>(null);
  const latest = results.latest;
  const h = latest?.headline;

  const refresh = () =>
    start(async () => {
      setNote(null);
      try {
        const out = await refreshBrazeResults(campaignId);
        setNote(
          out.ok
            ? { tone: "ok", lines: [`Read from ${out.workspace}: ${count(out.headline.entries)} entries, ${count(out.headline.conversions)} conversions.`] }
            : {
                tone: out.reason === "failed" ? "fail" : "warn",
                lines: [`${out.message}${latest ? " The numbers below are from the last read." : ""}`],
              },
        );
        router.refresh();
      } catch (e) {
        setNote({ tone: "fail", lines: [errorMessage(e)] });
      }
    });

  return (
    <div className="mt-4 border-t border-secondary pt-3 bodySm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-24 shrink-0 font-medium">Results</span>
        <span className="min-w-0 flex-1 bodyXs text-tertiary [overflow-wrap:anywhere]">
          {latest ? (
            <>
              {latest.summary.canvasName} in {latest.workspace}, read <When at={latest.readAt} />
              {results.reads > 1 ? ` (${results.reads} reads kept)` : ""}.
            </>
          ) : results.linked ? (
            "Not read yet. Results appear once the Canvas is launched and people have entered it."
          ) : (
            "Link the campaign's Canvas to read how it performed."
          )}
        </span>
        {results.linked && (
          <Button loading={pending} startLoader
            type="button"
            variant="neutral" appearance="outline" size="sm"
            disabled={pending}
            onClick={refresh}
          >
            {pending ? "Reading…" : "Refresh results"}
          </Button>
        )}
      </div>

      {note && (
        <ul role="status" className={`mt-1.5 space-y-0.5 bodyXs [overflow-wrap:anywhere] ${TONE[note.tone]}`}>
          {note.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}

      {latest && h && (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 bodyXs sm:grid-cols-4">
            <Figure label="Entries" value={count(h.entries)} />
            <Figure label="Conversions" value={count(h.conversions)} rate={percent(h.conversionRate)} />
            <Figure label="Sent, all channels" value={count(h.sent)} />
            <Figure label="Emails delivered" value={count(h.delivered)} />
            <Figure label="Email opens" value={count(h.opens)} rate={percent(h.openRate)} />
            <Figure label="Email clicks" value={count(h.clicks)} rate={percent(h.clickRate)} />
            <Figure label="Unsubscribes" value={count(h.unsubscribes)} />
          </dl>
          {h.leader && (
            <p className="mt-2 bodyXs">
              Leading variant: <span className="font-medium">{h.leader.name}</span>, {percent(h.leader.rate)} of its entries
              converted. Braze names no winner here: this compares the counts and is not a significance test.
            </p>
          )}
          <p className="mt-1 bodyXs text-tertiary">
            From <When at={latest.summary.from} /> to <When at={latest.summary.to} />. Rates are per entry for conversions and per
            delivered email for opens and clicks.
            {latest.summary.windows > 1 &&
              ` Braze gives 14 days at a time, so these add up ${latest.summary.windows} parts: someone who opened in two parts counts in both.`}
          </p>

          {(latest.summary.variants.length > 0 || latest.summary.steps.length > 0) && (
            <details className="mt-2 bodyXs">
              <summary className="cursor-pointer text-tertiary">By variant and step</summary>
              {latest.summary.variants.length > 0 && (
                <Table size="sm" bordered className="mt-2" aria-label="Results by variant">
                  <TableHeader>
                    <TableHead>Variant</TableHead>
                    <TableHead>Entries</TableHead>
                    <TableHead>Conversions</TableHead>
                    <TableHead>Rate</TableHead>
                  </TableHeader>
                  <TableBody>
                    {latest.summary.variants.map((v) => (
                      <TableRow key={v.id}>
                        <TableCell className="bodyXs">{v.name}</TableCell>
                        <TableCell className="bodyXs tabular-nums">{count(v.entries)}</TableCell>
                        <TableCell className="bodyXs tabular-nums">{count(v.conversions)}</TableCell>
                        <TableCell className="bodyXs tabular-nums">{percent(v.entries ? v.conversions / v.entries : null)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {latest.summary.steps.length > 0 && (
                <Table size="sm" bordered className="mt-2" aria-label="Results by step">
                  <TableHeader>
                    <TableHead>Step</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>Sent</TableHead>
                    <TableHead>Delivered</TableHead>
                    <TableHead>Opens</TableHead>
                    <TableHead>Clicks</TableHead>
                    <TableHead>Unsubscribes</TableHead>
                  </TableHeader>
                  <TableBody>
                    {latest.summary.steps.flatMap((s) => {
                      // A step with no message (a delay, a split) still shows, with no counts.
                      const channels: Array<[string, ChannelStats]> = Object.entries(s.messages);
                      return (channels.length ? channels : [["—", {}] as [string, ChannelStats]]).map(([channel, stats]) => (
                        <TableRow key={`${s.id}-${channel}`}>
                          <TableCell className="bodyXs">{s.name}</TableCell>
                          <TableCell className="bodyXs">{channel.replace(/_/g, " ")}</TableCell>
                          <TableCell className="bodyXs tabular-nums">{count(stats.sent)}</TableCell>
                          <TableCell className="bodyXs tabular-nums">{count(stats.delivered)}</TableCell>
                          <TableCell className="bodyXs tabular-nums">{count(opensOf(stats))}</TableCell>
                          <TableCell className="bodyXs tabular-nums">{count(clicksOf(stats))}</TableCell>
                          <TableCell className="bodyXs tabular-nums">{count(stats.unsubscribes)}</TableCell>
                        </TableRow>
                      ));
                    })}
                  </TableBody>
                </Table>
              )}
            </details>
          )}
        </>
      )}
    </div>
  );
}

function Figure({ label, value, rate }: { label: string; value: string; rate?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-tertiary">{label}</dt>
      <dd className="bodySmMedium tabular-nums">
        {value}
        {rate && rate !== "—" && <span className="ml-1.5 bodyXs text-tertiary">{rate}</span>}
      </dd>
    </div>
  );
}
