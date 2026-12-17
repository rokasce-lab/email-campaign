import type { TemplateSlotValues } from "@/lib/rules/team-rules";
import { KIT_INFO, slotTakes, type TemplateKitId } from "@/lib/template-kits";
import { BADGES, NO_BADGE, type CampaignSpec } from "./schema";

/** A badge the app has a design for. */
export type Badge = (typeof BADGES)[number];

/**
 * The spec's badge pick, read once. "Other" is a new badge described in words
 * for a designer, so it is not something the email can print.
 */
export type EmailBadge =
  | { kind: "built"; badge: Badge }
  | { kind: "described"; text: string };

/**
 * No pick, a legacy campaign with no spec, or "other" with nothing written: no
 * badge of its own, so the product's default from the team's pages applies.
 * "No badge" picked is `NO_BADGE`: the email goes without one, default or not.
 */
export const emailBadgeOf = (spec: CampaignSpec | null): EmailBadge | typeof NO_BADGE | null => {
  if (!spec) return null;
  const { choice, other } = spec.details.emailTemplate.badge;
  if (choice === "") return null;
  if (choice === NO_BADGE) return NO_BADGE;
  if (choice !== "other") return { kind: "built", badge: choice };
  const text = other.trim();
  return text ? { kind: "described", text } : null;
};

/** The badge the team's pages give this product's emails when a campaign picks none, as its template takes it; null for none. */
export const defaultBadgeOf = (slots: TemplateSlotValues, kit: TemplateKitId): Badge | null => {
  const value = slots.badge;
  return value && value !== NO_BADGE && KIT_INFO[kit].slots.some((s) => s.id === "badge" && slotTakes(s, value)) ? (value as Badge) : null;
};
