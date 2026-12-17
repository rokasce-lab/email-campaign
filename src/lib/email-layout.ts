/**
 * An email template, the way the team's designers define one: a text style
 * and an image placement. Any text style goes with any image.
 */
export const TEXT_STYLES = ["plain", "bullets", "icons"] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];

export const IMAGE_PLACEMENTS = ["none", "standard", "spot_left", "spot_right"] as const;
export type ImagePlacement = (typeof IMAGE_PLACEMENTS)[number];

/**
 * Placements the team no longer has, and the one each reads as. Campaigns that
 * chose "Smaller image" (1200×340) before the team said it has no such size
 * still open, assemble and export, on the standard image.
 */
export const RETIRED_IMAGE_PLACEMENTS: Record<string, ImagePlacement> = { smaller: "standard" };

/** A stored image placement under its current name; "" and unknown values as they are. */
export const currentImagePlacement = (image: string): string => RETIRED_IMAGE_PLACEMENTS[image] ?? image;

export type EmailLayout = { text: TextStyle; image: ImagePlacement };

/** How a layout is stored on a brief and an email item: `bullets+spot_left`. */
export type TemplateKey = `${TextStyle}+${ImagePlacement}`;

export const templateKeyOf = (layout: EmailLayout): TemplateKey => `${layout.text}+${layout.image}`;

export const TEMPLATE_KEYS: TemplateKey[] = TEXT_STYLES.flatMap((text) =>
  IMAGE_PLACEMENTS.map((image) => templateKeyOf({ text, image })),
);

/** The four layouts the app had before the two choices; briefs and email items saved then still name them. */
const LEGACY_TEMPLATE_KEYS: Record<string, EmailLayout> = {
  "standard-with-image": { text: "plain", image: "standard" },
  "standard-no-image": { text: "plain", image: "none" },
  "with-bullets": { text: "bullets", image: "none" },
  "with-icons": { text: "icons", image: "none" },
};

/** The layout a stored key names, old or new, or null for a key the app never had. */
export function layoutOfKey(key: string): EmailLayout | null {
  const legacy = LEGACY_TEMPLATE_KEYS[key];
  if (legacy) return legacy;
  const [text, stored] = key.split("+");
  const image = currentImagePlacement(stored ?? "");
  return (TEXT_STYLES as readonly string[]).includes(text) && (IMAGE_PLACEMENTS as readonly string[]).includes(image)
    ? { text: text as TextStyle, image: image as ImagePlacement }
    : null;
}

/** A stored key under its current name (`with-bullets` → `bullets+none`); an unknown key as it is. */
export const canonicalTemplateKey = (key: string): string => {
  const layout = layoutOfKey(key);
  return layout ? templateKeyOf(layout) : key;
};

/**
 * The Step 1 template picks specs saved before the two choices hold. Spot image
 * was built on the standard layout then; it now gets its own, on the right,
 * the side the team's guide shows first. Other was built on the standard
 * layout and stays there.
 */
export const LEGACY_SPEC_TEMPLATES: Record<string, EmailLayout> = {
  standard_with_image: { text: "plain", image: "standard" },
  standard_no_image: { text: "plain", image: "none" },
  standard_bullets: { text: "bullets", image: "none" },
  spot_image: { text: "plain", image: "spot_right" },
  other: { text: "plain", image: "standard" },
};

export const TEXT_STYLE_LABELS: Record<TextStyle, string> = {
  plain: "Plain text",
  bullets: "Bullet points",
  icons: "Icons",
};

export const TEXT_STYLE_HINTS: Record<TextStyle, string> = {
  plain: "Paragraphs only.",
  bullets: "A short bullet list carries the main points.",
  icons: "Each point sits beside an icon from the team's set.",
};

export const IMAGE_PLACEMENT_LABELS: Record<ImagePlacement, string> = {
  none: "No image",
  standard: "Standard image",
  spot_left: "Spot image, left",
  spot_right: "Spot image, right",
};

export const IMAGE_PLACEMENT_HINTS: Record<ImagePlacement, string> = {
  none: "Text only.",
  standard: "Full width under the opening, 1200×675.",
  spot_left: "A small illustration beside the opening, 340×340. Stacks on phones.",
  spot_right: "A small illustration beside the opening, 340×340. Stacks on phones.",
};

/** "Bullet points, spot image left" */
export const layoutName = (layout: EmailLayout): string =>
  `${TEXT_STYLE_LABELS[layout.text]}, ${IMAGE_PLACEMENT_LABELS[layout.image].replace(",", "").toLowerCase()}`;

export const isHeroPlacement = (image: ImagePlacement): boolean => image === "standard";
export const isSpotPlacement = (image: ImagePlacement): image is "spot_left" | "spot_right" =>
  image === "spot_left" || image === "spot_right";
