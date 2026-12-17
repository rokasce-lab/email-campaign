import { STEP_TAB, stepIndex } from "@/server/workflow/states";

type FixStep = keyof typeof STEP_TAB;

export type FixLink = {
  step: FixStep;
  /** A field id path as `focusField` takes it; left out when the finding has no single field. */
  fieldPath?: string;
  /** What to fix, as the person would name it. */
  label: string;
};

/**
 * Where each validation finding is fixed. A key ending in `*` matches every rule that starts with
 * it. A rule not listed has no step to send people to: it is a fault in the template or the
 * generated HTML, or the finding text already says what to do.
 */
export const FIX_LINKS: Record<string, FixLink> = {
  hero_size: { step: "VISUALS", label: "Hero image" },
  slot_missing: { step: "VISUALS", label: "Images" },
  image_alt: { step: "VISUALS", label: "Images" },
  image_dimensions: { step: "VISUALS", label: "Images" },
  image_not_public: { step: "VISUALS", label: "Images" },
  image_hosting_pending: { step: "VISUALS", label: "Image addresses" },

  cta_missing: { step: "PREVIEW", label: "Button copy" },
  cta_multiple: { step: "PREVIEW", label: "Button copy" },
  utm_missing: { step: "DETAILS", fieldPath: "ctaUrl", label: "CTA URL" },
  utm_mismatch: { step: "DETAILS", fieldPath: "ctaUrl", label: "CTA URL" },
  link_malformed: { step: "DETAILS", fieldPath: "ctaUrl", label: "CTA URL" },
  link_insecure: { step: "DETAILS", fieldPath: "ctaUrl", label: "CTA URL" },
  link_not_in_facts: { step: "PREVIEW", label: "Copy" },
  link_forbidden_host: { step: "PREVIEW", label: "Copy" },

  "footer_snippet_*": { step: "DETAILS", label: "Footer blocks" },
  content_block_count: { step: "DETAILS", label: "Content blocks" },
  badge_count: { step: "DETAILS", label: "Content blocks" },
  badge_not_built: { step: "DETAILS", label: "Content blocks" },

  subject_max_chars: { step: "PREVIEW", label: "Subject" },
  subject_target_chars: { step: "PREVIEW", label: "Subject" },
  preheader_min_chars: { step: "PREVIEW", label: "Pre-header" },
  preheader_max_chars: { step: "PREVIEW", label: "Pre-header" },
  disclaimer_drift: { step: "PREVIEW", label: "Disclaimer" },
  literal_price: { step: "PREVIEW", label: "Copy" },
  personalization_no_default: { step: "PREVIEW", label: "Copy" },
  liquid_unbalanced: { step: "PREVIEW", label: "Copy" },
  liquid_nesting: { step: "PREVIEW", label: "Copy" },
  plaintext_missing: { step: "PREVIEW", label: "Copy" },
};

export type FixTarget = { href: string; text: string };

export function fixTarget(campaignId: string, rule: string): FixTarget | null {
  const key = Object.keys(FIX_LINKS).find((k) => (k.endsWith("*") ? rule.startsWith(k.slice(0, -1)) : k === rule));
  if (!key) return null;
  const { step, fieldPath, label } = FIX_LINKS[key];
  const focus = fieldPath ? `?focus=${encodeURIComponent(fieldPath)}` : "";
  return {
    href: `/campaigns/${campaignId}/${STEP_TAB[step]}${focus}`,
    text: `Fix in Step ${stepIndex(step) + 1} · ${label}`,
  };
}
