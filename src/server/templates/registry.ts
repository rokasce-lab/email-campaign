import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";
import type { SlotSchema } from "@/lib/schemas/types";
import {
  isHeroPlacement,
  isSpotPlacement,
  layoutName,
  layoutOfKey,
  templateKeyOf,
  TEMPLATE_KEYS,
  type EmailLayout,
  type TemplateKey,
} from "@/lib/email-layout";
import type * as blocks from "./blocks";
import type { SpacerHeight } from "./blocks";
import type { TemplateKit } from "./kits";

export { TEMPLATE_KEYS, type TemplateKey };

/**
 * Template registry.
 *
 * The layout file owns order and spacing; ./blocks.ts owns the markup. Helpers are
 * the seam between them, which is why every helper returns a SafeString: the
 * block functions have already escaped the copy, and letting Handlebars escape
 * it again would double-encode every apostrophe in the email.
 */
const LAYOUT_FILE = path.join(process.cwd(), "src/server/templates/layouts/email.hbs");
export const LAYOUT_SOURCE_REF = "src/server/templates/layouts/email.hbs";

const hbs = Handlebars.create();
const safe = (s: string) => new Handlebars.SafeString(s);

/**
 * Every helper renders through the kit on the render root, so one layout file
 * builds each product's email in that product's own markup.
 */
type Root = { kit: TemplateKit; slots: { links?: blocks.LinkHrefs; cta?: { colour?: string } } };
const rootOf = (options: Handlebars.HelperOptions): Root => options.data.root;
/** The copy's link addresses ride on the slots, as the button colour does. */
const linksOf = (options: Handlebars.HelperOptions): blocks.LinkHrefs => rootOf(options).slots.links ?? new Map();

hbs.registerHelper("header", (text: string, options: Handlebars.HelperOptions) => safe(rootOf(options).kit.header(text ?? "")));
hbs.registerHelper("body", (text: string, options: Handlebars.HelperOptions) =>
  safe(rootOf(options).kit.body(text ?? "", linksOf(options))),
);
hbs.registerHelper("small", (text: string, options: Handlebars.HelperOptions) => safe(rootOf(options).kit.small(text ?? "")));
hbs.registerHelper("spacer", (h: SpacerHeight, options: Handlebars.HelperOptions) => safe(rootOf(options).kit.spacer(h)));
hbs.registerHelper("bullets", (items: Array<{ lead: string; text: string }>, options: Handlebars.HelperOptions) =>
  safe(rootOf(options).kit.bullets(items ?? [], linksOf(options))),
);
hbs.registerHelper("image", (img: blocks.ImageSlot, options: Handlebars.HelperOptions) =>
  safe(img ? rootOf(options).kit.image(img) : ""),
);
// The colour rides on the slots rather than the layout, so the layout file,
// and the fingerprint of every email built from it, stay as they are.
hbs.registerHelper("button", (label: string, url: string, options: Handlebars.HelperOptions) =>
  safe(rootOf(options).kit.button(label ?? "", url ?? "#", rootOf(options).slots.cta?.colour)),
);
hbs.registerHelper("iconRow", (row: Parameters<TemplateKit["iconRow"]>[0], options: Handlebars.HelperOptions) =>
  safe(row ? rootOf(options).kit.iconRow(row, linksOf(options)) : ""),
);
hbs.registerHelper("spotRow", (spot: blocks.SpotSlot, opening: string, options: Handlebars.HelperOptions) => {
  const { kit } = rootOf(options);
  if (!kit.spotRow) throw new Error(`The ${kit.id} template has no spot image layout.`);
  return safe(kit.spotRow(spot, opening ?? "", linksOf(options)));
});

export type TemplateDefinition = {
  key: TemplateKey;
  name: string;
  layout: EmailLayout;
  /** A full-width hero, drives asset requirements. */
  requiresHero: boolean;
  /** A spot illustration beside the opening. */
  requiresSpot: boolean;
  supportsBullets: boolean;
  /** Pairs each bullet with an icon, in slot order. */
  supportsIcons: boolean;
  slotSchema: SlotSchema;
};

type Flags = Pick<TemplateDefinition, "requiresHero" | "requiresSpot" | "supportsBullets" | "supportsIcons">;

const TEXT = (key: string, required: boolean, description: string) => ({
  key,
  kind: "text" as const,
  required,
  description,
});

const slotSchemaFor = (f: Flags): SlotSchema => ({
  slots: [
    TEXT("header", true, "30px header — states the main value"),
    TEXT("opening", true, "Opening sentence — must state the main value"),
    { key: "paragraphs", kind: "list", required: false },
    ...(f.supportsBullets
      ? [{ key: "bullets", kind: "list" as const, required: false }]
      : []),
    TEXT("offerLine", false, "Carries the coupon code and price verbatim"),
    TEXT("closing", false, "Closing paragraph"),
    TEXT("signature", true, "Stay safe! / The sender's team, e.g. The NordVPN team"),
    { key: "cta", kind: "url", required: true },
    TEXT("disclaimer", false, "Resolved from the library by ID at build time"),
    ...(f.requiresHero
      ? [{ key: "hero", kind: "image" as const, required: true }]
      : []),
    ...(f.requiresSpot
      ? [{ key: "spot", kind: "image" as const, required: true }]
      : []),
    ...(f.supportsIcons
      ? [{ key: "icons", kind: "list" as const, required: true }]
      : []),
  ],
});

function definition(key: TemplateKey): TemplateDefinition {
  const layout = layoutOfKey(key)!;
  const flags: Flags = {
    requiresHero: isHeroPlacement(layout.image),
    requiresSpot: isSpotPlacement(layout.image),
    // Icon rows carry the bullets' text, each beside its icon.
    supportsBullets: layout.text !== "plain",
    supportsIcons: layout.text === "icons",
  };
  return { key, name: layoutName(layout), layout, ...flags, slotSchema: slotSchemaFor(flags) };
}

export const TEMPLATES = Object.fromEntries(
  TEMPLATE_KEYS.map((key) => [key, definition(key)]),
) as Record<TemplateKey, TemplateDefinition>;

/** The definition a stored key names, the four keys saved before the two choices included; null for an unknown key. */
export function templateFor(key: string): TemplateDefinition | null {
  const layout = layoutOfKey(key);
  return layout ? TEMPLATES[templateKeyOf(layout)] : null;
}

let cache: { render: HandlebarsTemplateDelegate; source: string; hash: string } | null = null;

/** Every layout is this one file: the text style and the image placement are flags on the slots. */
export function loadTemplate() {
  if (cache && process.env.NODE_ENV === "production") return cache;
  const source = fs.readFileSync(LAYOUT_FILE, "utf8");
  cache = {
    render: hbs.compile(source, { strict: false, noEscape: false }),
    source,
    hash: createHash("sha256").update(source).digest("hex").slice(0, 16),
  };
  return cache;
}

/** Static parts of the rendered output, used by the static-diff validator. */
export function templateSourceHash(): string {
  return loadTemplate().hash;
}
