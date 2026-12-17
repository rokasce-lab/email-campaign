"use client";

import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useMemo, useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { saveBrief } from "@/server/actions/campaigns";
import { briefGaps, type BriefGap, type BriefPayload } from "@/lib/schemas/brief";
import { proposeFacts } from "@/lib/brief-facts-extract";
import type { FactCandidate } from "@/lib/schemas/brief-proposal";
import {
  addLink,
  applyFactCandidate,
  manualRowsOf,
  removeLink,
  setLandingPage,
} from "@/lib/brief-builder";
import { LANDING_PAGE_KEY } from "@/lib/brief-keys";
import { BriefFactChips } from "@/components/brief-fact-chips";
import { BriefVariants } from "@/components/brief-variants";
import { BriefSends } from "@/components/brief-sends";
import { BriefPreview } from "@/components/brief-preview";
import { BriefReferences, type ReferenceImage } from "@/components/brief-references";


/**
 * The brief, shaped like the doc the retention team already fills.
 *
 * Five header rows, then the facts copy may quote, then what varies and when
 * it sends — as cards and sends, not axes and keys. The structural model the
 * generator needs is derived by lib/brief-builder.ts; the only thing a reader
 * types that used to be an identifier is a label.
 */
export function BriefForm({
  campaignId,
  initial,
  templates,
  disclaimers,
  readOnly,
  lockedKeys,
  references = [],
  canUploadReference = false,
}: {
  campaignId: string;
  initial: BriefPayload;
  templates: Array<{ key: string; name: string }>;
  disclaimers: Array<{ id: string; label: string; text: string }>;
  readOnly: boolean;
  /** Structural keys already written into content_items — frozen, never shown. */
  lockedKeys: { touchpoints: string[]; axisValues: Record<string, string[]> };
  /** Reference images already attached to the campaign (asset kind "reference"). */
  references?: ReferenceImage[];
  /** References can be added after the brief is frozen — they are context, not structure. */
  canUploadReference?: boolean;
}) {
  const [brief, setBrief] = useState<BriefPayload>(initial);
  const [manualRows, setManualRows] = useState<Set<string>>(() => manualRowsOf(initial));
  const [autoApplied, setAutoApplied] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [savedGaps, setSavedGaps] = useState<BriefGap[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const knownTemplateKeys = useMemo(() => templates.map((t) => t.key), [templates]);
  const gaps = useMemo(() => briefGaps(brief, { knownTemplateKeys }), [brief, knownTemplateKeys]);
  const missingIds = useMemo(() => new Set(gaps.map((g) => g.id)), [gaps]);
  const proposal = useMemo(() => proposeFacts(brief), [brief]);

  const update = (fn: (b: BriefPayload, keep: Set<string>) => BriefPayload) => {
    setBrief((b) => fn(b, manualRows));
    setDirty(true);
    setSavedGaps(null);
  };
  const set = <K extends keyof BriefPayload>(key: K, value: BriefPayload[K]) =>
    update((b) => ({ ...b, [key]: value }));
  const setFact = <K extends keyof BriefPayload["facts"]>(key: K, value: BriefPayload["facts"][K]) =>
    update((b) => ({ ...b, facts: { ...b.facts, [key]: value } }));

  // Suggested facts are applied once, the first time they appear. Turning one
  // off afterwards is remembered, so it is not re-added on the next keystroke.
  useEffect(() => {
    if (readOnly) return;
    const fresh = proposal.candidates.filter(
      (c) => c.defaultOn && !c.quotable && !autoApplied.has(c.id),
    );
    if (fresh.length === 0) return;
    setAutoApplied((s) => new Set([...s, ...fresh.map((c) => c.id)]));
    setBrief((b) => fresh.reduce((acc, c) => applyFactCandidate(acc, c, true), b));
    setDirty(true);
  }, [proposal, autoApplied, readOnly]);

  const toggleFact = (c: FactCandidate, on: boolean) => {
    setAutoApplied((s) => new Set([...s, c.id]));
    update((b) => applyFactCandidate(b, c, on));
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    try {
      const result = await saveBrief(campaignId, brief);
      setSavedGaps(result.gaps);
      setDirty(false);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  };

  const scrollTo = (anchor: string) =>
    document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "center" });

  const landing = brief.facts.urls.find((u) => u.key === LANDING_PAGE_KEY);
  const otherLinks = brief.facts.urls.filter((u) => u.key !== LANDING_PAGE_KEY);
  const urlOptions = brief.facts.urls.map((u) => ({
    key: u.key,
    label: u.label || (u.key === LANDING_PAGE_KEY ? "Landing page" : u.key),
  }));
  const shownGaps = savedGaps ?? gaps;

  const text = (
    key: keyof BriefPayload & string,
    label: string,
    opts: { hint?: string; rows?: number; required?: boolean; placeholder?: string } = {},
  ) => {
    const invalid = opts.required && missingIds.has(key);
    const id = `field-${key}`;
    const warn = invalid ? "border-l-4 border-l-warning" : "";
    const shared = {
      id,
      disabled: readOnly,
      value: String(brief[key] ?? ""),
      placeholder: opts.placeholder,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        set(key, e.target.value as never),
    };
    return (
      <div className="space-y-1">
        <label className="label" htmlFor={id}>
          {label}
          {opts.required && <span className="ml-0.5 text-warning">*</span>}
        </label>
        {opts.hint && <p className="bodyXs text-tertiary">{opts.hint}</p>}
        {(opts.rows ?? 1) > 1 ? (
          <Textarea size="sm" wrapperClassName={warn} {...shared} />
        ) : (
          <Input size="sm" wrapperClassName={warn} {...shared} />
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* 1 — the brief, as the doc has it -------------------------------- */}
      <section className="card space-y-4 p-5">
        <div>
          <h2 className="bodyMdBold">The brief</h2>
          <p className="mt-1 bodyXs text-tertiary">
            The same rows as the doc. The main topic goes to the writer word for word.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {text("campaignName", "Campaign name", { required: true })}
          {text("promotedAction", "Promoted action / service / product", {
            required: true,
            placeholder: "Your subscription ends in X days — renew early.",
          })}
          {text("mainTg", "Target group", {
            required: true,
            hint: "“Main TG” in the doc.",
            placeholder: "Long-term WEB users without auto-payments enabled",
          })}
          {text("valueForTg", "Value for the target group", {
            required: true,
            hint: "One line: what's in it for them. The opening sentence is written from this.",
          })}
        </div>
        {text("mainMessage", "Main topic of an email", {
          required: true,
          rows: 8,
          hint: "Exactly as you would write it in the doc: how many emails, what each variant means, the agreed angles, anything that must not be said. Sent to the writer verbatim.",
        })}
        {text("contextForAi", "Other elements to mention", {
          rows: 6,
          hint: "Prices, links, rules, partner notes. Nothing here is quoted by itself — tick what copy may quote below. Internal links (Figma, Docs, Sheets) belong here and can never reach a customer.",
        })}
        <BriefFactChips candidates={proposal.candidates} readOnly={readOnly} onToggle={toggleFact} />
      </section>

      {/* 2 — facts copy may quote ---------------------------------------- */}
      <section id="section-facts" className="card space-y-4 border-accent bg-accent-subtle/40 p-5">
        <div>
          <h2 className="bodyMdBold">Facts copy may quote</h2>
          <p className="mt-1 bodyXs text-tertiary">
            The only values copy may use. Every number, price and code in the
            finished copy is checked against this list; anything missing here is
            blocked before approval.
          </p>
        </div>

        <div className="space-y-1">
          <label className="label" htmlFor="field-landing">
            Landing page (main link)<span className="ml-0.5 text-warning">*</span>
          </label>
          <Input
            id="field-landing"
            size="sm"
            wrapperClassName={missingIds.has("landing") ? "border-l-4 border-l-warning" : undefined}
            disabled={readOnly}
            placeholder="https://my.nordaccount.com/plans/…"
            value={landing?.url ?? ""}
            onChange={(e) => update((b) => setLandingPage(b, e.target.value))}
          />
          <p className="bodyXs text-tertiary">
            Where every CTA points unless a send says otherwise. Braze-templated URLs are fine.
          </p>
        </div>

        {otherLinks.length > 0 && (
          <div className="space-y-2">
            <span className="label">Other links</span>
            {otherLinks.map((u) => (
              <div key={u.key} className="flex flex-wrap gap-2">
                <Input
                  size="sm" wrapperClassName="w-44"
                  disabled={readOnly}
                  value={u.label}
                  placeholder="What it is"
                  onChange={(e) =>
                    setFact("urls", brief.facts.urls.map((x) => (x.key === u.key ? { ...x, label: e.target.value } : x)))
                  }
                />
                <Input
                  size="sm" wrapperClassName="flex-1"
                  disabled={readOnly}
                  value={u.url}
                  onChange={(e) =>
                    setFact("urls", brief.facts.urls.map((x) => (x.key === u.key ? { ...x, url: e.target.value } : x)))
                  }
                />
                {!readOnly && (
                  <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={() => update((b) => removeLink(b, u.key))}>
                    Remove
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {!readOnly && (
          <Button
            type="button"
            variant="neutral" appearance="outline" size="sm"
            onClick={() => update((b) => addLink(b, `Link ${otherLinks.length + 2}`, ""))}
          >
            + Another link
          </Button>
        )}

        <div className="grid gap-4 md:grid-cols-4">
          <div className="space-y-1">
            <label className="label" htmlFor="field-priceMonthly">
              Price / month
              {missingIds.has("priceMonthly") && <span className="ml-0.5 text-warning">*</span>}
            </label>
            <Input id="field-priceMonthly" size="sm" disabled={readOnly} value={brief.facts.priceMonthly}
              placeholder="$4.89/month" onChange={(e) => setFact("priceMonthly", e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="label">Total price</label>
            <Input size="sm" disabled={readOnly} value={brief.facts.priceTotal}
              placeholder="$117.36" onChange={(e) => setFact("priceTotal", e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="label">Coupon code</label>
            <Input size="sm" inputClassName="font-mono" disabled={readOnly} value={brief.facts.couponCode}
              placeholder="Most campaigns have none" onChange={(e) => setFact("couponCode", e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="label">Product name</label>
            <Input size="sm" disabled={readOnly} value={brief.facts.productName}
              placeholder="Blank for a NordVPN plan" onChange={(e) => setFact("productName", e.target.value)} />
          </div>
        </div>
        {brief.axes.some((a) => a.preset === "verticals") && (
          <p className="bodyXs text-tertiary">
            Verticals with their own prices: set those on the vertical cards below. A price here is the campaign default.
          </p>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1" id="field-disclaimer">
            <label className="label">Disclaimer</label>
            <SelectField
              disabled={readOnly}
              value={brief.facts.disclaimerIds[0] ?? ""}
              onChange={(value) => {
                const id = value;
                update((b) => ({
                  ...b,
                  facts: { ...b.facts, disclaimerIds: id ? [id] : [] },
                  touchpoints: b.touchpoints.map((t) =>
                    !t.disclaimerId || t.disclaimerId === b.facts.disclaimerIds[0] ? { ...t, disclaimerId: id || null } : t,
                  ),
                }));
              }}
              options={[
                { value: "", label: "None" },
                ...disclaimers.map((d) => ({ value: d.id, label: d.label })),
              ]}
            />
            {brief.facts.disclaimerIds[0] && (
              <p className="rounded-sm bg-secondary p-2 bodyXs text-tertiary">
                {disclaimers.find((d) => d.id === brief.facts.disclaimerIds[0])?.text}
              </p>
            )}
            <p className="bodyXs text-tertiary">
              From the approved library — legal wording is never typed here.
            </p>
          </div>

          <div className="space-y-2">
            <span className="label">Other quotable values</span>
            {brief.facts.extra.map((e, i) => (
              <div key={i} className="flex gap-2">
                <Input size="sm" wrapperClassName="w-36" disabled={readOnly} value={e.label} placeholder="Plan term"
                  onChange={(ev) => setFact("extra", brief.facts.extra.map((x, j) => (j === i ? { ...x, label: ev.target.value } : x)))} />
                <Input size="sm" wrapperClassName="flex-1" disabled={readOnly} value={e.value} placeholder="2-year"
                  onChange={(ev) => setFact("extra", brief.facts.extra.map((x, j) => (j === i ? { ...x, value: ev.target.value } : x)))} />
                {!readOnly && (
                  <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={() => setFact("extra", brief.facts.extra.filter((_, j) => j !== i))}>
                    ✕
                  </Button>
                )}
              </div>
            ))}
            {!readOnly && (
              <Button type="button" variant="neutral" appearance="outline" size="sm"
                onClick={() => setFact("extra", [...brief.facts.extra, { label: "", value: "" }])}>
                + Add a value
              </Button>
            )}
            <p className="bodyXs text-tertiary">
              Anything else the copy must be able to say: a plan term, a server count, a feature number.
            </p>
          </div>
        </div>

        <details className="bodySm">
          <summary className="cursor-pointer bodyXs text-tertiary">More: offer window, VAT note</summary>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div className="space-y-1">
              <label className="label">Offer window (days)</label>
              <Input size="sm" disabled={readOnly} value={brief.facts.offerWindowDays.join(", ")} placeholder="5, 3, 1"
                onChange={(e) =>
                  setFact(
                    "offerWindowDays",
                    e.target.value.split(",").map((n) => Number(n.trim())).filter((n) => Number.isFinite(n) && n > 0),
                  )
                } />
              <p className="bodyXs text-tertiary">
                Only when the offer itself counts down (main / reminder 1 / reminder 2). Leave blank when the deal runs for the whole period.
              </p>
            </div>
            <div className="space-y-1">
              <label className="label">VAT note</label>
              <Input size="sm" disabled={readOnly} value={brief.facts.vatNote} placeholder="VAT may apply"
                onChange={(e) => setFact("vatNote", e.target.value)} />
            </div>
          </div>
        </details>
      </section>

      {/* 3 — variants ---------------------------------------------------- */}
      <BriefVariants
        brief={brief}
        readOnly={readOnly}
        lockedKeys={lockedKeys}
        update={update}
        manualRows={manualRows}
        markManual={(id) => setManualRows((s) => new Set([...s, id]))}
      />

      {/* 4 — sends ------------------------------------------------------- */}
      <BriefSends
        brief={brief}
        readOnly={readOnly}
        lockedKeys={lockedKeys}
        templates={templates}
        disclaimers={disclaimers}
        urlOptions={urlOptions}
        update={update}
      />

      {/* 5 — the consequence -------------------------------------------- */}
      <BriefPreview brief={brief} />

      {/* 6 — the visual ------------------------------------------------- */}
      <section id="section-visual" className="card space-y-4 p-5">
        <div>
          <h2 className="bodyMdBold">Visual direction</h2>
          <p className="mt-1 bodyXs text-tertiary">
            For the designer now, and for image generation when it is switched on.
            The copy on the visual is written with this in mind.
          </p>
        </div>
        {text("visualDirection", "What the visual should show", {
          rows: 3,
          placeholder:
            "A family at home with the HeyPolo app on a phone in the foreground; brand blue background; no stock-photo smiles.",
        })}
        <BriefReferences
          campaignId={campaignId}
          references={references}
          canUpload={canUploadReference}
        />
      </section>

      {/* advanced -------------------------------------------------------- */}
      <details className="card p-5">
        <summary className="cursor-pointer bodySmBold">Advanced</summary>
        <div className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            {text("timing", "Timing", { hint: "Any special time of week or day, and why." })}
            {text("desiredOutcome", "Desired outcome after the email")}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {text("headerDirection", "Header direction", { hint: "Steering, not copy: “lead with the loyalty framing”." })}
            {text("ctaDirection", "CTA direction")}
          </div>
          {text("bodyDirection", "Body direction", { rows: 2 })}
          <div className="grid gap-4 md:grid-cols-2">
            {text("endingDirection", "Ending direction")}
            {text("copyOnVisual", "Copy on visual (campaign-wide)", { hint: "Six words maximum. Leave blank to let the writer draft it." })}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {text("sender", "Sender")}
            <div className="space-y-1">
              <label className="label">Kind</label>
              <SelectField
                disabled={readOnly}
                value={brief.kind}
                onChange={(value) => set("kind", value as BriefPayload["kind"])}
                options={[
                  { value: "marketing", label: "Marketing" },
                  { value: "transactional", label: "Transactional" },
                ]}
              />
            </div>
          </div>
        </div>
      </details>

      {/* footer ---------------------------------------------------------- */}
      {!readOnly && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-secondary bg-secondary/95 p-4 backdrop-blur">
          <Button loading={pending} startLoader
            type="button"
            onClick={() => start(async () => { await save(); })}
            disabled={pending}
            variant="accent" appearance={dirty ? "fill" : "outline"} size="sm"
          >
            {pending ? "Saving…" : dirty ? "Save brief" : "Saved"}
          </Button>

          {shownGaps.length > 0 ? (
            <span className="bodySm text-warning">
              Still needed:{" "}
              {shownGaps.map((g, i) => (
                <span key={g.id}>
                  {i > 0 && " · "}
                  <button type="button" className="underline" onClick={() => scrollTo(g.anchor)}>
                    {g.label}
                  </button>
                </span>
              ))}
            </span>
          ) : (
            <span className="bodySm text-success">
              The brief is complete. Press “Continue to visuals” at the top of the page to move on.
            </span>
          )}

          {error && <span role="alert" className="basis-full bodySm text-critical">{error}</span>}
        </div>
      )}
    </div>
  );
}
