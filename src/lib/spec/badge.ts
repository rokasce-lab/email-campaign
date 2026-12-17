import { BADGES, type CampaignSpec } from "./schema";

/** A badge the app has a design for. */
export type Badge = (typeof BADGES)[number];

/**
 * The spec's badge pick, read once. "Other" is a new badge described in words
 * for a designer, so it is not something the email can print.
 */
export type EmailBadge =
  | { kind: "built"; badge: Badge }
  | { kind: "described"; text: string };

/** No pick, a legacy campaign with no spec, or "other" with nothing written: no badge. */
export const emailBadgeOf = (spec: CampaignSpec | null): EmailBadge | null => {
  if (!spec) return null;
  const { choice, other } = spec.details.emailTemplate.badge;
  if (choice === "") return null;
  if (choice !== "other") return { kind: "built", badge: choice };
  const text = other.trim();
  return text ? { kind: "described", text } : null;
};
