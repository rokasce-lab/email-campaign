"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Button } from "@aurora-reactkit/components/button";
import { useMemo, useRef, useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { draftVisualDescription, saveVisuals } from "@/server/actions/campaigns";
import { removeAsset, uploadReferenceImage } from "@/server/actions/assets";
import {
  CHANNEL_LABELS,
  type CampaignSpec,
  type Channel,
} from "@/lib/spec/schema";
import type { Gap } from "@/lib/spec/rules";
import {
  VISUAL_SECTIONS,
  hasVisualFields,
  requirementOptions,
  visualsFor,
  visualsGaps,
  emailIsTextOnly,
  withTemplateRequirement,
  type ChannelVisuals,
} from "@/lib/spec/visuals";
import { OPTION_HINTS } from "@/lib/spec/labels";
import type { EmailImageSlots } from "@/server/templates/image-slots";
import { ChoiceField, TextField, fieldId, focusField } from "@/components/spec-fields";
import {
  BriefReferences,
  type ReferenceImage,
} from "@/components/brief-references";
import { GapList } from "@/components/gap-list";
import { useUnsavedForm } from "@/components/use-unsaved-form";
import type { SaveResult } from "@/lib/unsaved-forms";

/**
 * Step 2 of the mind map: a section for each channel ticked in step 1. It
 * saves only these; the details stay as they were signed off.
 */
export function VisualsForm({
  campaignId,
  initial,
  references,
  readOnly,
  canUploadReference,
  emailSlots,
}: {
  campaignId: string;
  initial: CampaignSpec;
  /** Every reference image on the campaign; each section shows the ones it lists. */
  references: ReferenceImage[];
  readOnly: boolean;
  /** The `references` right, which designers and copywriters hold without the right to edit these answers. */
  canUploadReference: boolean;
  /** The image slots the Step 1 template will need, shown under the email requirement. */
  emailSlots: EmailImageSlots | null;
}) {
  // An empty email requirement starts from the Step 1 template. It is unsaved
  // until the requester saves, so the form opens with Save lit.
  const [seed] = useState(() =>
    readOnly ? { spec: initial, from: null } : withTemplateRequirement(initial),
  );
  const [spec, setSpec] = useState<CampaignSpec>(seed.spec);
  const latest = useRef(spec);
  const [dirty, setDirty] = useState(seed.from !== null);
  const [prefilledFrom, setPrefilledFrom] = useState(seed.from);
  const [savedGaps, setSavedGaps] = useState<Gap[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const liveGaps = useMemo(() => visualsGaps(spec), [spec]);
  const gaps = savedGaps ?? liveGaps;
  const invalid = (path: string) => liveGaps.some((g) => g.path === path);

  const sections = spec.details.channels.filter(hasVisualFields);
  const withoutFields = spec.details.channels.filter(
    (c) => !hasVisualFields(c),
  );

  const patch = (
    s: CampaignSpec,
    channel: Channel,
    change: ChannelVisuals,
  ): CampaignSpec => ({
    ...s,
    visuals: {
      ...s.visuals,
      [channel]: { ...visualsFor(s, channel), ...change },
    } as CampaignSpec["visuals"],
  });

  const edit = (next: CampaignSpec) => {
    latest.current = next;
    setSpec(next);
    setDirty(true);
    setSavedGaps(null);
    setPrefilledFrom(null);
  };

  const persist = async (next: CampaignSpec) => {
    const result = await saveVisuals(campaignId, { visuals: next.visuals });
    latest.current = next;
    setSpec(next);
    setSavedGaps(result.gaps);
    setDirty(false);
  };

  const saveLatest = async (): Promise<SaveResult> => {
    setError(null);
    try {
      await persist(latest.current);
      return { ok: true };
    } catch (e) {
      const message = errorMessage(e);
      setError(message);
      return { ok: false, message };
    }
  };
  useUnsavedForm(dirty, saveLatest);
  const save = () => start(async () => void (await saveLatest()));

  const refsOf = (channel: Channel) =>
    visualsFor(spec, channel).references ?? [];

  /** A reference added or removed saves the visuals with it, so no image is left on no channel. */
  const referenceHandlers = (channel: Channel) => ({
    upload: async (data: FormData) => {
      const { id } = await uploadReferenceImage(data);
      const s = latest.current;
      await persist(
        patch(s, channel, {
          references: [...(visualsFor(s, channel).references ?? []), id],
        }),
      );
    },
    remove: async (assetId: string) => {
      const s = latest.current;
      await persist(
        patch(s, channel, {
          references: (visualsFor(s, channel).references ?? []).filter(
            (r) => r !== assetId,
          ),
        }),
      );
      await removeAsset(assetId);
    },
  });

  // Without the right to edit these answers, references are still added through the asset actions; those
  // belong to no channel, so they are listed once, under the first section that takes references.
  const claimed = new Set(sections.flatMap(refsOf));
  const firstWithRefs = sections.find(
    (c) => VISUAL_SECTIONS[c].references && !(c === "email" && emailIsTextOnly(spec)),
  );

  return (
    <div className="space-y-6">
      {sections.length === 0 && (
        <p className="card p-5 bodySm text-tertiary">
          No channel ticked in Campaign details has visual fields, so step 2 has
          nothing to fill.
        </p>
      )}

      {sections.map((channel) => {
        const section = VISUAL_SECTIONS[channel];
        const v = visualsFor(spec, channel);
        const path = (field: string) => `visuals.${channel}.${field}`;
        const set = (change: ChannelVisuals) =>
          edit(patch(spec, channel, change));
        return (
          <section key={channel} className="card space-y-4 p-5">
            <h2 className="bodyMdBold">{CHANNEL_LABELS[channel]}</h2>
            {channel === "email" && emailIsTextOnly(spec) ? (
              <p className="bodySm text-tertiary">
                The Step 1 template has no image or icons, so the email needs no
                visual. To add one, pick an image or Icons in Campaign details.
              </p>
            ) : (
              <>
                {section.canSkip && (
                  <div>
                    <Checkbox
                      id={fieldId(path("noVisual"))}
                      disabled={readOnly}
                      checked={v.noVisual ?? false}
                      onChange={(noVisual) => set({ noVisual })}
                      label={<span className="bodySm">No visual needed</span>}
                    />
                  </div>
                )}
                {!v.noVisual && section.requirement && v.requirement && (
                  <ChoiceField
                    path={path("requirement")}
                    label={section.requirement.label}
                    required={section.requirement.required}
                    options={requirementOptions(section, v.requirement.choice)}
                    choice={v.requirement.choice}
                    other={v.requirement.other}
                    onChange={(requirement) => set({ requirement })}
                    disabled={readOnly}
                    invalid={invalid(path("requirement"))}
                    otherLabel="Add visual requirements"
                    hints={OPTION_HINTS}
                    note={
                      channel === "email" && prefilledFrom
                        ? `Chosen for you from the email template, ${prefilledFrom}. Change it if it is not right.`
                        : undefined
                    }
                  />
                )}
                {!v.noVisual && channel === "email" && emailSlots && (
                  <EmailSlotsNote slots={emailSlots} />
                )}
                {!v.noVisual && section.description && (
                  <div className="space-y-2">
                    <TextField
                      path={path("description")}
                      label="Visual description"
                      optional={channel === "email" ? "Optional" : undefined}
                      rows={3}
                      hint={
                        channel === "email"
                          ? "Leave it empty and the AI writes the image brief from Campaign details. Fill it in to say what the visual should show, and what copy, logo or badge to add."
                          : "What the visual should show, and what copy, logo or badge should be added, if needed."
                      }
                      value={v.description ?? ""}
                      disabled={readOnly}
                      onChange={(description) => set({ description })}
                    />
                    {channel === "email" && !readOnly && (
                      <WriteItForMe
                        campaignId={campaignId}
                        requirement={v.requirement ?? null}
                        onDraft={(description) => set({ description })}
                      />
                    )}
                  </div>
                )}
                {!v.noVisual && section.references && (
                  <BriefReferences
                    campaignId={campaignId}
                    canUpload={!readOnly || canUploadReference}
                    references={references.filter(
                      (r) =>
                        refsOf(channel).includes(r.id) ||
                        (readOnly && channel === firstWithRefs && !claimed.has(r.id)),
                    )}
                    {...(readOnly ? {} : referenceHandlers(channel))}
                  />
                )}
              </>
            )}
          </section>
        );
      })}

      {withoutFields.length > 0 && (
        <p className="bodyXs text-tertiary">
          {withoutFields.map((c) => CHANNEL_LABELS[c]).join(" and ")}{" "}
          {withoutFields.length === 1 ? "has" : "have"} no visual fields in step
          2.
        </p>
      )}

      {/* Stays in view while the form scrolls, like the older brief form's bar. */}
      {!readOnly && (
        <div className="card sticky bottom-0 z-10 space-y-3 rounded-b-none border-b-0 p-4 shadow-[0_-4px_16px_rgb(15_23_42/0.06)]">
          <GapList
            gaps={gaps}
            onPick={focusField}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={pending} startLoader
              type="button"
              variant="accent" appearance={dirty ? "fill" : "outline"} size="sm"
              disabled={!dirty || pending}
              onClick={save}
            >
              {pending ? "Saving…" : dirty ? "Save visuals" : "Saved"}
            </Button>
            {dirty && !pending && (
              <span className="bodyXs text-warning">
                Unsaved changes
              </span>
            )}
            {!dirty && gaps.length === 0 && (
              <span className="ml-auto bodyXs text-tertiary">
                Ready. Go to preview from the header.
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

/** Which images the picked template will ask for, so the choice above connects to the upload below. */
function EmailSlotsNote({ slots }: { slots: EmailImageSlots }) {
  return (
    <p className="bodyXs text-tertiary">
      {slots.slots.length === 0
        ? `The ${slots.template} template takes no image upload.`
        : `The ${slots.template} template needs: ${slots.slots.join(", ")}.`}
      {slots.slots.length > 0 && " You add them under Email images, below."}
    </p>
  );
}

/** Drafts the email visual description from Campaign details into the field, for the requester to edit and save. */
function WriteItForMe({
  campaignId,
  requirement,
  onDraft,
}: {
  campaignId: string;
  requirement: { choice: string; other: string } | null;
  onDraft: (text: string) => void;
}) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button loading={pending} startLoader
        type="button"
        variant="neutral" appearance="outline" size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setNote(null);
            try {
              const draft = await draftVisualDescription(campaignId, requirement);
              if (!draft.ok) return setNote(draft.reason);
              onDraft(draft.text);
              setNote("Drafted from Campaign details. Edit it if you like, then save.");
            } catch (e) {
              setNote(errorMessage(e));
            }
          })
        }
      >
        {pending ? "Writing…" : "Write it for me"}
      </Button>
      {note && <span className="bodyXs text-tertiary">{note}</span>}
    </div>
  );
}
