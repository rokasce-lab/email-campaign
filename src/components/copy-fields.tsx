"use client";

import { RadioGroup, RadioGroupItem } from "@aurora-reactkit/components/radio-group";
import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { createContext, useContext, useId, useState } from "react";
import type { CopyField, CopyPayload } from "@/lib/schemas/copy";

/**
 * Lets a field offer "Comment" beside its label. The editor provides it when
 * the reader may comment; a field finds its own path by identity, so no call
 * site has to spell one out.
 */
export const FieldCommentContext = createContext<{
  pathOf: (field: CopyField) => string | undefined;
  comment: (path: string) => void;
} | null>(null);

/** How a `derivedFrom` path reads in the UI. */
const DERIVED_LABEL: Record<string, string> = {
  header: "header",
  preheader: "pre-header",
  "cta.label": "CTA",
  "body.offerLine": "offer line",
  "subjectOptions.0": "subject",
  "subjectOptions.1": "subject (option 2)",
  "subjectOptions.2": "subject (option 3)",
};

const newField = (): CopyField => ({
  text: "",
  source: "human",
  status: "draft",
  locked: false,
  lastEditedBy: null,
  derivedFrom: null,
});

/** A menu choice, never a stored value: it only points the writer to the library. */
const OTHER_DISCLAIMER = "__other";

export function EmailFields({
  payload,
  change,
  urlOptions,
  disclaimers,
  canEdit,
}: {
  payload: Extract<CopyPayload, { channel: "email" }>;
  change: (u: (d: CopyPayload) => void) => void;
  urlOptions: Array<{ key: string; label: string }>;
  disclaimers: Array<{ id: string; label: string }>;
  canEdit: boolean;
}) {
  const [askedForOther, setAskedForOther] = useState(false);
  const edit = (fn: (d: Extract<CopyPayload, { channel: "email" }>) => void) =>
    change((d) => {
      if (d.channel === "email") fn(d);
    });

  return (
    <>
      <div className="space-y-2" role="group" aria-label="Subject options">
        <p className="label">Subject options</p>
        <RadioGroup
          aria-label="Subject to send with"
          value={String(payload.subjectChosen)}
          onChange={(picked) => edit((d) => { d.subjectChosen = Number(picked); })}
          className="w-full gap-2"
        >
        {payload.subjectOptions.map((opt, i) => (
          <div key={i} className="flex items-center gap-2">
            <RadioGroupItem
              value={String(i)}
              disabled={!canEdit}
              title="Use this subject"
              aria-label={`Use subject option ${i + 1}`}
              label={null}
            />
            <Input
              size="sm"
              disabled={!canEdit}
              value={opt.text}
              aria-label={`Subject option ${i + 1}`}
              onChange={(e) => edit((d) => { d.subjectOptions[i].text = e.target.value; })}
            />
            <span className="w-10 text-right bodyXs tabular-nums text-tertiary" aria-hidden>
              {opt.text.length}
            </span>
          </div>
        ))}
        </RadioGroup>
        {canEdit && payload.subjectOptions.length < 3 && (
          <Button
            type="button"
            variant="neutral" appearance="outline" size="sm"
            onClick={() =>
              edit((d) => {
                d.subjectOptions.push(newField());
              })
            }
          >
            Add option
          </Button>
        )}
      </div>

      <FieldInput label="Pre-header" field={payload.preheader} canEdit={canEdit} showCount
        onChange={(t) => edit((d) => { d.preheader.text = t; })} />
      <FieldInput label="Header" field={payload.header} canEdit={canEdit}
        onChange={(t) => edit((d) => { d.header.text = t; })} />
      <FieldInput label="Opening" field={payload.body.opening} rows={2} canEdit={canEdit}
        onChange={(t) => edit((d) => { d.body.opening.text = t; })} />

      <ListEditor
        label="Body paragraphs"
        items={payload.body.paragraphs}
        canEdit={canEdit}
        onChangeText={(i, t) => edit((d) => { d.body.paragraphs[i].text = t; })}
        onAdd={() => edit((d) => { d.body.paragraphs.push(newField()); })}
        onRemove={(i) => edit((d) => { d.body.paragraphs.splice(i, 1); })}
      />

      <div className="@container space-y-2" role="group" aria-label="Bullets">
        <p className="label">Bullets (max 4)</p>
        {payload.body.bullets.map((b, i) => (
          <div key={i} className="flex items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-2 @xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <Input size="sm" disabled={!canEdit} value={b.lead.text} placeholder="Lead"
                aria-label={`Bullet ${i + 1} lead`} title={b.lead.text}
                onChange={(e) => edit((d) => { d.body.bullets[i].lead.text = e.target.value; })} />
              <Input size="sm" disabled={!canEdit} value={b.text.text} placeholder="Text"
                aria-label={`Bullet ${i + 1} text`} title={b.text.text}
                onChange={(e) => edit((d) => { d.body.bullets[i].text.text = e.target.value; })} />
            </div>
            {canEdit && (
              <Button type="button" variant="neutral" appearance="outline" size="sm" aria-label={`Remove bullet ${i + 1}`} title="Remove this bullet"
                onClick={() => edit((d) => { d.body.bullets.splice(i, 1); })}>
                &times;
              </Button>
            )}
          </div>
        ))}
        {canEdit && payload.body.bullets.length < 4 && (
          <Button type="button" variant="neutral" appearance="outline" size="sm"
            onClick={() => edit((d) => { d.body.bullets.push({ lead: newField(), text: newField() }); })}>
            Add bullet
          </Button>
        )}
      </div>

      <FieldInput label="Offer line" field={payload.body.offerLine} rows={2} canEdit={canEdit}
        onChange={(t) => edit((d) => { d.body.offerLine.text = t; })} />
      <FieldInput label="Closing" field={payload.body.closing} rows={2} canEdit={canEdit}
        onChange={(t) => edit((d) => { d.body.closing.text = t; })} />
      <FieldInput label="Signature" field={payload.body.signature} rows={2} canEdit={canEdit}
        onChange={(t) => edit((d) => { d.body.signature.text = t; })} />

      <div className="grid gap-4 md:grid-cols-2">
        <FieldInput label="CTA label" field={payload.cta.label} canEdit={canEdit}
          onChange={(t) => edit((d) => { d.cta.label.text = t; })} />
        <UrlRefSelect
          value={payload.cta.urlRef}
          urlOptions={urlOptions}
          canEdit={canEdit}
          onChange={(k) => edit((d) => { d.cta.urlRef = k; })}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label className="label" htmlFor="copy-disclaimer">Disclaimer</label>
          <SelectField
            id="copy-disclaimer"
            disabled={!canEdit}
            value={payload.disclaimerId ?? ""}
            onChange={(value) => {
              const picked = value;
              setAskedForOther(picked === OTHER_DISCLAIMER);
              if (picked !== OTHER_DISCLAIMER) edit((d) => { d.disclaimerId = picked || null; });
            }}
            options={[
              { value: "", label: "None" },
              ...disclaimers.map((d) => ({ value: d.id, label: d.label })),
              { value: OTHER_DISCLAIMER, label: "Other…" },
            ]}
          />
          {askedForOther && (
            <p role="status" className="bodyXs text-tertiary">
              Legal wording is not typed here. Ask an admin to add it in{" "}
              <a className="underline" href="/admin#email" target="_blank" rel="noreferrer">Admin → Email output → Disclaimer library</a>
              ; once added, it appears in this list. The disclaimer above is unchanged.
            </p>
          )}
        </div>
        <FieldInput label="Copy on visual (max 6 words)" field={payload.copyOnVisual} canEdit={canEdit}
          onChange={(t) => edit((d) => { d.copyOnVisual.text = t; })} />
      </div>
    </>
  );
}

/**
 * Every non-email block. Push and slide-up are a field or two; modal and
 * content card share the modal's rows (title, body, bullets, offer line, the
 * brief's extra text, CTA). Before this, three of the five block kinds had no
 * editor at all — the card rendered a heading and a Save button that could
 * never enable, so the item could never be approved.
 */
export function NotificationFields({
  payload,
  change,
  urlOptions,
  canEdit,
  titleLimit,
  bodyLimit,
}: {
  payload: CopyPayload;
  change: (u: (d: CopyPayload) => void) => void;
  urlOptions: Array<{ key: string; label: string }>;
  canEdit: boolean;
  titleLimit: number | null;
  bodyLimit: number | null;
}) {
  if (payload.channel === "push" || payload.channel === "mini_inapp") {
    return (
      <>
        <FieldInput label="Title" field={payload.title} canEdit={canEdit} limit={titleLimit}
          onChange={(t) => change((d) => { if (d.channel === "push" || d.channel === "mini_inapp") d.title.text = t; })} />
        <FieldInput label="Body" field={payload.body} rows={2} canEdit={canEdit} limit={bodyLimit}
          hint="One sentence, ending with a period or an exclamation mark."
          onChange={(t) => change((d) => { if (d.channel === "push" || d.channel === "mini_inapp") d.body.text = t; })} />
      </>
    );
  }

  if (payload.channel === "ucp_banner") {
    return (
      <>
        <FieldInput label="Header" field={payload.title} canEdit={canEdit} limit={titleLimit}
          onChange={(t) => change((d) => { if (d.channel === "ucp_banner") d.title.text = t; })} />
        <FieldInput label="Body message" field={payload.body} rows={2} canEdit={canEdit} limit={bodyLimit}
          onChange={(t) => change((d) => { if (d.channel === "ucp_banner") d.body.text = t; })} />
      </>
    );
  }

  if (payload.channel === "slide_up") {
    return (
      <>
        <FieldInput label="Body" field={payload.body} rows={2} canEdit={canEdit} limit={bodyLimit}
          onChange={(t) => change((d) => { if (d.channel === "slide_up") d.body.text = t; })} />
        <UrlRefSelect
          value={payload.cta.urlRef}
          urlOptions={urlOptions}
          canEdit={canEdit}
          onChange={(k) => change((d) => { if (d.channel === "slide_up") d.cta.urlRef = k; })}
        />
      </>
    );
  }

  if (payload.channel === "modal" || payload.channel === "content_card") {
    const edit = (
      fn: (d: Extract<CopyPayload, { channel: "modal" | "content_card" }>) => void,
    ) =>
      change((d) => {
        if (d.channel === "modal" || d.channel === "content_card") fn(d);
      });
    return (
      <>
        <FieldInput label="Title" field={payload.title} canEdit={canEdit} limit={titleLimit}
          onChange={(t) => edit((d) => { d.title.text = t; })} />
        <ListEditor label="Body" items={payload.bodyParagraphs} canEdit={canEdit}
          onChangeText={(i, t) => edit((d) => { d.bodyParagraphs[i].text = t; })}
          onAdd={() => edit((d) => { d.bodyParagraphs.push(newField()); })}
          onRemove={(i) => edit((d) => { d.bodyParagraphs.splice(i, 1); })} />
        <ListEditor label="Bullets" items={payload.bullets} canEdit={canEdit} rows={1} addLabel="Add bullet"
          onChangeText={(i, t) => edit((d) => { d.bullets[i].text = t; })}
          onAdd={() => edit((d) => { d.bullets.push(newField()); })}
          onRemove={(i) => edit((d) => { d.bullets.splice(i, 1); })} />
        <FieldInput label="Offer line" field={payload.offerLine} rows={2} canEdit={canEdit}
          onChange={(t) => edit((d) => { d.offerLine.text = t; })} />
        <FieldInput label="Extra text" field={payload.extraText} rows={2} canEdit={canEdit}
          hint="Supplied by the brief; usually blank."
          onChange={(t) => edit((d) => { d.extraText.text = t; })} />
        <div className="grid gap-4 md:grid-cols-2">
          <FieldInput label="CTA label" field={payload.cta.label} canEdit={canEdit}
            onChange={(t) => edit((d) => { d.cta.label.text = t; })} />
          <UrlRefSelect
            value={payload.cta.urlRef}
            urlOptions={urlOptions}
            canEdit={canEdit}
            onChange={(k) => edit((d) => { d.cta.urlRef = k; })}
          />
        </div>
      </>
    );
  }

  // maxi_inapp: legacy rows written before the touchpoint model. Editable so
  // nothing is stranded, never created anew.
  if (payload.channel === "maxi_inapp") {
    return (
      <>
        <FieldInput label="Title" field={payload.title} canEdit={canEdit}
          onChange={(t) => change((d) => { if (d.channel === "maxi_inapp") d.title.text = t; })} />
        <FieldInput label="Offer line" field={payload.offerLine} rows={2} canEdit={canEdit}
          onChange={(t) => change((d) => { if (d.channel === "maxi_inapp") d.offerLine.text = t; })} />
        <FieldInput label="CTA" field={payload.cta.label} canEdit={canEdit}
          onChange={(t) => change((d) => { if (d.channel === "maxi_inapp") d.cta.label.text = t; })} />
        <FieldInput label="Reminder slide-up" field={payload.slideUp} rows={2} canEdit={canEdit}
          onChange={(t) => change((d) => { if (d.channel === "maxi_inapp") d.slideUp.text = t; })} />
      </>
    );
  }

  return null;
}

/** The CTA's link, chosen from the brief's fact sheet — never typed. */
function UrlRefSelect({
  value,
  urlOptions,
  canEdit,
  onChange,
}: {
  value: string;
  urlOptions: Array<{ key: string; label: string }>;
  canEdit: boolean;
  onChange: (key: string) => void;
}) {
  const id = useId();
  const known = urlOptions.some((u) => u.key === value);
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={id}>Link</label>
      <SelectField
        id={id}
        disabled={!canEdit}
        value={value}
        onChange={(value) => onChange(value)}
        options={[
          ...(!known ? [{ value: value, label: value === "url_primary" ? "Landing page" : value }] : []),
          ...urlOptions.map((u) => ({ value: u.key, label: u.label })),
        ]}
      />
      <p className="bodyXs text-tertiary">
        From the brief&rsquo;s fact sheet.
      </p>
    </div>
  );
}

function FieldInput({
  label,
  field,
  onChange,
  rows = 1,
  canEdit,
  showCount,
  limit,
  hint,
}: {
  label: string;
  field: CopyField;
  onChange: (text: string) => void;
  rows?: number;
  canEdit: boolean;
  showCount?: boolean;
  /** Declared character limit; shown as n/limit and amber when over. Warns, never blocks. */
  limit?: number | null;
  hint?: string;
}) {
  const id = useId();
  const commenting = useContext(FieldCommentContext);
  const path = commenting?.pathOf(field);
  const over = limit != null && field.text.length > limit;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <label className="label" htmlFor={id}>{label}</label>
        <span className="flex items-center gap-2 body2xs text-tertiary">
          {commenting && path && (
            <button
              type="button"
              className="rounded-xs px-1 font-medium hover:bg-accent-subtle hover:text-accent"
              title={`Comment on ${label.toLowerCase()}`}
              onClick={() => commenting.comment(path)}
            >
              Comment
            </button>
          )}
          {field.locked && <span title="Locked — an AI revision cannot overwrite this">locked</span>}
          {/*
            A derived field says where it came from, because that is what makes
            it safe to leave alone: it follows the email until someone edits it,
            and editing it is how you opt out.
          */}
          {field.source === "derived" && field.derivedFrom ? (
            <Badge
              appearance="subtle" variant="accent" size="sm"
              title={`Prefilled from the email's ${DERIVED_LABEL[field.derivedFrom] ?? field.derivedFrom} — edit to override`}
            >
              from {DERIVED_LABEL[field.derivedFrom] ?? field.derivedFrom}
            </Badge>
          ) : (
            field.source !== "human" && <span>{field.source}</span>
          )}
          {(showCount || limit != null) && (
            <span
              className={`tabular-nums ${over ? "font-medium text-warning" : ""}`}
              title={over ? `Over the ${limit}-character limit` : undefined}
            >
              {field.text.length}
              {limit != null ? `/${limit}` : ""}
            </span>
          )}
        </span>
      </div>
      {hint && <p id={`${id}-hint`} className="bodyXs text-tertiary">{hint}</p>}
      {rows > 1 ? (
        <Textarea id={id} size="sm" disabled={!canEdit} value={field.text}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} size="sm" disabled={!canEdit} value={field.text}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
}

function ListEditor({
  label,
  items,
  canEdit,
  onChangeText,
  onAdd,
  onRemove,
  addLabel = "Add paragraph",
  rows = 2,
}: {
  label: string;
  items: CopyField[];
  canEdit: boolean;
  onChangeText: (i: number, text: string) => void;
  onAdd: () => void;
  onRemove: (i: number) => void;
  addLabel?: string;
  rows?: number;
}) {
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      <p className="label">{label}</p>
      {items.map((f, i) => (
        <div key={i} className="flex items-start gap-2">
          <Textarea size="sm" disabled={!canEdit} value={f.text}
            aria-label={`${label} ${i + 1}`}
            onChange={(e) => onChangeText(i, e.target.value)} />
          {canEdit && (
            <Button type="button" variant="neutral" appearance="outline" size="sm" aria-label={`Remove ${label.toLowerCase()} ${i + 1}`} title="Remove"
              onClick={() => onRemove(i)}>
              &times;
            </Button>
          )}
        </div>
      ))}
      {canEdit && (
        <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onAdd}>
          {addLabel}
        </Button>
      )}
    </div>
  );
}
