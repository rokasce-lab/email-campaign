import { IMAGE_PLACEMENT_LABELS, TEXT_STYLE_LABELS, type EmailLayout, type ImagePlacement, type TextStyle } from "./email-layout";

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

type KitInfo = { name: string; text: readonly TextStyle[]; image: readonly ImagePlacement[] };

export const KIT_INFO: Record<TemplateKitId, KitInfo> = {
  nordvpn: { name: "NordVPN", text: ["plain", "bullets", "icons"], image: ["none", "standard", "spot_left", "spot_right"] },
  // No NordPass example has a spot image.
  nordpass: { name: "NordPass", text: ["plain", "bullets", "icons"], image: ["none", "standard"] },
};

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
