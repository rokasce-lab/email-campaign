import type { DraftEmail, DraftNotifications } from "@/lib/schemas/copy-draft";

/**
 * One approved cell in wire form — what the model is asked to produce, so the
 * example teaches the exact shape. Notifications are the overrides only; the
 * derived rows come out of `resolveDraft`, exactly as they would for a draft.
 */
export type GoldCell = {
  touchpointKey: string;
  axisValues: Array<{ axisId: string; valueId: string }>;
  email: DraftEmail | null;
  notifications: Partial<DraftNotifications>;
};
