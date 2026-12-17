"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Badge } from "@aurora-reactkit/components/badge";
import { Note } from "@/components/note";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/dialog";
import { Tabs } from "@/components/tabs";
import { errorMessage } from "@/lib/error-message";
import {
  HUB_SECTIONS,
  SECTION_LABELS,
  campaignNameFor,
  dealSummary,
  typeSummary,
  type HubSection,
  type KnowledgeHub,
} from "@/lib/knowledge/hub";
import { optionLabel } from "@/lib/spec/labels";
import {
  BADGES,
  CHANNEL_LABELS,
  DISCLAIMERS,
  EMAIL_TEMPLATES,
  MESSAGE_TYPES,
  OFFER_DURATIONS,
  SENDERS,
  SPEC_CHANNELS,
} from "@/lib/spec/schema";
import { resetKnowledgeHub, saveKnowledgeHub, syncKnowledgeHub } from "@/server/actions/knowledge";
import type { SyncReport } from "@/server/knowledge/sync";

/**
 * DEMO. The knowledge hub: what a campaign is built from, kept once. The left
 * tabs are exact things people pick; the last two are guidance for whoever
 * writes. Each list says where its entries are used.
 */

type Option = { value: string; label: string };
type Field =
  | { key: string; label: string; kind: "text"; mono?: boolean; wide?: boolean; hint?: string }
  | { key: string; label: string; kind: "area"; hint?: string }
  | { key: string; label: string; kind: "select"; options: Option[] }
  | { key: string; label: string; kind: "many"; options: Option[] };
type Row = { id: string; name: string } & Record<string, unknown>;

const options = (values: readonly string[]): Option[] => [{ value: "", label: "Not set" }, ...values.map((v) => ({ value: v, label: optionLabel(v) }))];

export type HubReadOnly = {
  voiceCharter: string;
  limits: Array<{ channel: string; title: number | null; body: number | null }>;
  disclaimers: number;
  examples: number;
  /** Whether pages are read from Confluence, or from the examples that ship with the app. */
  confluence: { connected: boolean; error: string | null };
};

export function KnowledgeHubEditor({
  initial,
  canEdit,
  existing,
}: {
  initial: KnowledgeHub;
  canEdit: boolean;
  /** What the app already keeps elsewhere, shown here so the hub is the one place to look. */
  existing: HubReadOnly;
}) {
  const [hub, setHub] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [report, setReport] = useState<SyncReport | null>(null);
  const confirm = useConfirm();
  /** A section with a page is edited on that page: here it is read. */
  const fromPage = (section: HubSection) => Boolean(hub.sources[section]?.page.trim()) && existing.confluence.connected;
  const editable = (section: HubSection) => canEdit && !fromPage(section);
  const pageNote = (section: HubSection) => {
    const source = hub.sources[section];
    return fromPage(section) ? `Kept on the Confluence page${source?.title ? ` "${source.title}"` : ""}. Change it there; it is read from the Sources tab.` : null;
  };
  const read = () =>
    start(async () => {
      try {
        const out = await syncKnowledgeHub();
        setHub(out.hub);
        setReport(out.report);
        setDirty(false);
        setNote(null);
      } catch (e) {
        setNote({ ok: false, text: errorMessage(e) });
      }
    });

  const change = (next: KnowledgeHub) => {
    setHub(next);
    setDirty(true);
    setNote(null);
  };
  const list =
    <K extends "deals" | "audiences" | "types" | "angles">(key: K) =>
    (rows: Row[]) =>
      change({ ...hub, [key]: rows } as KnowledgeHub);

  const save = () =>
    start(async () => {
      try {
        setHub(await saveKnowledgeHub(hub));
        setDirty(false);
        setNote({ ok: true, text: "Saved. Campaign details picks from this now." });
      } catch (e) {
        setNote({ ok: false, text: errorMessage(e) });
      }
    });
  const reset = async () => {
    if (!(await confirm({ title: "Put the examples back?", body: "Everything changed in the hub is replaced by the examples the demo ships with.", confirmLabel: "Put the examples back", tone: "danger" })))
      return;
    start(async () => {
      try {
        setHub(await resetKnowledgeHub());
        setReport(null);
        setDirty(false);
        setNote({ ok: true, text: "The examples are back." });
      } catch (e) {
        setNote({ ok: false, text: errorMessage(e) });
      }
    });
  };

  const dealOptions: Option[] = [{ value: "", label: "No deal" }, ...hub.deals.map((d) => ({ value: d.id, label: d.name }))];
  const audienceOptions: Option[] = [{ value: "", label: "No audience" }, ...hub.audiences.map((a) => ({ value: a.id, label: a.name }))];
  const usedBy = (key: "dealId" | "audienceId", id: string) => hub.types.filter((t) => t[key] === id).map((t) => t.name);

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="flex items-center gap-2 headingSm">
            Knowledge hub
            <Badge appearance="subtle" variant="warning" size="sm">Demo</Badge>
          </h1>
          <p className="mt-0.5 bodyXs text-tertiary">
            What a campaign is built from, kept once. Change a price or a block here and every campaign type that uses it picks it up.
          </p>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            {note && <span role="status" className={`bodyXs ${note.ok ? "text-success" : "text-critical"}`}>{note.text}</span>}
            {dirty && !note && <span className="bodyXs text-warning">Unsaved changes</span>}
            <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending} onClick={reset}>
              Put the examples back
            </Button>
            <Button loading={pending} startLoader type="button" variant="accent" size="sm" disabled={pending || !dirty} onClick={save}>
              {pending ? "Saving…" : "Save the hub"}
            </Button>
          </div>
        ) : (
          <span className="bodyXs text-tertiary">The requester and the copy editor keep the hub. You can read it.</span>
        )}
      </div>

      <Tabs
        label="Knowledge hub"
        syncHash
        tabs={[
          {
            id: "deals",
            label: "Deals",
            badge: hub.deals.length,
            badgeTone: "muted",
            content: (
              <Records
                kind="Exact"
                about="A deal is picked, never retyped: its prices, DP wording, Braze block and variables travel together. Used by Pick the deal, and by every campaign type that names it."
                noun="deal"
                rows={hub.deals}
                onChange={list("deals")}
                canEdit={editable("deals")}
                pageNote={pageNote("deals")}
                summary={(d) => dealSummary(d as never)}
                usedBy={(d) => usedBy("dealId", d.id)}
                blank={{ liquidLink: "link_currency" }}
                fields={[
                  { key: "name", label: "Name", kind: "text" },
                  { key: "planName", label: "Plan name", kind: "text" },
                  { key: "priceMonthly", label: "Monthly price", kind: "text" },
                  { key: "priceTotal", label: "Total price", kind: "text" },
                  { key: "percent", label: "Percent", kind: "text" },
                  { key: "couponCode", label: "Coupon code", kind: "text", mono: true },
                  { key: "dpText", label: "DP text", kind: "text", wide: true, hint: "What DP users read in place of the prices. Empty means no DP version." },
                  { key: "contentBlockName", label: "Braze content block", kind: "text", mono: true },
                  { key: "liquidPriceMonthly", label: "Monthly price variable", kind: "text", mono: true },
                  { key: "liquidPriceTotal", label: "Total price variable", kind: "text", mono: true },
                  { key: "liquidLink", label: "CTA link variable", kind: "text", mono: true },
                ]}
              />
            ),
          },
          {
            id: "audiences",
            label: "Audiences",
            badge: hub.audiences.length,
            badgeTone: "muted",
            content: (
              <Records
                kind="Exact"
                about="Who a campaign is for, described once in the words the copy is written from. Used by every campaign type that names it."
                noun="audience"
                rows={hub.audiences}
                onChange={list("audiences")}
                canEdit={editable("audiences")}
                pageNote={pageNote("audiences")}
                summary={(a) => String(a.description)}
                usedBy={(a) => usedBy("audienceId", a.id)}
                fields={[
                  { key: "name", label: "Name", kind: "text" },
                  { key: "code", label: "Code in campaign names", kind: "text", mono: true, hint: "The last part of a name, as in Renewal_EarlyRenewal-26Q4_LT." },
                  { key: "description", label: "Description (becomes Main TG)", kind: "area" },
                ]}
              />
            ),
          },
          {
            id: "types",
            label: "Campaign types",
            badge: hub.types.length,
            badgeTone: "muted",
            content: (
              <Records
                kind="Exact"
                about="What a kind of campaign always looks like: its name, audience, deal, template, length and channels. Used by Campaign type, where one pick fills most of the form."
                noun="campaign type"
                rows={hub.types}
                onChange={list("types")}
                canEdit={editable("types")}
                pageNote={pageNote("types")}
                summary={(t) => [campaignNameFor(hub, t as never, "27Q1"), typeSummary(hub, t as never)].filter(Boolean).join(" · ")}
                blank={{ channels: ["email"] }}
                fields={[
                  { key: "name", label: "Name", kind: "text" },
                  { key: "nameWorkflow", label: "Name, first part", kind: "text", mono: true, hint: "The workflow, as in Renewal." },
                  { key: "nameTopic", label: "Name, second part", kind: "text", mono: true, hint: "The topic, as in EarlyRenewal. The quarter and the audience's code are added." },
                  { key: "promotedAction", label: "Promoted action", kind: "text", wide: true },
                  { key: "audienceId", label: "Audience", kind: "select", options: audienceOptions },
                  { key: "dealId", label: "Deal", kind: "select", options: dealOptions },
                  { key: "offerDuration", label: "Offer length", kind: "select", options: options(OFFER_DURATIONS) },
                  { key: "template", label: "Email template", kind: "select", options: options(EMAIL_TEMPLATES) },
                  { key: "badge", label: "Badge", kind: "select", options: options(BADGES) },
                  { key: "disclaimer", label: "Disclaimer", kind: "select", options: options(DISCLAIMERS) },
                  { key: "messageType", label: "Message type", kind: "select", options: options(MESSAGE_TYPES) },
                  { key: "sender", label: "Sender", kind: "select", options: options(SENDERS) },
                  { key: "channels", label: "Channels", kind: "many", options: SPEC_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] })) },
                  { key: "ctaUrl", label: "CTA URL", kind: "text", wide: true },
                  { key: "imageLocation", label: "Image location in the template", kind: "text", wide: true },
                  { key: "otherElements", label: "Other elements to mention", kind: "area" },
                ]}
              />
            ),
          },
          {
            id: "rules",
            label: "Blocks and limits",
            content: (
              <div className="space-y-4">
                <section className="card space-y-4 p-5">
                  <Heading kind="Exact" title="Content blocks" about="Which Braze block goes with each offer length, and the footer. A campaign type gets these from its offer length, so nobody types a block name." />
                  {pageNote("blocks") && <p className="bodyXs text-tertiary">{pageNote("blocks")}</p>}
                  <div className="grid gap-4 md:grid-cols-3">
                    {(
                      [
                        ["five_days", "Offer ends block, 5 days"],
                        ["three_days", "Offer ends block, 3 days"],
                        ["footer", "Footer block"],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key}>
                        <label className="label" htmlFor={`hub-block-${key}`}>
                          {label}
                        </label>
                        <Input
                          id={`hub-block-${key}`}
                          size="sm" inputClassName="font-mono"
                          value={hub.blocks[key]}
                          disabled={!editable("blocks")}
                          onChange={(e) => change({ ...hub, blocks: { ...hub.blocks, [key]: e.target.value } })}
                        />
                      </div>
                    ))}
                  </div>
                </section>
                <section className="card space-y-3 p-5">
                  <Heading kind="Exact" title="Character limits" about="Already enforced by the app when copy is saved. Shown here so the hub is the one place to look; a blank limit is set per campaign." />
                  <Table size="sm" bordered className="max-w-md" aria-label="Character limits">
                    <TableHeader>
                      <TableHead>Channel</TableHead>
                      <TableHead>Title</TableHead>
                      <TableHead>Body</TableHead>
                    </TableHeader>
                    <TableBody>
                      {existing.limits.map((l) => (
                        <TableRow key={l.channel}>
                          <TableCell>{l.channel}</TableCell>
                          <TableCell>{l.title ?? <span className="text-tertiary">per campaign</span>}</TableCell>
                          <TableCell>{l.body ?? <span className="text-tertiary">per campaign</span>}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </section>
              </div>
            ),
          },
          {
            id: "angles",
            label: "Angles",
            badge: hub.angles.length,
            badgeTone: "muted",
            content: (
              <Records
                kind="Guidance"
                about="Ways to tell an offer. Used by Pick an angle, which writes the main topic from the one chosen. {plan} and {action} are filled in from the campaign."
                noun="angle"
                rows={hub.angles}
                onChange={list("angles")}
                canEdit={editable("angles")}
                pageNote={pageNote("angles")}
                summary={(a) => String(a.pitch)}
                fields={[
                  { key: "name", label: "Name", kind: "text" },
                  { key: "pitch", label: "One line for the person choosing", kind: "text", wide: true },
                  { key: "topic", label: "Main topic it writes", kind: "area" },
                  { key: "elements", label: "Other elements it adds", kind: "area" },
                ]}
              />
            ),
          },
          {
            id: "guidance",
            label: "Guidance",
            content: (
              <div className="space-y-4">
                <section className="card space-y-4 p-5">
                  <Heading kind="Guidance" title="Notes for whoever writes" about="Prose, not picks. In this demo these are kept and shown; the real hub would hand them to the AI with every draft and image." />
                  {(
                    [
                      ["style", "Style notes"],
                      ["visuals", "Visual notes"],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key}>
                      <label className="label" htmlFor={`hub-guidance-${key}`}>
                        {label}
                      </label>
                      <Textarea
                        id={`hub-guidance-${key}`}
                        size="sm" wrapperClassName="min-h-40"
                        value={hub.guidance[key]}
                        disabled={!editable(key)}
                        onChange={(e) => change({ ...hub, guidance: { ...hub.guidance, [key]: e.target.value } })}
                      />
                    </div>
                  ))}
                  {(pageNote("style") || pageNote("visuals")) && <p className="bodyXs text-tertiary">{pageNote("style") ?? pageNote("visuals")}</p>}
                </section>
                <section className="card space-y-3 p-5">
                  <Heading kind="Guidance" title="Already kept elsewhere in the app" about="The AI reads these today. They would move here." />
                  <dl className="space-y-3 bodySm">
                    <div>
                      <dt className="label">Voice charter</dt>
                      <dd className="mt-1 whitespace-pre-wrap bodySm">{existing.voiceCharter || <span className="text-tertiary">Not written yet.</span>}</dd>
                    </div>
                    <div className="flex flex-wrap gap-x-8 gap-y-2">
                      <div>
                        <dt className="label">Example campaigns the AI learns from</dt>
                        <dd className="mt-1">{existing.examples}</dd>
                      </div>
                      <div>
                        <dt className="label">Disclaimers</dt>
                        <dd className="mt-1">{existing.disclaimers}</dd>
                      </div>
                    </div>
                  </dl>
                </section>
              </div>
            ),
          },
          {
            id: "sources",
            label: "Sources",
            badge: HUB_SECTIONS.filter((s) => hub.sources[s]?.error).length,
            badgeTone: "fail",
            content: (
              <section className="card space-y-4 p-5">
                <div>
                  <h2 className="bodyMdBold">Where each part is kept</h2>
                  <p className="mt-1 bodyXs text-tertiary">
                    The team writes in Confluence; the app reads each page and keeps its own copy. A page that cannot be reached, or that the
                    app cannot use, changes nothing here: campaigns go on being filled from the last good copy, and the reason is shown below.
                  </p>
                  <p className={`mt-2 bodyXs ${existing.confluence.error ? "text-critical" : "text-tertiary"}`}>
                    {existing.confluence.error ??
                      (existing.confluence.connected
                        ? "Confluence is connected. A part with a page is read from it on a schedule and when you ask; a part without one is kept by hand here."
                        : "Confluence is not connected, so reading uses the example pages that ship with the app. They show how each page should be written.")}
                  </p>
                </div>
                <div>
                  <Table size="sm" bordered aria-label="Where each part is read from">
                    <TableHeader>
                      <TableHead>Part</TableHead>
                      <TableHead>Confluence page</TableHead>
                      <TableHead>Last read</TableHead>
                      <TableHead>How to write it</TableHead>
                    </TableHeader>
                    <TableBody>
                      {HUB_SECTIONS.map((section) => {
                        const source = hub.sources[section];
                        return (
                          <TableRow key={section}>
                            <TableCell className="bodySmMedium">{SECTION_LABELS[section]}</TableCell>
                            <TableCell>
                              <label className="sr-only" htmlFor={`hub-source-${section}`}>
                                Confluence page for {SECTION_LABELS[section]}
                              </label>
                              <Input
                                id={`hub-source-${section}`}
                                size="sm" wrapperClassName="min-w-44" inputClassName="font-mono bodyXs"
                                placeholder="Page id or address"
                                value={source?.page ?? ""}
                                disabled={!canEdit}
                                onChange={(e) =>
                                  change({
                                    ...hub,
                                    sources: {
                                      ...hub.sources,
                                      [section]: { title: "", version: null, syncedAt: null, error: null, ...source, page: e.target.value },
                                    },
                                  })
                                }
                              />
                            </TableCell>
                            <TableCell className="bodyXs">
                              {source?.syncedAt ? (
                                <span>
                                  <time dateTime={source.syncedAt} suppressHydrationWarning>
                                    {new Date(source.syncedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                                  </time>
                                  {source.title && `, ${source.title}`}
                                  {source.version !== null && `, version ${source.version}`}
                                </span>
                              ) : (
                                <span className="text-tertiary">Not read yet</span>
                              )}
                              {source?.error && (
                                <span className="mt-1 block text-critical">Kept the last good copy. {source.error}</span>
                              )}
                            </TableCell>
                            <TableCell className="bodyXs">
                              <a className="text-accent underline" href={`/knowledge/example/${section}`} target="_blank" rel="noopener">
                                See the example page
                              </a>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-3">
                    <Button loading={pending} startLoader type="button" variant="accent" appearance="outline" size="sm" disabled={pending || dirty} onClick={read}>
                      {pending ? "Reading…" : "Read the pages now"}
                    </Button>
                    {dirty && <span className="bodyXs text-tertiary">Save the hub first, so the pages you set are the ones read.</span>}
                  </div>
                )}
                {report && (
                  <ul role="status" className="space-y-1 rounded-sm bg-primary p-3 bodyXs">
                    <li className="font-medium">Read from {report.from === "confluence" ? "Confluence" : "the example pages"}:</li>
                    {report.lines.map((l) => (
                      <li
                        key={l.section}
                        className={l.outcome === "kept" ? "text-critical" : l.outcome === "updated" ? "text-success" : "text-tertiary"}
                      >
                        {l.label}: {l.outcome === "kept" ? "kept the last good copy. " : l.outcome === "updated" ? "updated. " : l.outcome === "skipped" ? "not read. " : "no change. "}
                        {l.detail}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}

function Heading({ kind, title, about }: { kind: "Exact" | "Guidance"; title: string; about: string }) {
  return (
    <div>
      <h2 className="flex items-center gap-2 bodyMdBold">
        {title}
        <Badge appearance="subtle" variant="accent" size="sm">{kind}</Badge>
      </h2>
      <p className="mt-1 bodyXs text-tertiary">{about}</p>
    </div>
  );
}

/** A list of entries, each a line that opens into its fields. */
function Records({
  kind,
  about,
  noun,
  rows,
  fields,
  onChange,
  canEdit,
  summary,
  usedBy,
  blank = {},
  pageNote = null,
}: {
  kind: "Exact" | "Guidance";
  about: string;
  noun: string;
  rows: Row[];
  fields: Field[];
  onChange: (rows: Row[]) => void;
  canEdit: boolean;
  summary: (row: Row) => string;
  /** Names of the entries elsewhere that point at this one; it cannot be removed while any do. */
  usedBy?: (row: Row) => string[];
  blank?: Record<string, unknown>;
  /** Set when the list is read from a page and is not edited here. */
  pageNote?: string | null;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const confirm = useConfirm();
  const title = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}s`;
  const set = (id: string, key: string, value: unknown) => onChange(rows.map((r) => (r.id === id ? { ...r, [key]: value } : r)));
  const add = () => {
    const id = `${noun.replace(/\s+/g, "_")}_${Math.random().toString(36).slice(2, 8)}`;
    const empty = Object.fromEntries(fields.map((f) => [f.key, f.kind === "many" ? [] : ""]));
    onChange([...rows, { ...empty, ...blank, id, name: "" } as Row]);
    setOpen(id);
  };
  const remove = async (row: Row) => {
    if (!(await confirm({ title: `Remove the ${noun} “${row.name || "unnamed"}”?`, body: "It disappears from the lists people pick from once the hub is saved.", confirmLabel: "Remove", tone: "danger" }))) return;
    onChange(rows.filter((r) => r.id !== row.id));
  };

  return (
    <section className="card p-5">
      <div className="flex items-start justify-between gap-4 max-sm:flex-wrap">
        <div className="min-w-0 flex-1">
          <Heading kind={kind} title={title} about={about} />
        </div>
        {canEdit && (
          <Button type="button" variant="accent" appearance="outline" size="sm" className="shrink-0" onClick={add}>
            Add a {noun}
          </Button>
        )}
      </div>
      {pageNote && <Note tone="accent" className="mt-3">{pageNote}</Note>}
      {rows.length === 0 && <p className="mt-4 bodySm text-tertiary">None yet.</p>}
      <ul className="mt-4 divide-y divide-secondary border-y border-secondary">
        {rows.map((row) => {
          const isOpen = open === row.id;
          const users = usedBy?.(row) ?? [];
          return (
            <li key={row.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : row.id)}
                className="flex w-full items-baseline gap-3 py-2.5 text-left hover:bg-primary"
              >
                <span aria-hidden className="w-3 bodyXs text-tertiary">{isOpen ? "▾" : "▸"}</span>
                <span className="w-56 shrink-0 bodySmMedium max-sm:w-auto">{row.name || <span className="italic text-tertiary">Unnamed</span>}</span>
                <span className="min-w-0 flex-1 truncate bodyXs text-tertiary">{summary(row)}</span>
                {users.length > 0 && (
                  <span className="shrink-0 bodyXs text-tertiary max-md:hidden">used by {users.join(", ")}</span>
                )}
              </button>
              {isOpen && (
                <div className="space-y-4 pb-4 pl-6">
                  <div className="grid gap-4 md:grid-cols-3">
                    {fields.map((f) => {
                      const id = `hub-${row.id}-${f.key}`;
                      const wide = f.kind === "area" || f.kind === "many" || (f.kind === "text" && f.wide);
                      return (
                        <div key={f.key} className={wide ? "md:col-span-3" : ""}>
                          {f.kind === "many" ? (
                            <fieldset>
                              <legend className="label">{f.label}</legend>
                              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
                                {f.options.map((o) => {
                                  const picked = (row[f.key] as string[]) ?? [];
                                  return (
                                    <Checkbox
                                        key={o.value}
                                        checked={picked.includes(o.value)}
                                        disabled={!canEdit}
                                        onChange={() =>
                                          set(row.id, f.key, picked.includes(o.value) ? picked.filter((v) => v !== o.value) : f.options.map((x) => x.value).filter((v) => v === o.value || picked.includes(v)))
                                        }
                                        label={<span className="bodySm">{o.label}</span>}
                                      />
                                  );
                                })}
                              </div>
                            </fieldset>
                          ) : (
                            <>
                              <label className="label" htmlFor={id}>
                                {f.label}
                              </label>
                              {f.kind === "select" ? (
                                <SelectField
                                  id={id}
                                  value={String(row[f.key] ?? "")}
                                  disabled={!canEdit}
                                  onChange={(value) => set(row.id, f.key, value)}
                                  options={f.options.map((o) => ({ value: o.value, label: o.label }))}
                                />
                              ) : f.kind === "area" ? (
                                <Textarea id={id} size="sm" wrapperClassName="min-h-20" value={String(row[f.key] ?? "")} disabled={!canEdit} onChange={(e) => set(row.id, f.key, e.target.value)} />
                              ) : (
                                <Input
                                  id={id}
                                  size="sm"
                                  inputClassName={f.mono ? "font-mono" : undefined}
                                  value={String(row[f.key] ?? "")}
                                  disabled={!canEdit}
                                  onChange={(e) => set(row.id, f.key, e.target.value)}
                                />
                              )}
                              {"hint" in f && f.hint && <p className="mt-1 bodyXs text-tertiary">{f.hint}</p>}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={users.length > 0} onClick={() => remove(row)}>
                        Remove this {noun}
                      </Button>
                      {users.length > 0 && (
                        <span className="bodyXs text-tertiary">
                          In use by {users.join(", ")}. Point {users.length === 1 ? "it" : "them"} at another {noun} first.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
