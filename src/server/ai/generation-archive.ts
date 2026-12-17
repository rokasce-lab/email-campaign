/**
 * The metering side of a generation: one `ai_generations` row per call with
 * its tokens and cost, and the request/response pair in archive storage.
 */
import { and, desc, eq } from "drizzle-orm";
import { envNumber } from "@/server/env";
import { db } from "@/server/db";
import { aiGenerations } from "@/server/db/schema";
import type { GenerateRequest, GenerateResult } from "./provider";
import { aiArchive } from "@/server/assets/store";
import { teamRulesVersionInUse } from "@/server/rules/version";

export async function latestGenerationId(campaignId: string): Promise<string | null> {
  const row = await db.query.aiGenerations.findFirst({
    where: and(eq(aiGenerations.campaignId, campaignId)),
    orderBy: [desc(aiGenerations.createdAt)],
  });
  return row?.id ?? null;
}

/**
 * What this call cost, in millionths of a dollar, or null if it cannot be
 * known. A gateway may price the call itself — Nexos reports
 * `nexos_credits_cost` — and its own number beats any table we keep. Failing
 * that, per-million-token rates can be configured.
 */
export function costMicros(meta: Extract<GenerateResult, { ok: true }>["meta"] | null): number | null {
  if (!meta) return null;
  const reported = meta.rawUsage?.["nexos_credits_cost"];
  if (typeof reported === "number" && Number.isFinite(reported)) return Math.round(reported * 1_000_000);
  // Optional operator-set rates; `15-usd` reads as 15 (see env.ts).
  let inRate: number | undefined;
  let outRate: number | undefined;
  try {
    inRate = envNumber("AI_PRICE_INPUT_PER_MTOK");
    outRate = envNumber("AI_PRICE_OUTPUT_PER_MTOK");
  } catch {
    return null;
  }
  if (inRate === undefined || outRate === undefined) return null;
  const dollars = (meta.inputTokens * inRate + meta.outputTokens * outRate) / 1_000_000;
  return Math.round(dollars * 1_000_000);
}

/**
 * Writes the metering row and the payload pair. The payloads go to storage
 * rather than into SQLite: they are large, write-once and read almost never.
 */
export async function archive(args: {
  campaignId: string;
  purpose: "copy_draft" | "copy_revision";
  request: GenerateRequest;
  result: GenerateResult;
  model: string;
  error: string | null;
  parentGenerationId: string | null;
  chunkLabel?: string;
}): Promise<string> {
  const meta = args.result.ok ? args.result.meta : null;
  const [row] = await db
    .insert(aiGenerations)
    .values({
      campaignId: args.campaignId,
      purpose: args.purpose,
      model: args.model,
      promptVersion: meta?.promptVersion ?? "n/a",
      teamRulesVersion: await teamRulesVersionInUse(),
      inputTokens: meta?.inputTokens ?? null,
      outputTokens: meta?.outputTokens ?? null,
      cacheReadTokens: meta?.cacheReadTokens ?? null,
      costUsd: costMicros(meta),
      latencyMs: meta?.latencyMs ?? null,
      stopReason: meta?.stopReason ?? (args.result.ok ? null : (args.result.stopReason ?? null)),
      parentGenerationId: args.parentGenerationId,
      error: args.error,
    })
    .returning();

  const prefix = args.chunkLabel ? `${args.campaignId}/${row.id}/${args.chunkLabel}` : `${args.campaignId}/${row.id}`;
  const requestKey = `${prefix}/request.json`;
  const responseKey = `${prefix}/response.json`;
  try {
    await aiArchive.put(requestKey, Buffer.from(JSON.stringify(args.request, null, 2)));
    await aiArchive.put(responseKey, Buffer.from(JSON.stringify(args.result, null, 2)));
    await db.update(aiGenerations).set({ requestKey, responseKey }).where(eq(aiGenerations.id, row.id));
  } catch {
    // A failed archive write must not lose the generation itself — the metering
    // row is already committed and the keys stay null, which is visible.
  }
  return row.id;
}
