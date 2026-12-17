import { IMAGE_PLACEMENT_LABELS, TEXT_STYLE_LABELS, type EmailLayout, type ImagePlacement, type TextStyle } from "./email-layout";
import { OPTION_LABELS } from "./spec/labels";
import { BADGES } from "./spec/schema";

/**
 * A product's email template: its outer email, its blocks in its own styles,
 * and the layouts it can build. Each kit is in code, made from the product's
 * real Braze exports; Admin → Products picks one per product.
 */
export const TEMPLATE_KITS = ["nordvpn", "nordpass"] as const;
export type TemplateKitId = (typeof TEMPLATE_KITS)[number];

export const DEFAULT_TEMPLATE_KIT: TemplateKitId = "nordvpn";

/** The Braze custom attribute whose DP flag picks an email's DP version, unless a product names another. */
export const DEFAULT_DP_ATTRIBUTE = "vpn_user";
export const DP_ATTRIBUTE_PATTERN = /^[A-Za-z0-9_-]+$/;

export const isTemplateKit = (s: unknown): s is TemplateKitId => (TEMPLATE_KITS as readonly unknown[]).includes(s);

/** A stored kit id, or the default for one the app no longer has. */
export const templateKitOf = (s: unknown): TemplateKitId => (isTemplateKit(s) ? s : DEFAULT_TEMPLATE_KIT);

/** One value a template slot takes: what is stored, and how a page writes it. */
export type SlotValue = { value: string; label: string };

/**
 * A named place in a product's email that the team's rules may set, from the
 * "Template slots" table on a knowledge-base page. The kit says which values
 * the slot takes and owns the markup each one becomes, so a page picks a value
 * and never supplies HTML, CSS or a pattern.
 */
export type TemplateSlot = {
  /** How the rules store it. */
  id: string;
  /** How a page's table names it. */
  label: string;
  /** What it does in an email, in a sentence. */
  what: string;
  /** The values it takes; "contentBlock" for the name of a Braze content block. */
  values: readonly SlotValue[] | "contentBlock";
};

/** A Braze content block's name, as the team writes it without the `{{content_blocks.${…}}}` around it. */
const CONTENT_BLOCK_NAME = /^[A-Za-z0-9_-]+$/;

const BADGE_SLOT: TemplateSlot = {
  id: "badge",
  label: "Badge",
  what: "The badge above the email's content for campaigns that leave Badge empty in Campaign details. A campaign that picks “No badge” goes without one. None here leaves it out, so a product's page can turn off a badge the General page sets.",
  values: [{ value: "none", label: "None" }, ...BADGES.map((b) => ({ value: b, label: OPTION_LABELS[b] }))],
};

const FOOTER_SLOT: TemplateSlot = {
  id: "footer",
  label: "Default footer",
  what: "The footer content block of an email whose campaign names none, in place of the footer in Settings.",
  values: "contentBlock",
};

/** A content block the kit's shell includes on a line of its own, which Admin → Email output can also switch off. */
export const shellBlockSlot = (name: string): TemplateSlot => ({
  id: `block:${name}`,
  label: name,
  what: `Whether the email includes the ${name} content block. A product's value here comes before the switch under Admin → Email output, which is for every product.`,
  values: [
    { value: "shown", label: "Shown" },
    { value: "left_out", label: "Left out" },
  ],
});

type KitInfo = { name: string; text: readonly TextStyle[]; image: readonly ImagePlacement[]; slots: readonly TemplateSlot[] };

export const KIT_INFO: Record<TemplateKitId, KitInfo> = {
  // The shell's one block of its own is the font pack; tests/template-slots.test.ts keeps this list to the shell's.
  nordvpn: {
    name: "NordVPN",
    text: ["plain", "bullets", "icons"],
    image: ["none", "standard", "spot_left", "spot_right"],
    slots: [BADGE_SLOT, FOOTER_SLOT, shellBlockSlot("V-Asian_Fonts_Pack_LOC")],
  },
  // No NordPass example has a spot image, a badge, or a shell block of its own.
  nordpass: { name: "NordPass", text: ["plain", "bullets", "icons"], image: ["none", "standard"], slots: [FOOTER_SLOT] },
};

/** Whether a slot takes a value: one of its own, or a content block's name. */
export const slotTakes = (slot: TemplateSlot, value: string): boolean =>
  slot.values === "contentBlock" ? CONTENT_BLOCK_NAME.test(value) : slot.values.some((v) => v.value === value);

export const kitSupports = (kit: TemplateKitId, layout: EmailLayout): boolean =>
  KIT_INFO[kit].text.includes(layout.text) && KIT_INFO[kit].image.includes(layout.image);

/** Why Step 1 offers a choice the product's template lacks, but not to pick. */
export const unavailableNote = (kit: TemplateKitId): string =>
  `Not available for ${KIT_INFO[kit].name} yet: no ${KIT_INFO[kit].name} example has it.`;

/** The parts of a layout, picked so far, that the kit lacks, as Step 1 names them. */
export function unsupportedParts(kit: TemplateKitId, layout: Partial<EmailLayout>): Array<{ part: "text" | "image"; label: string }> {
  const { text, image } = layout;
  return [
    ...(text && !KIT_INFO[kit].text.includes(text) ? [{ part: "text" as const, label: TEXT_STYLE_LABELS[text] }] : []),
    ...(image && !KIT_INFO[kit].image.includes(image) ? [{ part: "image" as const, label: IMAGE_PLACEMENT_LABELS[image] }] : []),
  ];
}

/** Assembly's refusal of a layout the kit lacks; null when it has it. */
export function layoutRefusal(kit: TemplateKitId, layout: EmailLayout): string | null {
  const missing = unsupportedParts(kit, layout);
  return missing.length
    ? `The ${KIT_INFO[kit].name} email template has no ${missing.map((m) => m.label).join(" or ")} layout yet. Pick another ${missing.map((m) => (m.part === "text" ? "text style" : "image")).join(" and ")} in Campaign details.`
    : null;
}
