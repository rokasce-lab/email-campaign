import { kitFor } from "./kits";
import { createHash } from "node:crypto";
import type { Badge } from "@/lib/spec/badge";
import type { TemplateKitId } from "@/lib/template-kits";
import { presetById } from "@/lib/schemas/brief-presets";
import { decodeVariantKey, encodeVariantKey } from "@/lib/schemas/variant-key";

/**
 * One email that goes out. A spec campaign sends one email per send: its DP
 * cell is branched into the main cell's render, not rendered on its own.
 */
export type Send<I> = { main: I; dp: I | null };

type Cell = { touchpointKey: string; variantKey: string };

export const PRICING_AXIS = presetById("pricing")!.axis.key;

const isDp = (cell: Cell) => decodeVariantKey(cell.variantKey)[PRICING_AXIS] === "dp";

/** The variant with the pricing axis left out: what a main cell and its DP cell share. */
export function sendVariantKey(variantKey: string): string {
  const { [PRICING_AXIS]: _pricing, ...rest } = decodeVariantKey(variantKey);
  return encodeVariantKey(rest);
}

const sendKey = (cell: Cell) => `${cell.touchpointKey}#${sendVariantKey(cell.variantKey)}`;

/** Pairs every main cell with its DP sibling, in the order the main cells come. */
export function groupSends<I extends Cell>(items: I[]): Send<I>[] {
  const dpBySend = new Map(items.filter(isDp).map((i) => [sendKey(i), i]));
  return items
    .filter((i) => !isDp(i))
    .map((main) => ({ main, dp: dpBySend.get(sendKey(main)) ?? null }));
}

/**
 * Everything an email's bytes are built from. Assembly stores the fingerprint
 * with the render; the render is current while the same inputs, read again,
 * give the same fingerprint.
 */
export type RenderInputs = {
  mainVersionId: string;
  dpVersionId: string | null;
  templateKey: string;
  templateSource: string | null;
  /** The brief version carries the deal, the spec and its content blocks. */
  briefVersionId: string;
  disclaimer: string | null;
  hero: { versionId: string; slot: unknown } | null;
  /** Null where an icon is not approved yet: its place decides which bullet each later icon sits beside. */
  icons: Array<{ versionId: string; slot: unknown } | null>;
  /** Present only with an approved spot image, so existing renders stay current. */
  spot?: { versionId: string; slot: unknown };
  footer: string;
  /** Present only when an admin switched a shell block off, so existing renders stay current. */
  shellBlocksOff?: string[];
  /** Present only for a colour other than the export's red, so existing renders stay current. */
  ctaColour?: string;
  /** Present only when the spec picked a badge the app has a design for, so existing renders stay current. */
  badge?: Badge;
  /** Present only for a product on a template other than NordVPN's, so existing renders stay current. */
  kit?: TemplateKitId;
  /** Present only for a product whose DP attribute is not vpn_user, so existing renders stay current. */
  dpAttribute?: string;
  /**
   * The team's template slots the email was built with, as its template
   * honours them. Present only when a rule sets one, so existing renders stay
   * current; a slot set or changed makes renders built without it stale.
   */
  templateSlots?: Record<string, string>;
};

export const renderFingerprint = (inputs: RenderInputs): string =>
  createHash("sha256").update(JSON.stringify(inputs)).digest("hex");

/** The button colour as the fingerprint keeps it: none when it is the template's own, which changes no byte. */
export const fingerprintCtaColour = (kit: string, colour: string | undefined): string | undefined =>
  colour && colour.toUpperCase() !== kitFor(kit).buttonColour.toUpperCase() ? colour : undefined;
