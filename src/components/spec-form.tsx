"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Note } from "@/components/note";
import { Button } from "@aurora-reactkit/components/button";
import { useMemo, useState, useTransition } from "react";
import { rulesFor, type TeamRules } from "@/lib/rules/team-rules";
import { errorMessage } from "@/lib/error-message";
import { saveDetails } from "@/server/actions/campaigns";
import { useConfirm } from "@/components/dialog";
import {
  BADGES,
  CHANNEL_LABELS,
  DISCLAIMERS,
  MARKETING_KINDS,
  MESSAGE_TYPES,
  NO_BADGE,
  OFFER_DURATIONS,
  SENDERS,
  SPEC_CHANNELS,
  type CampaignDetails,
  type CampaignSpec,
  type Channel,
} from "@/lib/spec/schema";
import {
  checkCampaignName,
  describeSendPlan,
  detailsGaps,
  FIELD_LABELS,
  hasDp,
  hasNoPricing,
  PRICE_VARIABLE_FIELDS,
  type Gap,
} from "@/lib/spec/rules";
import { DealPlanPicker, useDealLookup } from "@/components/deal-plan-picker";
import { JiraEpicPanel } from "@/components/jira-epic-panel";
import { pickPlan } from "@/lib/deal-block";
import { unsetNote } from "@/lib/deal-block";
import {
  IMAGE_PLACEMENTS,
  IMAGE_PLACEMENT_HINTS,
  IMAGE_PLACEMENT_LABELS,
  TEXT_STYLES,
  TEXT_STYLE_HINTS,
  TEXT_STYLE_LABELS,
} from "@/lib/email-layout";
import { BlockField, ChoiceField, NeedTag, TextField, fieldId, focusField, type Need } from "@/components/spec-fields";
import type { BlockList } from "@/lib/braze-blocks";
import { useUnsavedForm } from "@/components/use-unsaved-form";
import type { SaveResult } from "@/lib/unsaved-forms";
import { FillModes, type PastCampaign } from "@/components/fill-modes";
import { GapList } from "@/components/gap-list";
import { LinksField } from "@/components/spec-links-field";
import { applyFill, type FillPatch } from "@/lib/spec/demo-fill";
import { KIT_INFO, unavailableNote, type TemplateKitId } from "@/lib/template-kits";
import { defaultBadgeOf } from "@/lib/spec/badge";
import { optionLabel } from "@/lib/spec/labels";
import type { KnowledgeHub } from "@/lib/knowledge/hub";

type Deal = CampaignDetails["deal"];

const DEAL_FIELDS: Array<{ key: keyof Deal; label: string; mono?: boolean; rows?: number; hint?: string }> = [
  { key: "planName", label: "Plan name" },
  { key: "priceMonthly", label: "Monthly price" },
  { key: "priceTotal", label: "Total price" },
  { key: "percent", label: "Percent" },
  { key: "couponCode", label: "Coupon code", mono: true },
  {
    key: "dpText",
    label: "DP/no DP text",
    rows: 8,
    hint: "The DP wording, or the whole DP and no-DP script. Empty means no DP version.",
  },
];


/**
 * Step 1 of the mind map: every field of the campaign, as one form.
 *
 * The spec is the source of truth. The brief the rest of the app reads is
 * derived from it on the server (`specToBrief`), so nothing here knows about
 * facts, axes or touchpoints.
 */
export function SpecForm({
  campaignId,
  initial,
  readOnly,
  blocks,
  teamRules,
  productId,
  templateKit,
  demoFill = null,
}: {
  campaignId: string;
  initial: CampaignSpec;
  readOnly: boolean;
  /** The team's imported rules (Admin → Rules), for every product. */
  teamRules: TeamRules;
  /** The campaign's product, as picked when it was created: it chooses which of the rules apply. */
  productId: string;
  /** The product's email template (Admin → Products): what it lacks is offered but not to pick. */
  templateKit: TemplateKitId;
  /** The connected Braze workspace's content block names, or null when none is configured. */
  blocks: BlockList;
  /** DEMO: other campaigns to copy from. Present only while the fill-mode demo is switched on. */
  demoFill?: { past: PastCampaign[]; hub: KnowledgeHub; hubLink: boolean; quarter: string | null } | null;
}) {
  const [spec, setSpec] = useState<CampaignSpec>(initial);
  const [dirty, setDirty] = useState(false);
  const [savedGaps, setSavedGaps] = useState<Gap[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirm = useConfirm();

  const d = spec.details;
  const rules = useMemo(() => rulesFor(teamRules, productId), [teamRules, productId]);
  const dealLookup = useDealLookup(d.deal.contentBlockName, blocks !== null && !hasNoPricing(spec));
  const linkNote = unsetNote(dealLookup, d.deal.liquidLink, "link");
  const liveGaps = useMemo(() => detailsGaps(spec, rules.naming, templateKit), [spec, rules.naming, templateKit]);
  const kit = KIT_INFO[templateKit];
  // Left unpicked, the email gets the badge the team's pages set for the product, so the picker says which.
  const defaultBadge = defaultBadgeOf(rules.templateSlots, templateKit);
  const lacking = <T extends string>(all: readonly T[], has: readonly T[]) =>
    Object.fromEntries(all.filter((o) => !has.includes(o)).map((o) => [o, unavailableNote(templateKit)]));
  const gaps = savedGaps ?? liveGaps;
  const invalid = (path: string) => liveGaps.some((g) => g.path === `details.${path}`);
  const templateNote = d.emailTemplate.templateNote
    ? `Asked for before these choices existed: "${d.emailTemplate.templateNote}".`
    : undefined;
  const nameIssues = useMemo(
    () => (d.campaignName.trim() ? checkCampaignName(d.campaignName, rules.naming) : []),
    [d.campaignName, rules.naming],
  );

  const update = (fn: (d: CampaignDetails) => CampaignDetails) => {
    setSpec((s) => ({ ...s, details: fn(s.details) }));
    setDirty(true);
    setSavedGaps(null);
  };
  const [beforeFill, setBeforeFill] = useState<CampaignDetails | null>(null);
  const fill = (patch: FillPatch): string[] => {
    const { details, filled } = applyFill(spec.details, patch);
    if (filled.length === 0) return filled;
    setBeforeFill(spec.details);
    update(() => details);
    return filled;
  };
  const undoFill = () => {
    if (beforeFill) update(() => beforeFill);
    setBeforeFill(null);
  };
  const set = <K extends keyof CampaignDetails>(key: K, value: CampaignDetails[K]) =>
    update((x) => ({ ...x, [key]: value }));
  const text = (key: "jiraKey" | "campaignName" | "promotedAction" | "mainTg" | "mainTopic" | "ctaUrl" | "otherElements") => ({
    value: d[key],
    onChange: (v: string) => set(key, v),
    disabled: readOnly,
    invalid: invalid(key),
  });

  const toggleChannel = (channel: Channel) =>
    set(
      "channels",
      d.channels.includes(channel)
        ? d.channels.filter((c) => c !== channel)
        : SPEC_CHANNELS.filter((c) => c === channel || d.channels.includes(c)),
    );

  const save = async (): Promise<SaveResult> => {
    setError(null);
    try {
      let result = await saveDetails(campaignId, spec.details, spec.translationWrapper);
      // Asks again if more copy would go by the time they confirm than they were shown.
      while (result.status === "needs_confirmation") {
        const { items } = result;
        const remove = await confirm({
          title: "Remove written copy?",
          body: (
            <>
              <p>Saving removes the copy written for:</p>
              <ul className="my-2 list-disc pl-5">
                {items.map((i) => (
                  <li key={i.id}>{i.label}</li>
                ))}
              </ul>
              <p>This cannot be undone.</p>
            </>
          ),
          confirmLabel: "Remove and save",
          tone: "danger",
        });
        if (!remove) return { ok: false, message: "Not saved. The written copy was kept." };
        result = await saveDetails(
          campaignId,
          spec.details,
          spec.translationWrapper,
          items.map((i) => i.id),
        );
      }
      setSavedGaps(result.gaps);
      setDirty(false);
      return { ok: true };
    } catch (e) {
      const message = errorMessage(e);
      setError(message);
      return { ok: false, message };
    }
  };
  useUnsavedForm(dirty, save);

  const section = (title: string, children: React.ReactNode, hint?: string, need?: Need) => (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="bodyMdBold">
          {title}
          <NeedTag need={need} />
        </h2>
        {hint && <p className="mt-1 bodyXs text-tertiary">{hint}</p>}
      </div>
      {children}
    </section>
  );

  return (
    <div className="space-y-6">
      {demoFill && !readOnly && (
        <FillModes
          details={d}
          past={demoFill.past}
          hub={demoFill.hub}
          hubLink={demoFill.hubLink}
          quarter={demoFill.quarter}
          onFill={fill}
          canUndo={beforeFill !== null}
          onUndo={undoFill}
        />
      )}
      {section(
        "The campaign",
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <TextField
              path="jiraKey"
              label="Jira ticket (Campaign's epic)"
              required
              placeholder="RT-12345"
              hint="The campaign's key. It goes into the export; posting a link back to the issue comes later."
              {...text("jiraKey")}
            />
            <div className="space-y-1">
              <TextField
                path="campaignName"
                label="Campaign name"
                required
                placeholder="Workflow_EmailTopic_Segment"
                {...text("campaignName")}
              />
              <ul aria-live="polite" className="space-y-0.5 bodyXs">
                {nameIssues.length === 0 && d.campaignName.trim() ? (
                  <li className="text-success">Matches the naming rules.</li>
                ) : (
                  nameIssues.map((i) =>
                    i.level === "rule" ? (
                      <li key={i.code} className="text-warning">
                        {i.message} This is a warning; the details can still be signed off.
                      </li>
                    ) : (
                      <li key={i.code} className="text-tertiary">
                        {i.message}
                      </li>
                    ),
                  )
                )}
                {!d.campaignName.trim() && (
                  <li className="text-tertiary">Checked against the naming rules.</li>
                )}
              </ul>
            </div>
            <ChoiceField
              path="sender"
              label="Sender"
              required
              options={SENDERS}
              choice={d.sender.choice}
              other={d.sender.other}
              onChange={(sender) => set("sender", sender)}
              disabled={readOnly}
              invalid={invalid("sender")}
              otherLabel="Sender"
            />
          </div>
          <JiraEpicPanel
            jiraKey={d.jiraKey}
            fill={
              readOnly
                ? null
                : {
                    details: d,
                    onFill: fill,
                    canUndo: beforeFill !== null,
                    holdBack: (path, value) =>
                      path === "campaignName" && checkCampaignName(String(value), rules.naming).length > 0
                        ? "It doesn't follow the naming rules, so the name is left for you to write."
                        : null,
                    onUndo: undoFill,
                  }
            }
          />
          <fieldset id={fieldId("channels")} className="space-y-2">
            <legend className="label mb-1">Channels</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {SPEC_CHANNELS.map((channel) => (
                <Checkbox
                  key={channel}
                  disabled={readOnly}
                  checked={d.channels.includes(channel)}
                  onChange={() => toggleChannel(channel)}
                  label={<span className="bodySm">{CHANNEL_LABELS[channel]}</span>}
                />
              ))}
            </div>
            <p className="bodyXs text-tertiary">
              Each channel picked gets its own section in Visuals. Every channel other than Email is written
              from the email of the same send, so tick Email with them.
            </p>
          </fieldset>
          <ChoiceField
            path="messageType"
            label="Message type"
            required
            options={MESSAGE_TYPES}
            choice={d.messageType}
            onChange={({ choice }) => {
              const messageType = choice as CampaignDetails["messageType"];
              // Marketing starts as a Deal; an earlier pick of Other is kept.
              update((x) => ({
                ...x,
                messageType,
                marketingType:
                  messageType === "marketing" && !x.marketingType.choice
                    ? { choice: "deal", other: "" }
                    : x.marketingType,
              }));
            }}
            disabled={readOnly}
            invalid={invalid("messageType")}
          />
          {d.messageType === "marketing" && (
            <ChoiceField
              path="marketingType"
              label="Marketing email"
              required
              options={MARKETING_KINDS}
              choice={d.marketingType.choice || "deal"}
              other={d.marketingType.other}
              onChange={(marketingType) => set("marketingType", marketingType)}
              disabled={readOnly}
              invalid={invalid("marketingType")}
              otherLabel="What is it, if not a deal? Pricing is left out of the copy."
            />
          )}
        </>,
      )}

      {section(
        "Message",
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <TextField path="mainTg" label="Main TG" required rows={2} {...text("mainTg")} />
            <TextField path="promotedAction" label="Promoted action" required rows={2} {...text("promotedAction")} />
            <TextField path="mainTopic" label="Main topic of an email" required rows={2} {...text("mainTopic")} />
          </div>
          <TextField
            path="otherElements"
            label="Other elements to mention"
            required
            rows={4}
            hint="A/B tests, copy for the visual, style comments. The AI reads this together with the fields above. Links the email should carry, such as the terms, go under Links; say here which sentence they belong in."
            {...text("otherElements")}
          />
          <LinksField rows={d.links} onChange={(links) => set("links", links)} disabled={readOnly} invalid={invalid("links")} />
          <div className="grid gap-4 md:grid-cols-2">
            <TextField path="ctaUrl" label="CTA URL" optional="Not mandatory" placeholder="https://" {...text("ctaUrl")} />
            <ChoiceField
              path="disclaimer"
              label={FIELD_LABELS.disclaimer}
              optional="Not mandatory"
              options={DISCLAIMERS}
              choice={d.disclaimer.choice}
              other={d.disclaimer.other}
              onChange={(disclaimer) => set("disclaimer", disclaimer)}
              disabled={readOnly}
              invalid={invalid("disclaimer")}
              otherLabel="Disclaimer or note text"
              note="The team adds the exact wording; the disclaimer library does not hold these notes yet. Your pick reaches the AI as context."
            />
          </div>
        </>,
      )}

      {section(
        "Deal",
        <>
          <ChoiceField
            path="offerDuration"
            label="Offer duration"
            optional="Not mandatory"
            options={OFFER_DURATIONS}
            choice={d.offerDuration.choice}
            other={d.offerDuration.other}
            onChange={(offerDuration) => set("offerDuration", offerDuration)}
            disabled={readOnly}
            invalid={invalid("offerDuration")}
            otherLabel="Offer duration"
            note={`Sends: ${describeSendPlan(spec)}`}
          />
          <BlockField
            blocks={blocks}
            path="contentBlock.offerDuration"
            label={FIELD_LABELS.offerDurationBlock}
            optional="Not mandatory"
            placeholder="Leave empty unless the team names one"
            hint="The Braze content block's name. The email places it at the end of the message, before the button."
            value={d.contentBlock.offerDuration}
            disabled={readOnly}
            invalid={invalid("contentBlock.offerDuration")}
            onChange={(offerDuration) => set("contentBlock", { ...d.contentBlock, offerDuration })}
          />
          {hasNoPricing(spec) ? (
            <Note tone="accent">
              This marketing email is marked Other, so it carries no pricing. The pricing values are not used; what you
              typed is kept if you switch back to Deal.
            </Note>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-3">
                <BlockField
                  blocks={blocks}
                  path="deal.contentBlockName"
                  label="Content block name"
                  placeholder="Catalog_retention_p23"
                  value={d.deal.contentBlockName}
                  disabled={readOnly}
                  onChange={(contentBlockName) => set("deal", { ...d.deal, contentBlockName })}
                />
                {blocks !== null && (
                  <div className="md:col-span-2">
                    <DealPlanPicker
                      blockName={d.deal.contentBlockName}
                      lookup={dealLookup}
                      deal={d.deal}
                      disabled={readOnly}
                      onPick={(option) => set("deal", pickPlan(d.deal, option))}
                    />
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <p className="bodySmMedium">
                  Braze variables <span className="font-normal text-tertiary">(optional)</span>
                </p>
                <p className="bodyXs text-tertiary">
                  The names the deal&apos;s content block gives its prices. Filled in, the email shows each country its own
                  price; left empty, it shows the prices below as written.
                </p>
                <div className="grid gap-4 md:grid-cols-3">
                  {PRICE_VARIABLE_FIELDS.map((f) => {
                    const note = unsetNote(dealLookup, d.deal[f.key], "price");
                    return (
                      <div key={f.key} className="space-y-1">
                        <TextField
                          path={`deal.${f.key}`}
                          label={f.label}
                          mono
                          value={d.deal[f.key]}
                          disabled={readOnly}
                          invalid={invalid(`deal.${f.key}`) || Boolean(note?.invalid)}
                          onChange={(v) => set("deal", { ...d.deal, [f.key]: v })}
                        />
                        {note && <p className="bodyXs text-warning">{note.text}</p>}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                {DEAL_FIELDS.map((f) => {
                  const field = {
                    path: `deal.${f.key}`,
                    label: f.label,
                    value: d.deal[f.key],
                    disabled: readOnly,
                    onChange: (v: string) => set("deal", { ...d.deal, [f.key]: v }),
                  };
                  return f.rows ? (
                    <div key={f.key} className="md:col-span-3">
                      <TextField mono rows={f.rows} hint={f.hint} {...field} />
                    </div>
                  ) : (
                    <TextField key={f.key} mono={f.mono} {...field} />
                  );
                })}
              </div>
              {hasDp(spec) && (
                <Note tone="accent">
                  DP versions on. Copy is written with and without the DP wording.
                </Note>
              )}
            </>
          )}
          <div className="space-y-1">
            <TextField
              path="deal.liquidLink"
              label="CTA link variable"
              optional="Optional"
              mono
              value={d.deal.liquidLink}
              disabled={readOnly}
              invalid={invalid("deal.liquidLink")}
              hint="Added to the CTA URL so each country's link carries its currency. It applies with or without pricing."
              onChange={(v) => set("deal", { ...d.deal, liquidLink: v })}
            />
            {linkNote && <p className="bodyXs text-warning">{linkNote.text}</p>}
          </div>
        </>,
        "These are the only values the copy may quote.",
        "Not mandatory",
      )}

      {section(
        `Email template · ${kit.name} template`,
        <>
          {d.emailTemplate.otherTemplate === null && (
            <>
          <ChoiceField
            path="emailTemplate.text"
            label="Text style"
            required
            options={TEXT_STYLES}
            labels={TEXT_STYLE_LABELS}
            hints={TEXT_STYLE_HINTS}
            choice={d.emailTemplate.text}
            onChange={({ choice }) => set("emailTemplate", { ...d.emailTemplate, text: choice === "other" ? "" : choice })}
            disabled={readOnly}
            invalid={invalid("emailTemplate.text")}
            note={templateNote}
            unavailable={lacking(TEXT_STYLES, kit.text)}
          />
          <ChoiceField
            path="emailTemplate.image"
            label="Image"
            required
            options={IMAGE_PLACEMENTS}
            labels={IMAGE_PLACEMENT_LABELS}
            hints={IMAGE_PLACEMENT_HINTS}
            choice={d.emailTemplate.image}
            onChange={({ choice }) => set("emailTemplate", { ...d.emailTemplate, image: choice === "other" ? "" : choice })}
            disabled={readOnly}
            invalid={invalid("emailTemplate.image")}
            unavailable={lacking(IMAGE_PLACEMENTS, kit.image)}
          />
          {d.emailTemplate.image !== "none" && (
            <TextField
              path="emailTemplate.imageLocation"
              label="Describe image location in template"
              optional="Optional"
              placeholder="e.g. hero image under the opening line"
              value={d.emailTemplate.imageLocation}
              disabled={readOnly}
              onChange={(imageLocation) => set("emailTemplate", { ...d.emailTemplate, imageLocation })}
            />
          )}
            </>
          )}
          <ChoiceField
            path="emailTemplate.otherTemplate"
            label="Other template"
            options={[]}
            choice={d.emailTemplate.otherTemplate === null ? "" : "other"}
            other={d.emailTemplate.otherTemplate ?? ""}
            onChange={({ choice, other }) =>
              set("emailTemplate", { ...d.emailTemplate, otherTemplate: choice === "other" ? other : null })
            }
            disabled={readOnly}
            invalid={invalid("emailTemplate.otherTemplate")}
            otherLabel="Describe the template"
            note={
              d.emailTemplate.otherTemplate !== null
                ? "The email is built on plain text with no image. The email developer gets your description."
                : undefined
            }
          />
          <ChoiceField
            path="emailTemplate.badge"
            label={FIELD_LABELS.badge}
            optional="Optional"
            options={[NO_BADGE, ...BADGES]}
            labels={{ [NO_BADGE]: "No badge" }}
            choice={d.emailTemplate.badge.choice}
            other={d.emailTemplate.badge.other}
            onChange={(badge) => set("emailTemplate", { ...d.emailTemplate, badge })}
            disabled={readOnly}
            invalid={invalid("emailTemplate.badge")}
            otherLabel="Describe the new badge"
            note={
              d.emailTemplate.badge.choice === "" && defaultBadge
                ? `Default from the team's pages: ${optionLabel(defaultBadge)}. Pick “No badge” to send the email without one.`
                : undefined
            }
          />
          <BlockField
            blocks={blocks}
            suggest={rules.footerBlocks}
            path="contentBlock.footer"
            label={FIELD_LABELS.footer}
            required
            placeholder="V-footer-general-without-socials_LOC"
            hint={
              rules.footerBlocks.length
                ? "One of the team's footer blocks (Admin → Rules). It is the email's footer, in place of the default one."
                : "The Braze content block's name. It is the email's footer, in place of the default one."
            }
            value={d.contentBlock.footer}
            disabled={readOnly}
            invalid={invalid("contentBlock.footer")}
            onChange={(footer) => set("contentBlock", { ...d.contentBlock, footer })}
          />
          <div className="space-y-1">
            <Checkbox
            id={fieldId("translationWrapper")}
            disabled={readOnly}
            checked={spec.translationWrapper}
            onChange={(translationWrapper) => {
              setSpec((s) => ({ ...s, translationWrapper }));
              setDirty(true);
              setSavedGaps(null);
            }}
            label={<span className="bodySmBold">Translation tags wrapper</span>}
          />
            <p className="bodyXs text-tertiary">
              Add translation tags. When ticked, the email output wraps each text in Crowdin translation tags. For a
              content card it will decide between uploading the strings to the Braze catalog and downloading them in
              English (later).
            </p>
          </div>
        </>,
        undefined,
        "Mandatory",
      )}

      {/* Stays in view while the form scrolls, like the older brief form's bar. */}
      {!readOnly && (
        <div className="card sticky bottom-0 z-10 space-y-3 rounded-b-none border-b-0 p-4 shadow-[0_-4px_16px_rgb(15_23_42/0.06)]">
          <GapList gaps={gaps} onPick={(path) => focusField(path.replace(/^details\./, ""))} />
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={pending} startLoader
              type="button"
              variant="accent" appearance={dirty ? "fill" : "outline"} size="sm"
              disabled={!dirty || pending}
              onClick={() => start(async () => void (await save()))}
            >
              {pending ? "Saving…" : dirty ? "Save details" : "Saved"}
            </Button>
            {dirty && !pending && (
              <span className="bodyXs text-warning">Unsaved changes</span>
            )}
            {!dirty && savedGaps && (
              <span className="bodyXs text-tertiary">
                {savedGaps.length === 0
                  ? "Saved. Nothing left to fill."
                  : `Saved. ${savedGaps.length} still to fill.`}
              </span>
            )}
            {!dirty && gaps.length === 0 && (
              <span className="ml-auto bodyXs text-tertiary">
                Ready. Press “Continue to visuals” below to move on.
              </span>
            )}
          </div>
          {error && (
            <p role="alert" className="bodyXs text-warning">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
