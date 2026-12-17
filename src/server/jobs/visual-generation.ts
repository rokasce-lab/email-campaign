import { z } from "zod";
import { generateVisual, type GenerateVisualOutcome } from "@/server/ai/visuals/generate-visual";

/**
 * One image for one slot, run by the job runner rather than inside the
 * request: an image call takes 10–60 s, longer than a proxy in front of the
 * app may wait, and the person can leave the page meanwhile.
 */
export const visualGenerationPayload = z.object({
  campaignId: z.string(),
  assetId: z.string(),
  actorId: z.string(),
  direction: z.string().max(2000),
  referenceAssetIds: z.array(z.string()).max(6),
  altText: z.string().optional(),
});
export type VisualGenerationPayload = z.infer<typeof visualGenerationPayload>;

export async function runVisualGeneration(raw: unknown): Promise<GenerateVisualOutcome> {
  const p = visualGenerationPayload.parse(raw);
  return generateVisual({
    assetId: p.assetId,
    actorId: p.actorId,
    direction: p.direction,
    referenceAssetIds: p.referenceAssetIds,
    altText: p.altText,
  });
}
