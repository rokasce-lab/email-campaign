import type { AssetKind, AssetSpec, ImageSize } from "./types";

/** The team's email image: 16:9. It is the only full-width size the team has. */
export const HERO_SIZE: ImageSize = { width: 1200, height: 675 };

/** The email visuals guide: a GIF is up to 1 MB, whichever slot it goes in. */
export const GIF_MAX_BYTES = 1_000_000;

/**
 * The team's notification visual guide (Knowledge base (VPN), "Notification
 * visuals requirements"): a modal or content card visual is 600×450 @2x, an
 * image-only one 1200×1671, both a transparent .png up to 500 KB.
 */
const APP_STANDARD: AssetSpec = { sizes: [{ width: 1200, height: 900 }], retina: true, maxBytes: 500_000, mime: ["image/png"] };
const APP_IMAGE_ONLY: AssetSpec = { sizes: [{ width: 1200, height: 1671 }], retina: false, maxBytes: 500_000, mime: ["image/png"] };

/**
 * Slot specs, checked at upload time against the slot's kind as it is today.
 * Assembly refuses a hero that is not this size, the 600×450 and 1200×340
 * heroes approved under older specs included.
 */
export const SPECS: Record<AssetKind, AssetSpec> = {
  hero: { sizes: [HERO_SIZE], retina: true, maxBytes: GIF_MAX_BYTES, mime: ["image/png", "image/jpeg", "image/gif"] },
  spot: { sizes: [{ width: 340, height: 340 }], retina: true, maxBytes: 200_000, mime: ["image/png"] },
  icon: { sizes: [{ width: 64, height: 64 }], retina: true, maxBytes: 50_000, mime: ["image/png"] },
  gif: { sizes: [HERO_SIZE], retina: false, maxBytes: GIF_MAX_BYTES, mime: ["image/gif"] },
  newsletter_icon: { sizes: [{ width: 200, height: 200 }], retina: false, maxBytes: 100_000, mime: ["image/png"] },
  newsletter_header: { sizes: [{ width: 1200, height: 495 }], retina: false, maxBytes: 400_000, mime: ["image/png", "image/jpeg"] },
  other: { sizes: [], retina: false, maxBytes: 1_000_000, mime: ["image/png", "image/jpeg", "image/gif"] },
  /** A reference image from the brief: any size, never assembled or approved. */
  reference: { sizes: [], retina: false, maxBytes: 5_000_000, mime: ["image/png", "image/jpeg", "image/gif", "image/webp"] },
  modal_standard: APP_STANDARD,
  modal_image_only: APP_IMAGE_ONLY,
  card_standard: APP_STANDARD,
  card_image_only: APP_IMAGE_ONLY,
};

/** "1200×675" */
export const sizesText = (spec: AssetSpec): string =>
  spec.sizes.length ? spec.sizes.map((s) => `${s.width}×${s.height}`).join(", or ") : "Any size";

/** What the slot takes, in the words the upload shows: "1200×675; GIF up to 1 MB". */
export const acceptedSizesText = (spec: AssetSpec): string =>
  spec.mime.includes("image/gif") ? `${sizesText(spec)}; GIF up to 1 MB` : sizesText(spec);

/** How a slot kind reads on screen, with the sizes it takes. */
export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  hero: "Hero image (1200×675)",
  spot: "Spot image (340×340)",
  icon: "Bullet icon (64×64)",
  gif: "Animated GIF (1200×675, up to 1 MB)",
  newsletter_icon: "Newsletter icon (200×200)",
  newsletter_header: "Newsletter header (1200×495)",
  other: "Other image (any size)",
  reference: "Reference image from the brief",
  modal_standard: "Modal visual (1200×900, 600×450 @2x)",
  modal_image_only: "Modal image-only visual (1200×1671)",
  card_standard: "Content card visual (1200×900, 600×450 @2x)",
  card_image_only: "Content card image-only visual (1200×1671)",
};

/** The width the team's sent emails give the hero, whatever the file's size. */
export const HERO_DISPLAY_WIDTH = 513;

/** The hero as the email shows it: 513 wide in a NordVPN email at the file's own aspect (289 for 16:9). */
export const heroDisplaySize = (file: { width: number; height: number }, width: number = HERO_DISPLAY_WIDTH) => ({
  width,
  height: Math.round((width * file.height) / file.width),
});

/**
 * The slot kinds a person may add by hand: only what the template places, plus
 * Other, which the email never shows but the export hands to the developer.
 */
export function addableKinds(t: { needsHero: boolean; needsSpot: boolean; takesIcons: boolean }, existing: AssetKind[]): AssetKind[] {
  return [
    ...(t.needsHero && !existing.includes("hero") ? (["hero"] as const) : []),
    ...(t.needsSpot && !existing.includes("spot") ? (["spot"] as const) : []),
    ...(t.takesIcons ? (["icon"] as const) : []),
    "other",
  ];
}
