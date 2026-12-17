"use client";

import { SelectField } from "@/components/select-field";
import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { REASON_LABELS } from "@/lib/schemas/comment";
import { REASON_CODES } from "@/lib/schemas/copy";
import { ruleNoiseReport } from "@/server/actions/rule-reports";
import type { ReasonRow, RuleNoiseRow } from "@/server/rules/reports";

const PERIODS = [
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
];

const th = "border-b border-secondary px-2 py-1 text-left bodyXsMedium";
const td = "border-b border-secondary px-2 py-1";
const num = `${td} text-right tabular-nums`;

/**
 * How often each rule fired per product over a period, and how often it was
 * set aside. A rule that fires on most campaigns and is mostly dismissed or
 * overridden is one to loosen under Rule states, or to say better on the page.
 */
export function RuleNoiseReport({ initial, initialDays }: { initial: RuleNoiseRow[]; initialDays: number }) {
  const [days, setDays] = useState(String(initialDays));
  const [rows, setRows] = useState(initial);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">How often each rule fires</h2>
      <p className="mb-4 mt-1 bodyXs text-tertiary">
        Per product: the copy items each rule fired on in the period, at any level, and on how many campaigns; how often its
        warning was dismissed, its blocking finding overridden, or it was marked as not applying to a campaign; and the items
        whose copy was signed off with its warning still showing and not dismissed. Warnings were not dismissed in the app
        before dismissals were recorded, so for those periods the last figure is the one to read. A rule that fires often and
        is mostly set aside is worth a look under Rule states.
      </p>
      <label className="mb-4 flex items-center gap-2 bodyXs">
        Period
        <SelectField
          className="w-auto"
          value={days}
          disabled={pending}
          onChange={(value) => {
            setDays(value);
            start(async () => {
              setError(null);
              try {
                setRows(await ruleNoiseReport(Number(value)));
              } catch (e) {
                setError(errorMessage(e));
              }
            });
          }}
          options={PERIODS}
        />
      </label>
      {error && (
        <p role="alert" className="mb-2 bodyXs text-critical">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="bodyXs text-tertiary">No rule fired, and none was set aside, in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className={`w-full bodyXs ${pending ? "opacity-60" : ""}`}>
            <thead>
              <tr>
                <th className={th}>Product</th>
                <th className={th}>Rule</th>
                <th className={`${th} text-right`}>Fired on</th>
                <th className={`${th} text-right`}>Campaigns</th>
                <th className={`${th} text-right`}>Dismissed</th>
                <th className={`${th} text-right`}>Overridden</th>
                <th className={`${th} text-right`}>Skipped</th>
                <th className={`${th} text-right`}>Still showing at sign-off</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.productId}-${r.rule}`}>
                  <td className={td}>{r.product}</td>
                  <td className={td}>{r.label}</td>
                  <td className={num}>{r.fired}</td>
                  <td className={num}>{r.campaigns}</td>
                  <td className={num}>{r.dismissed}</td>
                  <td className={num}>{r.overridden}</td>
                  <td className={num}>{r.skipped}</td>
                  <td className={num}>{r.signedOffPast}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * What reviewers comment on, per product per month, by reason code: a reason
 * that keeps coming back for a product points at its voice or examples page.
 */
export function ReviewReasonSummary({ rows }: { rows: ReasonRow[] }) {
  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">What reviewers comment on</h2>
      <p className="mb-4 mt-1 bodyXs text-tertiary">
        Review comments over the last twelve months, per product and month, by the reason the reviewer picked. A comment
        written without one, as every comment was for a time before the picker, is counted as Other.
      </p>
      {rows.length === 0 ? (
        <p className="bodyXs text-tertiary">No review comments in the last twelve months.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full bodyXs">
            <thead>
              <tr>
                <th className={th}>Product</th>
                <th className={th}>Month</th>
                {REASON_CODES.map((c) => (
                  <th key={c} className={`${th} text-right`}>
                    {REASON_LABELS[c]}
                  </th>
                ))}
                <th className={`${th} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.productId}-${r.month}`}>
                  <td className={td}>{r.product}</td>
                  <td className={td}>{r.month}</td>
                  {REASON_CODES.map((c) => (
                    <td key={c} className={num}>
                      {r.counts[c]}
                    </td>
                  ))}
                  <td className={num}>{r.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
