import { ASSET_KIND_LABELS } from "@/lib/schemas/asset-specs";
import type { AppImageKind, AssetKind } from "@/lib/schemas/types";
import { CARD_VISUALS, type CampaignSpec } from "./schema";
import { visualsFor } from "./visuals";

export type AppImageChannel = "modal" | "content_card";
type CardVisual = (typeof CARD_VISUALS)[number];

/** The image slot a message's Step 2 visual choice asks for. */
const SLOT_FOR: Record<AppImageChannel, Record<CardVisual, AppImageKind>> = {
  modal: { standard: "modal_standard", image_only: "modal_image_only" },
  content_card: { standard: "card_standard", image_only: "card_image_only" },
};

const CHANNEL_OF: Record<AppImageKind, AppImageChannel> = {
  modal_standard: "modal",
  modal_image_only: "modal",
  card_standard: "content_card",
  card_image_only: "content_card",
};

/** The message an app image belongs to, or null for an email image or a reference. */
export const appImageChannelOf = (kind: AssetKind): AppImageChannel | null =>
  kind in CHANNEL_OF ? CHANNEL_OF[kind as AppImageKind] : null;

export type AppImageSlot = { channel: AppImageChannel; kind: AppImageKind; label: string };

/**
 * The modal and content card images the spec asks for: one per ticked message
 * whose Step 2 picks Standard or Image only. "No visual needed", no pick and
 * Other (no size to hold it to) ask for none.
 */
export function appImageSlots(spec: CampaignSpec): AppImageSlot[] {
  return (Object.keys(SLOT_FOR) as AppImageChannel[]).flatMap((channel) => {
    if (!spec.details.channels.includes(channel)) return [];
    const v = visualsFor(spec, channel);
    const choice = v.requirement?.choice ?? "";
    if (v.noVisual || !(CARD_VISUALS as readonly string[]).includes(choice)) return [];
    const kind = SLOT_FOR[channel][choice as CardVisual];
    return [{ channel, kind, label: ASSET_KIND_LABELS[kind].replace(/\s*\(.*\)$/, "") }];
  });
}

/** Each message's approved image version, from the slot its visual choice asks for now. */
export type AppImages = Partial<Record<AppImageChannel, string>>;

export function approvedAppImages(
  spec: CampaignSpec,
  rows: Array<{ kind: AssetKind; status: string; version: { id: string } | null }>,
): AppImages {
  return Object.fromEntries(
    appImageSlots(spec).flatMap(({ channel, kind }) => {
      const row = rows.find((r) => r.kind === kind && r.status === "approved" && r.version);
      return row ? [[channel, row.version!.id]] : [];
    }),
  );
}
