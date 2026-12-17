import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { aiGenerations } from "@/server/db/schema";
import type { GenerateRequest, GenerateResult, OtherSend } from "./provider";
import type { CopyPayload } from "@/lib/schemas/copy";
import {
  cellKey,
  encodeVariantKey,
  variantDisplayLabel,
  variantTuples,
  type VariantTuple,
} from "@/lib/schemas/variant-key";
import { resolveDraft } from "@/server/copy/resolve-draft";
import type { Chunk } from "@/server/ai/plan-chunks";
import { PROMPT_VERSION } from "@/server/ai/prompt";
import { teamRulesVersionInUse } from "@/server/rules/version";
import type { CopyDraftPackage } from "@/lib/schemas/copy-draft";
import {
  axesFor,
  touchpointsFor,
  type BriefPayload,
} from "@/lib/schemas/brief";
import { archive, costMicros } from "./generation-archive";
import type { GenerationProgress } from "./generate-copy";

type ChunkDone = GenerationProgress["chunksDone"][number];

/**
 * Issues the chunks in send order and merges them into one response.
 *
 * **Sequential, on purpose.** Each chunk's request carries the subjects and
 * headers the earlier chunks produced, which is the only way a reminder can
 * escalate from the send before it rather than reach for the same line. The
 * first chunk also writes the prompt-cache prefix the rest read.
 *
 * **One parent row, one child per chunk.** N chunks are N billable calls.
 *
 * **All or nothing.** A chunk that fails fails the run, and nothing is written.
 * `writeCopyVersion` voids the copy approval when it touches an approved item,
 * so writing chunk 1 and then failing chunk 3 would revert a campaign on behalf
 * of a generation that never completed.
 */
export async function runChunks(args: {
  provider: { name: string; generate: (r: GenerateRequest) => Promise<GenerateResult> };
  request: GenerateRequest;
  brief: BriefPayload;
  chunks: Chunk[];
  campaignId: string;
  purpose: "copy_draft" | "copy_revision";
  previous: Map<string, CopyPayload>;
  onProgress?: (p: GenerationProgress) => Promise<void> | void;
}): Promise<{ result: GenerateResult; parentId: string | null; done: ChunkDone[]; costMicros: number | null }> {
  const { provider, request, brief, chunks, campaignId, purpose } = args;
  const started = Date.now();
  const done: ChunkDone[] = [];

  if (chunks.length === 0)
    return { parentId: null, done, costMicros: null, result: { ok: false, reason: "error", detail: "The brief declares no sends to generate." } };

  const tps = touchpointsFor(brief);
  const label = (chunk: Chunk) =>
    chunk.touchpointKeys.map((k) => tps.find((t) => t.key === k)?.name || k).join(", ") +
    (Object.keys(chunk.axisFilter).length ? ` (${Object.values(chunk.axisFilter).flat().join(", ")})` : "");

  // What earlier sends say, for the prompt: written this run first, else the
  // current draft, else just the name.
  const writtenEmails = new Map<string, CopyPayload>();
  const otherSendsFor = (chunk: Chunk): OtherSend[] => {
    const sends = tps.filter((t) => t.scope === "touchpoint");
    return tps
      .filter((t) => !chunk.touchpointKeys.includes(t.key))
      .map((t) => {
        const cells = (source: Map<string, CopyPayload>) =>
          variantTuples(axesFor(brief))
            .map((tuple) => ({ tuple, payload: source.get(cellKey(t.key, encodeVariantKey(tuple), "email")) }))
            .filter((x): x is { tuple: VariantTuple; payload: CopyPayload } => Boolean(x.payload))
            .flatMap(({ tuple, payload }) => {
              if (payload.channel !== "email") return [];
              return [{
                variantLabel: variantDisplayLabel(axesFor(brief), encodeVariantKey(tuple)),
                subject: payload.subjectOptions[payload.subjectChosen]?.text ?? "",
                header: payload.header.text,
                preheader: payload.preheader.text,
              }];
            });
        const fromRun = cells(writtenEmails);
        const fromDraft = fromRun.length ? [] : cells(args.previous);
        const position = sends.findIndex((s) => s.key === t.key);
        return {
          touchpointKey: t.key,
          name: t.name,
          timing: t.timing,
          position: position >= 0 ? position + 1 : null,
          count: sends.length,
          state: fromRun.length ? "written_this_run" : fromDraft.length ? "current_draft" : "unwritten",
          cells: fromRun.length ? fromRun : fromDraft,
        } satisfies OtherSend;
      });
  };

  const requestFor = (chunk: Chunk): GenerateRequest => ({
    ...request,
    targetTouchpointKeys: chunk.touchpointKeys,
    axisFilter: Object.keys(chunk.axisFilter).length ? chunk.axisFilter : undefined,
    otherSends: otherSendsFor(chunk),
  });

  const parent =
    chunks.length > 1
      ? (await db.insert(aiGenerations).values({ campaignId, purpose, model: provider.name, promptVersion: PROMPT_VERSION, teamRulesVersion: await teamRulesVersionInUse(), parentGenerationId: request.parentGenerationId ?? null }).returning())[0]
      : null;

  const outcomes: Array<{ chunk: Chunk; result: GenerateResult }> = [];
  let cost = 0;
  let costKnown = false;
  for (const [index, chunk] of chunks.entries()) {
    await args.onProgress?.({ phase: "writing", chunkIndex: index, chunkCount: chunks.length, chunkLabel: label(chunk), chunksDone: done });
    const chunkRequest = requestFor(chunk);
    const result = await provider.generate(chunkRequest);
    if (parent)
      await archive({ campaignId, purpose, request: chunkRequest, result, model: provider.name, error: result.ok ? null : result.detail, parentGenerationId: parent.id, chunkLabel: `chunk-${index + 1}` });
    outcomes.push({ chunk, result });
    if (!result.ok) break;

    const c = costMicros(result.meta);
    if (c != null) { cost += c; costKnown = true; }
    done.push({ label: label(chunk), latencyMs: result.meta.latencyMs, inputTokens: result.meta.inputTokens, outputTokens: result.meta.outputTokens, cacheReadTokens: result.meta.cacheReadTokens });

    // Resolve just enough of this chunk for the next one to see its subjects.
    const partial = resolveDraft(brief, result.pkg, { cells: chunk.cells.filter((x) => x.block === "email") });
    for (const [key, payload] of partial.byCell) if (payload.channel === "email") writtenEmails.set(key, payload);
  }

  const failed = outcomes.filter((o) => !o.result.ok);
  if (failed.length) {
    const detail = failed
      .map((o) => {
        const r = o.result as Extract<GenerateResult, { ok: false }>;
        return `${label(o.chunk)}: ${r.reason} — ${r.detail}`;
      })
      .join("; ");
    const first = failed[0].result as Extract<GenerateResult, { ok: false }>;
    if (parent) await db.update(aiGenerations).set({ error: detail, latencyMs: Date.now() - started }).where(eq(aiGenerations.id, parent.id));
    return { parentId: parent?.id ?? null, done, costMicros: costKnown ? cost : null, result: { ok: false, reason: first.reason, detail, stopReason: first.stopReason } };
  }

  const ok = outcomes.map((o) => o.result as Extract<GenerateResult, { ok: true }>);
  if (!parent) return { parentId: null, done, costMicros: costKnown ? cost : null, result: ok[0] };

  const merged: CopyDraftPackage = {
    cells: ok.flatMap((r) => r.pkg.cells),
    rationale: ok.map((r) => r.pkg.rationale).filter(Boolean).join(" "),
    changeNotes: ok.flatMap((r) => r.pkg.changeNotes),
  };
  const sum = (pick: (m: (typeof ok)[number]["meta"]) => number) => ok.reduce((t, r) => t + pick(r.meta), 0);
  const totals = { inputTokens: sum((m) => m.inputTokens), outputTokens: sum((m) => m.outputTokens), cacheReadTokens: sum((m) => m.cacheReadTokens) };
  const latencyMs = Date.now() - started;

  await db
    .update(aiGenerations)
    .set({ ...totals, latencyMs, costUsd: costKnown ? cost : null, stopReason: ok[ok.length - 1].meta.stopReason })
    .where(eq(aiGenerations.id, parent.id));

  return {
    parentId: parent.id,
    done,
    costMicros: costKnown ? cost : null,
    result: {
      ok: true,
      pkg: merged,
      meta: {
        model: ok[0].meta.model,
        promptVersion: `${ok[0].meta.promptVersion}+${chunks.length}chunks`,
        ...totals,
        latencyMs,
        stopReason: ok[ok.length - 1].meta.stopReason,
        rawUsage: { chunks: ok.map((r) => r.meta.rawUsage ?? null) },
      },
    },
  };
}
