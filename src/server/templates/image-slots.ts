import { ASSET_KIND_LABELS, HERO_SIZE } from "@/lib/schemas/asset-specs";
import { layoutName, templateKeyOf } from "@/lib/email-layout";
import { emailLayoutOf } from "@/lib/spec/rules";
import type { CampaignSpec } from "@/lib/spec/schema";
import type { CopyPayload } from "@/lib/schemas/copy";
import type { AssetKind } from "@/lib/schemas/types";
import { TEMPLATES, type TemplateDefinition } from "./registry";

export type EmailImageSlots = {
  /** The Step 1 template, as the requester named it. */
  template: string;
  /** The images the template asks for, as the upload grid names them; empty when it takes none. */
  slots: string[];
};

/**
 * Which image slots the Step 1 email template will need, from the same layout
 * definition the upload grid reads, so the requirement and the upload below
 * it cannot disagree. Null until both choices are made.
 */
export function emailImageSlots(spec: CampaignSpec): EmailImageSlots | null {
  const layout = emailLayoutOf(spec.details);
  if (!layout) return null;
  const def = TEMPLATES[templateKeyOf(layout)];
  return {
    template: layoutName(layout),
    slots: [
      ...(def.requiresHero ? [`Hero image (${HERO_SIZE.width}×${HERO_SIZE.height})`] : []),
      ...(def.requiresSpot ? [ASSET_KIND_LABELS.spot] : []),
      ...(def.supportsIcons ? ["Bullet icons, picked from the team's set"] : []),
    ],
  };
}

export type IconBullet = { lead: string; text: string };

/**
 * The bullets an icon email pairs with icons, in order. How many is a fact
 * about the copy rather than the template, so the email with the most bullets
 * names them; empty before there is copy.
 */
export function emailIconBullets(items: Array<{ version: { payload: CopyPayload } | null }>): IconBullet[] {
  return items
    .flatMap((i) => (i.version?.payload.channel === "email" ? [i.version.payload.body.bullets] : []))
    .reduce<Array<{ lead: { text: string }; text: { text: string } }>>((most, b) => (b.length > most.length ? b : most), [])
    .map((b) => ({ lead: b.lead.text.trim(), text: b.text.text.trim() }));
}

export type SlotNeed = { kind: Extract<AssetKind, "hero" | "spot" | "icon">; label: string };

/** The slots the template places that the campaign does not have yet, labelled as the panel's buttons label them. */
export function missingSlots(template: TemplateDefinition | null, existing: Array<{ kind: AssetKind }>, bullets: number): SlotNeed[] {
  if (!template) return [];
  const has = (kind: AssetKind) => existing.filter((a) => a.kind === kind).length;
  const icons = has("icon");
  const iconsNeeded = template.supportsIcons ? bullets : 0;
  return [
    ...(template.requiresHero && !has("hero") ? [{ kind: "hero" as const, label: "Hero image" }] : []),
    ...(template.requiresSpot && !has("spot") ? [{ kind: "spot" as const, label: "Spot image" }] : []),
    ...Array.from({ length: Math.max(0, iconsNeeded - icons) }, (_, i) => ({ kind: "icon" as const, label: `Bullet icon ${icons + i + 1}` })),
  ];
}
