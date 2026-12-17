/**
 * One generated visual, end to end.
 *
 *   references (bytes + notes) ──► describer ──► prompt ──► image model
 *                                                              │
 *   step 2 (or brief.visualDirection), step 1, copy, header ───┘
 *                                                              ▼
 *                              sharp: crop to the slot's exact size, budget
 *                                                              ▼
 *                     storage `<slug>/generated/…` + asset_versions(source=ai)
 *                                                              ▼
 *                             ai_generations(purpose=visual) + archive + event
 *
 * Generation happens per slot on the Visuals tab, after copy is approved —
 * the brief only collects the inputs. Nothing here touches the brief or the
 * copy. The version lands as "waiting for approval" like an upload, and the
 * same designer + retention sign-off applies.
 */
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import {
  aiGenerations,
  assets,
  assetVersions,
  campaigns,
  contentItems,
  contentVersions,
} from "@/server/db/schema";
import { aiArchive, assetFilename, storage, storageKey } from "@/server/assets/store";
import { logEvent } from "@/server/workflow/engine";
import { closedFor } from "@/server/workflow/rights";
import { positionOf } from "@/server/workflow/states";
import { currentBriefVersion } from "@/server/actions/copy";
import { visualBrief } from "@/lib/spec/visuals";
import { appImageChannelOf } from "@/lib/spec/app-images";
import { SPECS } from "@/lib/schemas/asset-specs";
import type { AssetSpec } from "@/lib/schemas/types";
import { imageProvider } from "./provider";
import { composeWithoutModel, currentDescriber, VISUAL_PROMPT_VERSION, type DescribeInput, type ReferenceImage } from "./describe-references";
import { getConfig } from "@/server/config";
import { guidanceFor } from "@/server/ai/guidance";
import { teamRulesVersionInUse } from "@/server/rules/version";
import { directionFromDetails } from "./draft-description";

export type GenerateVisualArgs = {
  assetId: string;
  actorId: string;
  /** What the person typed; prefilled from the brief's visual direction. */
  direction: string;
  /** Reference assets (kind "reference") to show the describer. */
  referenceAssetIds: string[];
  /** Alt text for the version; defaults to the copy on visual or the direction. */
  altText?: string;
};

export type GenerateVisualOutcome =
  | {
      ok: true;
      versionId: string;
      versionNo: number;
      prompt: string;
      placeholder: boolean;
      model: string;
      costUsdMicros: number | null;
      latencyMs: number;
      describedReferences: number;
    }
  | { ok: false; error: string };

export async function generateVisual(args: GenerateVisualArgs): Promise<GenerateVisualOutcome> {
  const resolved = imageProvider();
  if (!resolved.ok) return { ok: false, error: resolved.reason };
  const provider = resolved.provider;

  const asset = await db.query.assets.findFirst({ where: eq(assets.id, args.assetId) });
  if (!asset) return { ok: false, error: "Asset not found" };
  if (asset.kind === "reference") return { ok: false, error: "A reference image is context; generate into an image slot instead." };
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, asset.campaignId) });
  if (!campaign) return { ok: false, error: "Campaign not found" };
  const closed = closedFor(positionOf(campaign), "approveAssets");
  if (closed) return { ok: false, error: closed };

  // Context: the brief and the approved copy the visual has to illustrate. A
  // campaign with the mind-map form adds its Email step 2 section and step 1.
  const briefVersion = await currentBriefVersion(asset.campaignId);
  const brief = briefVersion?.payload ?? null;

  const spec = SPECS[asset.kind];
  const size = spec.sizes[0];
  const target = size ? { width: size.width, height: size.height } : { width: 1200, height: 900 };

  // A modal or content card image is drawn from its own Step 2 section; every other slot is the email's.
  const step2 = briefVersion?.spec ? visualBrief(briefVersion.spec, appImageChannelOf(asset.kind) ?? "email") : null;
  const copyContext = await approvedCopyContext(asset.campaignId);
  // The product's own visual guidance and examples, or the rules in Settings when no page gives them.
  const { visualRules, visualExamples } = guidanceFor(await getConfig(), campaign.workstreamId);
  const typed = args.direction.trim() || step2?.description || brief?.visualDirection?.trim() || "";
  // Nobody has to write a prompt: an empty description is drafted from the details.
  const direction =
    typed ||
    (briefVersion?.spec
      ? await directionFromDetails({ spec: briefVersion.spec, requirement: step2?.requirement ?? "", visualRules, examples: visualExamples }, provider.usesPrompt)
      : "");
  const requirement = step2?.requirement || null;
  const context = step2?.context ?? [];
  // Only the hero carries a headline; a spot or an icon gets no room left for one.
  const copyOnVisual = asset.kind === "hero" ? (copyContext.copyOnVisual ?? (brief?.copyOnVisual?.trim() || null)) : null;
  const message = copyContext.header ?? (brief?.mainMessage?.trim() || null);

  // References the person chose, as bytes, from the references folder.
  const references = await loadReferences(asset.campaignId, args.referenceAssetIds);
  const slot = { kind: asset.kind, ...target };
  const input: DescribeInput = { direction, copyOnVisual, message, requirement, context, slot, references, visualRules, examples: visualExamples };

  // 1. Prompt. A model describes the references when one is available; the
  //    placeholder path composes from text alone.
  const started = Date.now();
  let prompt: string;
  let describeMeta: { model: string; inputTokens: number | null; outputTokens: number | null; costUsdMicros: number | null } | null = null;
  const describer = provider.usesPrompt ? currentDescriber() : ({ ok: false, reason: "placeholder" } as const);
  if (describer.ok) {
    try {
      const d = await describer.describe(input);
      prompt = d.prompt || composeWithoutModel(input);
      describeMeta = d.meta;
    } catch (e) {
      return { ok: false, error: `Describing the references failed: ${(e as Error).message}` };
    }
  } else {
    prompt = composeWithoutModel(input);
  }

  // 2. The image. GPT Image sits behind a content filter that rejects
  //    anything it reads as a minor — "a family at home" included. One retry
  //    with a people-free prompt turns most of those into a usable scene
  //    instead of a dead end; both attempts are archived.
  let result = await provider.generate({ prompt, target, label: asset.label });
  let retriedForSafety = false;
  if (!result.ok && isSafetyRejection(result.error)) {
    let safer = composeWithoutModel({ ...input, noPeople: true });
    if (describer.ok) {
      try {
        const d = await describer.describe({ ...input, noPeople: true });
        if (d.prompt) safer = d.prompt;
        if (describeMeta && d.meta) {
          describeMeta = {
            model: d.meta.model,
            inputTokens: sumCost(describeMeta.inputTokens, d.meta.inputTokens),
            outputTokens: sumCost(describeMeta.outputTokens, d.meta.outputTokens),
            costUsdMicros: sumCost(describeMeta.costUsdMicros, d.meta.costUsdMicros),
          };
        }
      } catch {
        // fall through with the composed prompt
      }
    }
    const first = result.error;
    result = await provider.generate({ prompt: safer, target, label: asset.label });
    if (result.ok) {
      prompt = safer;
      retriedForSafety = true;
    } else {
      result = { ...result, error: `${result.error} (first attempt: ${first})` };
    }
  }
  const parent = await db
    .insert(aiGenerations)
    .values({
      campaignId: asset.campaignId,
      purpose: "visual",
      model: provider.name,
      promptVersion: VISUAL_PROMPT_VERSION,
      teamRulesVersion: await teamRulesVersionInUse(),
      // Both calls' usage, summed: the describer's text tokens and the image
      // model's image tokens are one generation to the person paying for it.
      inputTokens: sumCost(describeMeta?.inputTokens ?? null, result.ok ? result.meta.inputTokens : null),
      outputTokens: sumCost(describeMeta?.outputTokens ?? null, result.ok ? result.meta.outputTokens : null),
      costUsd: sumCost(describeMeta?.costUsdMicros ?? null, result.ok ? result.meta.costUsdMicros : null),
      latencyMs: Date.now() - started,
      error: result.ok ? null : result.error,
    })
    .returning();
  const generation = parent[0];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const requestKey = `visual/${campaign.slug}/${stamp}-${generation.id}.request.json`;
  await aiArchive.put(
    requestKey,
    Buffer.from(
      JSON.stringify(
        {
          assetId: asset.id,
          slot,
          visualRules,
          visualExamples,
          direction,
          directionDrafted: !typed && Boolean(direction),
          requirement,
          context,
          copyOnVisual,
          message,
          references: references.map((r) => ({ mime: r.mime, bytes: r.bytes.byteLength, note: r.note })),
          describer: describeMeta ? { model: describeMeta.model } : null,
          prompt,
          retriedForSafety,
          provider: provider.name,
        },
        null,
        2,
      ),
    ),
  );
  if (!result.ok) {
    await aiArchive.put(`visual/${campaign.slug}/${stamp}-${generation.id}.response.json`, Buffer.from(JSON.stringify({ error: result.error }, null, 2)));
    await db.update(aiGenerations).set({ requestKey }).where(eq(aiGenerations.id, generation.id));
    await logEvent({ campaignId: asset.campaignId, actorId: args.actorId, type: "ai.visual_failed", payload: { assetId: asset.id, detail: result.error } });
    return { ok: false, error: result.error };
  }
  const responseKey = `visual/${campaign.slug}/${stamp}-${generation.id}.response.json`;
  await aiArchive.put(responseKey, Buffer.from(JSON.stringify(result.meta.raw, null, 2)));

  // 3. Fit the slot exactly. Models render 1024/1536-pixel frames; the slot is
  //    a fixed box in a fixed-width email, so crop to it rather than let a
  //    mail client scale.
  const fitted = await fitToSlot(result.bytes, spec, target);
  if (!fitted.ok) {
    await db.update(aiGenerations).set({ requestKey, responseKey, error: fitted.error }).where(eq(aiGenerations.id, generation.id));
    return { ok: false, error: fitted.error };
  }

  // 4. Store under generated/ and write the version.
  const filename = assetFilename({ asset, campaign, width: fitted.width, height: fitted.height, ext: fitted.ext, ai: true });
  const key = storageKey(campaign.slug, filename, fitted.bytes, "generated");
  await storage.put(key, fitted.bytes);

  const previous = await db.query.assetVersions.findMany({ where: eq(assetVersions.assetId, asset.id) });
  const altText = (args.altText?.trim() || copyOnVisual || direction || asset.label).slice(0, 125);
  const [version] = await db
    .insert(assetVersions)
    .values({
      assetId: asset.id,
      versionNo: previous.length + 1,
      storageKey: key,
      altText,
      width: fitted.width,
      height: fitted.height,
      bytes: fitted.bytes.byteLength,
      mime: fitted.mime,
      filename,
      source: "ai",
      aiGenerationId: generation.id,
      promptUsed: prompt,
      createdBy: args.actorId,
    })
    .returning();

  await db.update(assets).set({ currentVersionId: version.id, status: "in_review" }).where(eq(assets.id, asset.id));
  await db.update(aiGenerations).set({ requestKey, responseKey }).where(eq(aiGenerations.id, generation.id));
  await logEvent({
    campaignId: asset.campaignId,
    actorId: args.actorId,
    type: "asset.version_created",
    payload: { assetId: asset.id, versionNo: version.versionNo, filename, source: "ai", model: provider.name, placeholder: provider.placeholder },
  });

  return {
    ok: true,
    versionId: version.id,
    versionNo: version.versionNo,
    prompt,
    placeholder: provider.placeholder,
    model: provider.name,
    costUsdMicros: sumCost(describeMeta?.costUsdMicros ?? null, result.meta.costUsdMicros),
    latencyMs: Date.now() - started,
    describedReferences: describer.ok ? references.length : 0,
  };
}

/** Azure/OpenAI phrase the filter with; the gateway forwards the text. */
export function isSafetyRejection(error: string): boolean {
  return /safety system|content policy|content_filter|content filter|moderation/i.test(error);
}

function sumCost(a: number | null, b: number | null): number | null {
  if (a == null && b == null) return null;
  return (a ?? 0) + (b ?? 0);
}

/** The approved email's header and copy on visual, if the copy stage produced them. */
async function approvedCopyContext(campaignId: string): Promise<{ header: string | null; copyOnVisual: string | null }> {
  const rows = await db.query.contentItems.findMany({
    where: and(eq(contentItems.campaignId, campaignId), eq(contentItems.channel, "email")),
  });
  // Approved copy first; before the copy gate, whatever the writer has so far.
  const items = [...rows.filter((i) => i.status === "approved"), ...rows.filter((i) => i.status !== "approved")];
  for (const item of items) {
    if (!item.currentVersionId) continue;
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) });
    const payload = version?.payload;
    if (!payload || payload.channel !== "email") continue;
    const header = payload.header?.text?.trim() || null;
    const cov = payload.copyOnVisual?.text?.trim() || null;
    if (header || cov) return { header, copyOnVisual: cov };
  }
  return { header: null, copyOnVisual: null };
}

async function loadReferences(campaignId: string, ids: string[]): Promise<ReferenceImage[]> {
  if (ids.length === 0) return [];
  const rows = await db.query.assets.findMany({ where: and(eq(assets.campaignId, campaignId), eq(assets.kind, "reference")) });
  const out: ReferenceImage[] = [];
  for (const row of rows) {
    if (!ids.includes(row.id) || !row.currentVersionId) continue;
    const version = await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, row.currentVersionId) });
    if (!version) continue;
    try {
      const bytes = await storage.get(version.storageKey);
      out.push({ ...(await forVision(bytes, version.mime)), note: row.label === version.filename ? "" : row.label });
    } catch {
      // A reference whose file is gone is skipped, not fatal.
    }
  }
  return out;
}

/**
 * What the vision model is shown: the reference shrunk to fit 1024 px and
 * re-encoded as JPEG. A 5 MB phone screenshot as base64 is slow and can be
 * refused outright; the mood, palette and composition survive at this size.
 */
async function forVision(bytes: Buffer, mime: string): Promise<{ bytes: Buffer; mime: string }> {
  try {
    const small = await sharp(bytes).resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    return { bytes: small, mime: "image/jpeg" };
  } catch {
    return { bytes, mime };
  }
}

type Fitted =
  | { ok: true; bytes: Buffer; width: number; height: number; mime: "image/png" | "image/jpeg"; ext: "png" | "jpg" }
  | { ok: false; error: string };

/**
 * Exact slot dimensions, inside the byte budget. PNG first; if the slot allows
 * JPEG and the PNG is over budget, JPEG at descending quality. A slot with no
 * fixed size keeps the model's frame.
 */
async function fitToSlot(bytes: Buffer, spec: AssetSpec, target: { width: number; height: number }): Promise<Fitted> {
  const base = spec.sizes.length
    ? sharp(bytes).resize(target.width, target.height, { fit: "cover", position: sharp.strategy.attention })
    : sharp(bytes);
  const png = await base.clone().png({ compressionLevel: 9 }).toBuffer();
  const meta = await sharp(png).metadata();
  const width = meta.width ?? target.width;
  const height = meta.height ?? target.height;
  if (png.byteLength <= spec.maxBytes && spec.mime.includes("image/png"))
    return { ok: true, bytes: png, width, height, mime: "image/png", ext: "png" };
  // A PNG-only slot (the 500 KB app images) gets a palette PNG before giving up.
  if (spec.mime.includes("image/png") && !spec.mime.includes("image/jpeg")) {
    for (const quality of [90, 75]) {
      const small = await base.clone().png({ palette: true, quality, compressionLevel: 9 }).toBuffer();
      if (small.byteLength <= spec.maxBytes) return { ok: true, bytes: small, width, height, mime: "image/png", ext: "png" };
    }
  }
  if (spec.mime.includes("image/jpeg")) {
    for (const quality of [88, 80, 72, 64]) {
      const jpg = await base.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
      if (jpg.byteLength <= spec.maxBytes) return { ok: true, bytes: jpg, width, height, mime: "image/jpeg", ext: "jpg" };
    }
  }
  return {
    ok: false,
    error: `The generated image is ${(png.byteLength / 1024).toFixed(0)} KB after fitting; the ${target.width}×${target.height} slot allows ${(spec.maxBytes / 1024).toFixed(0)} KB. Try a simpler scene.`,
  };
}
