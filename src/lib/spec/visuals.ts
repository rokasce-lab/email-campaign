import { choiceText, optionLabel } from "./labels";
import { dealOf, describeSendPlan, emailLayoutOf, emailTemplateName, emailTemplateOf, type Gap } from "./rules";
import { layoutName, type EmailLayout, type ImagePlacement } from "@/lib/email-layout";
import {
  CARD_VISUALS,
  CHANNEL_LABELS,
  EMAIL_VISUALS,
  RETIRED_EMAIL_VISUALS,
  channelVisuals,
  type CampaignSpec,
  type Channel,
} from "./schema";

/**
 * Step 2 of the mind map: one section per channel ticked in step 1, each with
 * the fields the map draws under it. The form and the gaps both read this
 * table, so a channel's section and what it requires cannot drift apart.
 */
export type VisualSection = {
  /** `required` blocks the move to preview; a channel whose pick nothing reads downstream leaves it optional. */
  requirement: { label: string; options: readonly string[]; required: boolean } | null;
  description: boolean;
  references: boolean;
  /** Offers "No visual needed": it waives the requirement and hides the rest of the section. */
  canSkip: boolean;
};

const none: VisualSection = {
  requirement: null,
  description: false,
  references: false,
  canSkip: false,
};

export const VISUAL_SECTIONS: Record<Channel, VisualSection> = {
  email: {
    requirement: { label: "Email visual requirements", options: EMAIL_VISUALS, required: true },
    description: true,
      references: true,
    canSkip: false,
  },
  modal: {
    requirement: { label: "Visual requirements", options: CARD_VISUALS, required: false },
    description: true,
      references: true,
    canSkip: true,
  },
  content_card: {
    requirement: { label: "Visual requirements", options: CARD_VISUALS, required: false },
    description: false,
    references: true,
    canSkip: true,
  },
  slide_up: none,
  push: none,
  ucp_banner: { ...none, description: true, references: true, canSkip: true },
};

export const hasVisualFields = (channel: Channel): boolean => {
  const s = VISUAL_SECTIONS[channel];
  return Boolean(s.requirement) || s.description || s.references;
};

/**
 * The options a requirement field shows: the section's own, plus a retired
 * email choice when the spec still holds one, so it reads as picked rather
 * than as nothing picked.
 */
export function requirementOptions(section: VisualSection, choice: string): readonly string[] {
  const options = section.requirement?.options ?? [];
  return (RETIRED_EMAIL_VISUALS as readonly string[]).includes(choice) ? [...options, choice] : options;
}

/**
 * The email visual type a template points to: its image's kind, or Icons for
 * an icon email without an image. Plain or bullet text without an image says
 * nothing, so the requester picks.
 */
const REQUIREMENT_FOR_IMAGE: Partial<Record<ImagePlacement, (typeof EMAIL_VISUALS)[number]>> = {
  standard: "standard_illustration",
  spot_left: "spot_illustration",
  spot_right: "spot_illustration",
};

const requirementForLayout = (layout: EmailLayout): (typeof EMAIL_VISUALS)[number] | undefined =>
  REQUIREMENT_FOR_IMAGE[layout.image] ?? (layout.text === "icons" ? "icons" : undefined);

/**
 * True when the Step 1 template has nowhere to put a visual: plain or bullet
 * text with no image. Step 2 then asks nothing for the email.
 */
export function emailIsTextOnly(spec: CampaignSpec): boolean {
  const template = emailTemplateOf(spec.details);
  // An Other template may carry images the layout does not, so Step 2 still asks.
  return Boolean(template && !template.other && template.layout.image === "none" && template.layout.text !== "icons");
}

const TEMPLATE_DERIVED: readonly string[] = [...Object.values(REQUIREMENT_FOR_IMAGE), "icons"];

/**
 * The spec with the email requirement set from the Step 1 template when it is
 * empty, or when it holds a value some template would have set that this one
 * does not (the requester changed the template since). `from` names the
 * template it came from, or is null when nothing changed: "No visual needed",
 * a pick no template sets (GIF, Other, ...), or a template with no match is left alone.
 */
export function withTemplateRequirement(spec: CampaignSpec): { spec: CampaignSpec; from: string | null } {
  const unchanged = { spec, from: null };
  if (!spec.details.channels.includes("email")) return unchanged;
  const v = visualsFor(spec, "email");
  if (v.noVisual) return unchanged;
  const stored = v.requirement?.choice ?? "";
  const layout = emailLayoutOf(spec.details);
  const choice = layout && requirementForLayout(layout);
  if (!layout || !choice || stored === choice) return unchanged;
  if (stored && !TEMPLATE_DERIVED.includes(stored)) return unchanged;
  return {
    spec: {
      ...spec,
      visuals: { ...spec.visuals, email: { ...v, requirement: { choice, other: "" } } } as CampaignSpec["visuals"],
    },
    from: layoutName(layout),
  };
}

/** Every channel's step 2 values in one shape; a field the channel lacks stays undefined. */
export type ChannelVisuals = {
  requirement?: { choice: string; other: string };
  description?: string;
  references?: string[];
  noVisual?: boolean;
};

export const visualsFor = (spec: CampaignSpec, channel: Channel): ChannelVisuals =>
  channelVisuals[channel].parse(spec.visuals[channel] ?? {});

/** What step 2 still needs before the campaign can go to preview. */
export function visualsGaps(spec: CampaignSpec): Gap[] {
  const gaps: Gap[] = [];
  for (const channel of spec.details.channels) {
    if (!VISUAL_SECTIONS[channel].requirement?.required) continue;
    const v = visualsFor(spec, channel);
    if (v.noVisual || (channel === "email" && emailIsTextOnly(spec))) continue;
    const { choice, other } = v.requirement ?? { choice: "", other: "" };
    const path = `visuals.${channel}.requirement`;
    const name = CHANNEL_LABELS[channel];
    if (!choice) gaps.push({ path, message: `${name}: visual requirement is required.` });
    else if (choice === "other" && !other.trim())
      gaps.push({ path, message: `${name}: describe the other visual requirement.` });
  }
  return gaps;
}

/** Step 1 as the visual's AI reads it: every filled field, under the mind map's name. */
export function detailsContext(spec: CampaignSpec): string[] {
  const d = spec.details;
  const priced = dealOf(spec);
  const deal = [priced.planName, priced.percent && `${priced.percent} off`, priced.dpText]
    .map((v) => v.trim())
    .filter(Boolean)
    .join("; ");
  const lines: Array<[string, string]> = [
    ["Campaign name", d.campaignName],
    ["Promoted action", d.promotedAction],
    ["Main TG", d.mainTg],
    ["Main topic of an email", d.mainTopic],
    ["Deal", deal],
    ["Email template", emailTemplateName(d)],
    ["Image location in template", d.emailTemplate.image === "none" ? "" : d.emailTemplate.imageLocation],
    ["Reusable badge", choiceText(d.emailTemplate.badge)],
    ["Other elements to mention", d.otherElements],
    ["Message type", d.messageType],
    ["Sender", choiceText(d.sender)],
    ["Offer duration", d.offerDuration.choice ? describeSendPlan(spec) : ""],
  ];
  return lines
    .filter(([, value]) => value.trim() !== "")
    .map(([label, value]) => `${label}: ${value.trim()}`);
}

/** What a channel's visual is generated from: its step 2 fields and all of step 1. */
export function visualBrief(spec: CampaignSpec, channel: Channel) {
  // Read through the template fill, so a pick a later template change outdated never reaches the AI.
  const v = visualsFor(withTemplateRequirement(spec).spec, channel);
  // A text-only email shows no requirement, description or references, so none may reach the AI.
  const hidden = channel === "email" && emailIsTextOnly(spec);
  return {
    requirement: v.requirement && !hidden ? choiceText(v.requirement) : "",
    description: hidden ? "" : (v.description?.trim() ?? ""),
    references: hidden ? [] : (v.references ?? []),
    context: detailsContext(spec),
  };
}
