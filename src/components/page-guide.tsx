"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { Button } from "@aurora-reactkit/components/button";
import { useState, useTransition } from "react";
import { Note } from "@/components/note";
import { SectionBody } from "@/components/rule-section";
import { SelectField } from "@/components/select-field";
import { errorMessage } from "@/lib/error-message";
import { NOT_READ, RULE_GUIDES } from "@/lib/rules/page-guide";
import { RULE_SECTIONS, SECTION_LABELS } from "@/lib/rules/team-rules";
import { checkKnowledgePage, type listPagesToCheck } from "@/server/actions/page-check";
import type { PageGap } from "@/server/rules/outline";
import type { PageReport, RuleCheck } from "@/server/rules/page-check";

const GAPS: { kind: PageGap["kind"]; label: string; advice: string }[] = [
  { kind: "empty", label: "Nothing under the heading", advice: "Fill it in, or remove it until there is content." },
  { kind: "link", label: "Only a link", advice: "The app never opens links, so it misses any rule kept behind one." },
  { kind: "picture", label: "Mostly pictures", advice: "The app can't read pictures. If one shows a rule, write it as text too." },
];

export function PageGuide({ listed }: { listed: Awaited<ReturnType<typeof listPagesToCheck>> }) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="headingSm">Page guide</h1>
        <p className="mt-1 bodySm text-tertiary">
          See what the app takes from a knowledge base page, and how to write one it can use. Nothing here changes a page or a rule.
        </p>
      </div>
      <CheckPage listed={listed} />
      <WhatIsRead />
    </div>
  );
}

function CheckPage({ listed }: { listed: Awaited<ReturnType<typeof listPagesToCheck>> }) {
  const [page, setPage] = useState(listed.ok ? (listed.pages[0]?.id ?? "") : "");
  const [report, setReport] = useState<PageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const check = () =>
    start(async () => {
      setError(null);
      setReport(null);
      try {
        const out = await checkKnowledgePage(page);
        if (out.ok) setReport(out.report);
        else setError(out.error);
      } catch (e) {
        setError(errorMessage(e));
      }
    });

  return (
    <section className="card space-y-4 p-5">
      <h2 className="bodyMdBold">Check a page</h2>
      {!listed.ok ? (
        <Note tone="warning">Pages can&apos;t be checked right now. {listed.error}</Note>
      ) : listed.pages.length === 0 ? (
        <p className="bodySm text-tertiary">There are no pages under the knowledge base page yet.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <label className="label" htmlFor="check-page">
              Page
            </label>
            <SelectField
              id="check-page"
              value={page}
              disabled={pending}
              onChange={(id) => {
                setPage(id);
                setReport(null);
                setError(null);
              }}
              options={listed.pages.map((p) => ({ value: p.id, label: p.title }))}
            />
          </div>
          <Button loading={pending} startLoader type="button" variant="accent" size="sm" disabled={pending || !page} onClick={check}>
            {pending ? "Checking…" : "Check this page"}
          </Button>
        </div>
      )}
      {pending && <p role="status" className="bodyXs text-tertiary">The AI is reading the page. This can take up to a minute.</p>}
      {error && <Note tone="critical" role="alert">{error}</Note>}
      {report && <Report report={report} />}
    </section>
  );
}

const ruleNeedsFix = (r: RuleCheck) => r.state === "blocked" || (r.state !== "absent" && r.missing !== null);

function Report({ report }: { report: PageReport }) {
  const read = report.rules.filter((r) => r.state !== "absent");
  const absent = report.rules.filter((r) => r.state === "absent");
  const fixes = report.rules.filter(ruleNeedsFix).length + (report.appliesTo ? 0 : 1);
  return (
    <div className="space-y-5 border-t border-secondary pt-4" role="region" aria-label={`Result for ${report.title}`}>
      <p className="bodySm">
        <span className="font-medium">{report.title}</span>
        {report.appliesTo && <span className="text-tertiary"> · for {report.appliesTo === "All products" ? "all products" : `${report.appliesTo} campaigns`}</span>}
      </p>

      <div className="space-y-2">
        <h3 className="bodySmBold">Rules read from this page</h3>
        {read.length === 0 && <p className="bodyXs text-tertiary">The app found no rule it can use on this page.</p>}
        {read.map((r) => (
          <div key={r.section} className="space-y-1 rounded-sm border border-secondary p-3">
            <div className="flex flex-wrap items-center gap-2 bodySmMedium">
              {SECTION_LABELS[r.section]} <RuleState state={r.state} />
            </div>
            <SectionBody section={r.section} value={report.shown[r.section]} />
            <p className="bodyXs text-tertiary">{RULE_GUIDES[r.section].where}</p>
          </div>
        ))}
        {absent.map((r) => (
          <p key={r.section} className="bodyXs text-tertiary">
            <span className="font-medium">{SECTION_LABELS[r.section]}:</span> not on this page. {r.state === "absent" && r.instead}
          </p>
        ))}
      </div>

      <div className="space-y-2">
        <h3 className="bodySmBold">To fix on the page</h3>
        {fixes === 0 && <p className="bodyXs text-success">Nothing found.</p>}
        <ul className="space-y-2">
          {!report.appliesTo && (
            <Fix what="Page title">
              The app has no product with the name in brackets. Check the spelling, use &quot;(General)&quot; for all products, or ask an admin to add the product.
            </Fix>
          )}
          {report.rules.flatMap((r) =>
            r.state === "blocked"
              ? [<Fix key={r.section} what={SECTION_LABELS[r.section]}>{r.problems.join(" ")}</Fix>]
              : r.state !== "absent" && r.missing
                ? [<Fix key={r.section} what={SECTION_LABELS[r.section]}>{r.missing}</Fix>]
                : [],
          )}
        </ul>
      </div>

      {report.gaps.length > 0 && (
        <div className="space-y-2">
          <h3 className="bodySmBold">Sections with little to read</h3>
          <ul className="space-y-1 bodyXs">
            {GAPS.map(({ kind, label, advice }) => {
              const headings = report.gaps.filter((g) => g.kind === kind).map((g) => g.heading);
              return (
                headings.length > 0 && (
                  <li key={kind}>
                    <span className="font-medium">{label}:</span> {headings.join(", ")}. <span className="text-tertiary">{advice}</span>
                  </li>
                )
              );
            })}
          </ul>
        </div>
      )}

      {report.notRead.length > 0 && (
        <div className="space-y-2">
          <h3 className="bodySmBold">Not used by the app</h3>
          <p className="bodyXs text-tertiary">Fine to keep for people. Changing it here changes nothing in the app.</p>
          <ul className="space-y-1 bodyXs">
            {report.notRead.map(({ id, headings }) => {
              const topic = NOT_READ.find((t) => t.id === id)!;
              return (
                <li key={id}>
                  <span className="font-medium">{topic.label}</span> <span className="text-tertiary">({headings.join(", ")})</span>. {topic.instead}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

const Fix = ({ what, children }: { what: string; children: React.ReactNode }) => (
  <li>
    <Note tone="warning">
      <span className="font-medium">{what}.</span> {children}
    </Note>
  </li>
);

function RuleState({ state }: { state: RuleCheck["state"] }) {
  if (state === "inUse")
    return (
      <Badge appearance="subtle" variant="success" size="sm">
        In use
      </Badge>
    );
  if (state === "waiting")
    return (
      <Badge appearance="subtle" variant="accent" size="sm">
        Read, not in use until an admin saves it in Settings
      </Badge>
    );
  return (
    <Badge appearance="subtle" variant="critical" size="sm">
      Can&apos;t be used yet
    </Badge>
  );
}

function WhatIsRead() {
  return (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="bodyMdBold">What the app reads from a page</h2>
        <p className="mt-1 bodyXs text-tertiary">Only these {RULE_SECTIONS.length} kinds of rule. The examples show the format; the values in them may not be your current rules.</p>
      </div>
      {RULE_SECTIONS.map((section) => {
        const guide = RULE_GUIDES[section];
        return (
          <details key={section} className="rounded-sm border border-secondary p-3">
            <summary className="cursor-pointer bodySmMedium">{SECTION_LABELS[section]}</summary>
            <div className="mt-2 space-y-3 bodySm">
              <p>{guide.how}</p>
              <p className="text-tertiary">{guide.where}</p>
              <div>
                <p className="bodyXsMedium">Write it like this</p>
                <pre className="mt-1 whitespace-pre-wrap break-words rounded-xs bg-primary p-3 bodyXs">{guide.example.join("\n")}</pre>
              </div>
              <div>
                <p className="bodyXsMedium">Avoid</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 bodyXs">
                  {guide.mistakes.map((m) => (
                    <li key={m.write}>
                      <span className="font-medium">{m.write}.</span> {m.because}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
        );
      })}
      <div>
        <h3 className="bodySmBold">Not read from pages</h3>
        <ul className="mt-2 space-y-1 bodyXs">
          {NOT_READ.map((t) => (
            <li key={t.id}>
              <span className="font-medium">{t.label}.</span> {t.instead}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
