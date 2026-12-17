import type { TemplateSlotValues } from "@/lib/rules/team-rules";
import type { Badge, EmailBadge } from "@/lib/spec/badge";
import { NO_BADGE } from "@/lib/spec/schema";
import { slotTakes, type TemplateKitId } from "@/lib/template-kits";
import { kitFor } from "./kits";
import { contentBlock } from "./liquid";

/**
 * The team's template slots, applied to one email. Every slot fills in what
 * the campaign leaves open, and never overrides what it chose: the campaign's
 * own badge and footer come first. The result is ordinary assembly input, so
 * assembly and the validator read the same badge and footer, and assembly
 * stays the pure function it was.
 */

/** The slots this template has, with values it takes. Import refuses anything else; this keeps a rule saved for another template out. */
export function honouredSlots(kit: TemplateKitId, set: TemplateSlotValues): TemplateSlotValues {
  const slots = kitFor(kit).slots;
  return Object.fromEntries(
    Object.entries(set)
      .filter(([id, value]) => slots.some((s) => s.id === id && slotTakes(s, value)))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export type SlotInputs = {
  /** The campaign's badge pick: `NO_BADGE` when it chose to go without one, null when it picked none. */
  badge: EmailBadge | typeof NO_BADGE | null;
  /** Step 1's footer content block; null for a campaign made before Step 1 had one. */
  footer: string | null;
  /** The footer in Settings, for a campaign that names none. */
  settingsFooter: string;
  /** Shell blocks switched off under Admin → Email output. */
  shellBlocksOff: string[];
};

export type SlotApplied = { slots: TemplateSlotValues; badge: EmailBadge | null; footer: string; shellBlocksOff: string[] };

/**
 * With no slot set, everything comes back as it went in, byte for byte, so
 * every email made before the slots keeps its bytes and its fingerprint.
 */
export function applyTemplateSlots(kit: TemplateKitId, set: TemplateSlotValues, own: SlotInputs): SlotApplied {
  const slots = honouredSlots(kit, set);
  const badge = slots.badge && slots.badge !== "none" ? { kind: "built" as const, badge: slots.badge as Badge } : null;
  // A product's default footer comes before the one in Settings, which is the same for every product.
  const footer = own.footer || (slots.footer ? contentBlock(slots.footer) : (own.footer ?? own.settingsFooter));
  const blocks = Object.entries(slots).flatMap(([id, value]) => (id.startsWith("block:") ? [{ name: id.slice("block:".length), value }] : []));
  const shown = new Set(blocks.filter((b) => b.value === "shown").map((b) => b.name));
  const shellBlocksOff = [
    ...own.shellBlocksOff.filter((name) => !shown.has(name)),
    ...blocks.filter((b) => b.value === "left_out" && !own.shellBlocksOff.includes(b.name)).map((b) => b.name),
  ];
  return { slots, badge: own.badge === NO_BADGE ? null : (own.badge ?? badge), footer, shellBlocksOff };
}
