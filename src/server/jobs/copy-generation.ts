import { z } from "zod";
import { generateCopy, type GenerateOutcome, type GenerationProgress } from "@/server/ai/generate-copy";

/**
 * The copy-generation job. The payload is everything `generateCopy` needs and
 * nothing a request would have supplied: the actor is an id, not a session.
 */
export const copyGenerationPayload = z.object({
  campaignId: z.string().min(1),
  actorId: z.string().min(1),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("campaign") }),
    z.object({ kind: z.literal("touchpoint"), touchpointKey: z.string().min(1) }),
    z.object({
      kind: z.literal("emailGroup"),
      touchpointKey: z.string().min(1),
      groupTuple: z.record(z.string(), z.string()),
    }),
    z.object({
      kind: z.literal("groups"),
      groups: z
        .array(
          z.object({
            touchpointKey: z.string().min(1),
            groupTuple: z.record(z.string(), z.string()),
          }),
        )
        .min(1),
    }),
    z.object({
      kind: z.literal("field"),
      touchpointKey: z.string().min(1),
      variantKey: z.string(),
      path: z.string().min(1),
    }),
  ]),
  instruction: z.string().max(2000).optional(),
});

export async function runCopyGeneration(
  raw: unknown,
  progress: (p: GenerationProgress) => Promise<void>,
): Promise<GenerateOutcome> {
  const payload = copyGenerationPayload.parse(raw);
  return generateCopy({ ...payload, onProgress: progress });
}
