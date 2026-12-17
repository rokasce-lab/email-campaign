import { SPECS } from "@/lib/schemas/asset-specs";
import { emailCopy, type EmailCopy } from "@/lib/schemas/copy";
import { blankPayload } from "@/lib/schemas/blank";
import type { ImageSlot } from "./blocks";
import type { TemplateDefinition } from "./registry";

const bracket = (field: { text: string }, name: string) => {
  field.text = `[${name}]`;
};

/**
 * Stand-in copy for a cell nobody has written yet: each slot's text is its own
 * name in brackets, so a preview shows where everything goes.
 */
export function placeholderEmailCopy(def: TemplateDefinition): EmailCopy {
  const copy = emailCopy.parse(blankPayload("email"));
  const { body } = copy;
  bracket(copy.subjectOptions[0], "Subject");
  bracket(copy.preheader, "Preheader");
  bracket(copy.header, "Header");
  bracket(body.opening, "Opening paragraph");
  body.paragraphs = [{ ...body.opening, text: "[Paragraph]" }];
  if (def.supportsBullets)
    body.bullets = [1, 2, 3].map((n) => ({
      lead: { ...body.opening, text: `[Bullet ${n} lead]` },
      text: { ...body.opening, text: `[Bullet ${n} text]` },
    }));
  bracket(body.offerLine, "Offer line");
  bracket(body.closing, "Closing");
  bracket(copy.cta.label, "Button label");
  return copy;
}

const LABELS = { hero: "Hero image (step 2 Visuals)", spot: "Spot image", icon: "Icon" } as const;

/** A grey box at the slot's size, standing in until its image is approved. */
export function placeholderImage(kind: "hero" | "spot" | "icon"): Required<ImageSlot> {
  const { width, height } = SPECS[kind].sizes[0];
  const label = LABELS[kind];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#d9dde3"/>` +
    `<text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="24" fill="#5b6472">${label}</text></svg>`;
  return { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, alt: label, src2x: null, href: null, width, height };
}
