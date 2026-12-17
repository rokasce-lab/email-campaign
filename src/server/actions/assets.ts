"use server";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { EMAIL_ICONS, EMAIL_ICON_SIZE, type EmailIcon } from "@/lib/email-icons";
import { userError } from "@/server/user-error";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/server/db";
import { aiGenerations, assets, assetVersions, brazeImages, campaigns, comments } from "@/server/db/schema";
import { requireUser } from "@/server/auth";
import { requireRightOn } from "@/server/workflow/require-right";
import type { AssetKind, AssetSpec } from "@/lib/schemas/types";
import { GIF_MAX_BYTES, SPECS, sizesText } from "@/lib/schemas/asset-specs";
import { fetchBrazeImage } from "@/server/assets/braze-image-url";
import { getConfig } from "@/server/config";
import { assetFilename, storage, storageKey } from "@/server/assets/store";
import { logEvent } from "@/server/workflow/engine";
import type { GenerateVisualOutcome } from "@/server/ai/visuals/generate-visual";
import { enqueue, latestImageJob } from "@/server/jobs/queue";
import { startJobRunner, wakeJobRunner } from "@/server/jobs/runner";
import type { VisualGenerationPayload } from "@/server/jobs/visual-generation";
import { imageProviderStatus } from "@/server/ai/visuals/provider";
import { currentDescriber } from "@/server/ai/visuals/describe-references";
import { suggestIcons } from "@/server/ai/visuals/suggest-icons";
import { currentBriefVersion, itemsForCampaign } from "@/server/actions/copy";
import { visualBrief } from "@/lib/spec/visuals";
import { appImageChannelOf, appImageSlots } from "@/lib/spec/app-images";
import { templateFor } from "@/server/templates/registry";
import { emailIconBullets, missingSlots } from "@/server/templates/image-slots";

/**
 * Assets — upload only in Phase 1. Designers keep their current process; this
 * records what they produced, enforces the specs mechanically and versions it.
 *
 * The specs are enforced in code, not by convention: an image outside its slot
 * dimensions or over its byte budget cannot reach `approved`, so a broken
 * layout or a 2 MB GIF cannot reach a customer through this tool.
 */
export async function createAssetSlot(
  campaignId: string,
  kind: AssetKind,
  label: string,
): Promise<void> {
  const user = await requireUser();
  await requireRightOn(campaignId, user.role, "uploadAssets");
  await insertSlot(campaignId, kind, label, user.id);
  revalidatePath(`/campaigns/${campaignId}/visuals`);
}

async function insertSlot(campaignId: string, kind: AssetKind, label: string, actorId: string): Promise<void> {
  await db.insert(assets).values({ campaignId, kind, label, status: "pending" });
  await logEvent({ campaignId, actorId, type: "asset.slot_created", payload: { kind, label } });
}

export async function uploadAssetVersion(formData: FormData): Promise<void> {
  const user = await requireUser();
  const assetId = String(formData.get("assetId") ?? "");
  const altText = String(formData.get("altText") ?? "").trim();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0)
    throw userError("Choose a file to upload");
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, asset.kind === "reference" ? "references" : "uploadAssets");
  await storeAssetVersion({ asset, file, altText, userId: user.id });
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/**
 * Puts one of the team's icons in a bullet icon slot, as a new version of the
 * slot. The icon set is the team's own approved artwork, so the slot is
 * approved with it; its label becomes the alt text. The file is named after
 * the icon, so two bullets with the same icon share one address and one copy
 * in the Braze media library.
 */
export async function pickLibraryIcon(assetId: string, iconId: string): Promise<void> {
  const user = await requireUser();
  const icon = EMAIL_ICONS.find((i) => i.id === iconId);
  if (!icon) throw userError("That icon is not in the team's set");
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  if (asset.kind !== "icon") throw userError("Only a bullet icon slot takes an icon from the team's set");
  await requireRightOn(asset.campaignId, user.role, "uploadAssets");
  await putTeamIcon(asset, icon, user.id, "approved");
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/**
 * Writes a team icon as the slot's new version. A person's pick is approved
 * with it; a suggestion waits in review for the designer to confirm. An icon
 * an admin marked as already in Braze points at that address.
 */
async function putTeamIcon(
  asset: typeof assets.$inferSelect,
  icon: EmailIcon,
  actorId: string,
  status: "approved" | "in_review",
): Promise<void> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, asset.campaignId) });
  if (!campaign) throw userError("Campaign not found");

  const current = asset.currentVersionId
    ? await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, asset.currentVersionId) })
    : null;
  const filename = `${icon.id}.png`;
  if (current?.source === "library_reuse" && current.filename === filename) {
    if (asset.status !== status) await db.update(assets).set({ status }).where(eq(assets.id, asset.id));
    return;
  }

  const bytes = await readFile(path.join(process.cwd(), "public", icon.src));
  const key = storageKey(campaign.slug, filename, bytes);
  await storage.put(key, bytes);
  const { teamIconUrls } = await getConfig();
  await addVersion(
    asset,
    {
      storageKey: key,
      publicUrl: teamIconUrls[icon.id] ?? null,
      altText: icon.label,
      width: EMAIL_ICON_SIZE,
      height: EMAIL_ICON_SIZE,
      bytes: bytes.byteLength,
      mime: "image/png",
      filename,
      source: "library_reuse",
    },
    status,
    actorId,
  );
}

type NewVersion = Omit<typeof assetVersions.$inferInsert, "id" | "assetId" | "versionNo" | "createdBy" | "createdAt">;

/** Writes the slot's next version and makes it the current one, at `status`. Returns the version's id. */
async function addVersion(
  asset: typeof assets.$inferSelect,
  values: NewVersion,
  status: typeof assets.$inferSelect.status,
  actorId: string,
): Promise<string> {
  const previous = await db.query.assetVersions.findMany({ where: eq(assetVersions.assetId, asset.id) });
  const [version] = await db
    .insert(assetVersions)
    .values({ ...values, assetId: asset.id, versionNo: previous.length + 1, createdBy: actorId })
    .returning();
  await db.update(assets).set({ currentVersionId: version.id, status }).where(eq(assets.id, asset.id));
  await logEvent({
    campaignId: asset.campaignId,
    actorId,
    type: "asset.version_created",
    payload: { assetId: asset.id, versionNo: version.versionNo, filename: version.filename },
  });
  return version.id;
}

/**
 * A reference image attached to the brief: what the visual should look like,
 * for the designer now and for image generation later. One step — the slot is
 * created and the file stored together — and never a gate: references are not
 * required, not approved and not assembled.
 */
export async function uploadReferenceImage(formData: FormData): Promise<{ id: string }> {
  const user = await requireUser();
  const campaignId = String(formData.get("campaignId") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0)
    throw userError("Choose an image to upload");
  await requireRightOn(campaignId, user.role, "references");

  const [asset] = await db
    .insert(assets)
    .values({
      campaignId,
      kind: "reference",
      label: note || file.name,
      status: "approved",
    })
    .returning();
  await logEvent({
    campaignId,
    actorId: user.id,
    type: "asset.slot_created",
    payload: { kind: "reference", label: asset.label },
  });
  await storeAssetVersion({ asset, file, altText: note || file.name, userId: user.id });
  revalidatePath(`/campaigns/${campaignId}`, "layout");
  return { id: asset.id };
}

/** Validates against the slot's spec, stores the bytes, writes the version. */
async function storeAssetVersion(args: {
  asset: typeof assets.$inferSelect;
  file: File;
  altText: string;
  userId: string;
}): Promise<void> {
  const { asset, file, altText } = args;
  const campaign = await db.query.campaigns.findFirst({
    where: eq(campaigns.id, asset.campaignId),
  });
  if (!campaign) throw userError("Campaign not found");

  const bytes = Buffer.from(await file.arrayBuffer());
  const { width, height } = await checkAgainstSpec(asset.kind, file.type, bytes);

  if (!altText)
    throw userError(
      "Alt text is required — an image with no alt text fails the assembly gate.",
    );

  const filename = assetFilename({ asset, campaign, width, height, ext: extFor(file.type) });
  // References are what the model is shown; generated files are what it made.
  // Each gets its own folder so the two never mix on disk.
  const key = storageKey(campaign.slug, filename, bytes, asset.kind === "reference" ? "references" : "uploads");
  await storage.put(key, bytes);

  await addVersion(
    asset,
    { storageKey: key, altText, width, height, bytes: bytes.byteLength, mime: file.type, filename, source: "designer_upload" },
    asset.kind === "reference" ? "approved" : "in_review",
    args.userId,
  );
}

/** The slots an image already in Braze, or approved elsewhere, can fill without a new file. */
const REUSABLE_KINDS: readonly AssetKind[] = ["hero", "spot", "modal_standard", "modal_image_only", "card_standard", "card_image_only"];

/**
 * Uses an image already in the Braze media library: the server fetches it
 * once to check it against the slot and keep a copy for previews and the
 * export, and the version points at the pasted address, so the Braze upload
 * leaves it where it is.
 */
export async function pasteBrazeImage(args: { assetId: string; url: string; altText: string }): Promise<void> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, args.assetId) });
  if (!asset) throw userError("Asset not found");
  if (!REUSABLE_KINDS.includes(asset.kind)) throw userError("Only a hero, spot, modal or content card slot takes an image from Braze. Icons come from the team set; an admin records their Braze addresses under Admin, Braze");
  await requireRightOn(asset.campaignId, user.role, "uploadAssets");
  const altText = args.altText.trim();
  if (!altText) throw userError("Alt text is required — an image with no alt text fails the assembly gate.");
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, asset.campaignId) });
  if (!campaign) throw userError("Campaign not found");

  const spec = SPECS[asset.kind];
  const image = await fetchBrazeImage(args.url, spec.maxBytes);
  const { width, height } = await checkAgainstSpec(asset.kind, image.mime, image.bytes, spec);
  const filename = assetFilename({ asset, campaign, width, height, ext: extFor(image.mime) });
  const key = storageKey(campaign.slug, filename, image.bytes);
  await storage.put(key, image.bytes);
  await addVersion(
    asset,
    { storageKey: key, publicUrl: image.url, altText, width, height, bytes: image.bytes.byteLength, mime: image.mime, filename, source: "braze_url" },
    "in_review",
    user.id,
  );
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/** An image approved in another campaign that fits this slot as it is. */
export type ReusableImage = {
  versionId: string;
  campaignName: string;
  filename: string;
  width: number;
  height: number;
  altText: string | null;
  /** Where the email will load it from without a new upload: its public URL, or the Braze media library. */
  hosting: "public_url" | "braze" | null;
};

const REUSE_LIMIT = 30;

/**
 * The current versions of approved slots of the same kind in other campaigns,
 * at a size and type this slot takes: newest first, one per file.
 */
async function reusableFor(asset: typeof assets.$inferSelect): Promise<Array<ReusableImage & { storageKey: string }>> {
  if (!REUSABLE_KINDS.includes(asset.kind)) return [];
  const spec = SPECS[asset.kind];
  const rows = await db
    .select({ version: assetVersions, campaignName: campaigns.name })
    .from(assets)
    .innerJoin(assetVersions, eq(assetVersions.id, assets.currentVersionId))
    .innerJoin(campaigns, eq(campaigns.id, assets.campaignId))
    .where(and(eq(assets.kind, asset.kind), eq(assets.status, "approved"), ne(assets.campaignId, asset.campaignId)))
    .orderBy(desc(assetVersions.createdAt));
  const fits = (v: typeof assetVersions.$inferSelect) =>
    spec.mime.includes(v.mime) &&
    v.bytes <= spec.maxBytes &&
    spec.sizes.some((s) => s.width === v.width && s.height === v.height);
  const byFile = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (fits(row.version) && !byFile.has(row.version.storageKey)) byFile.set(row.version.storageKey, row);
  const picked = [...byFile.values()].slice(0, REUSE_LIMIT);

  const keys = picked.map((r) => r.version.storageKey);
  const inBraze = new Set(
    keys.length
      ? (
          await db
            .select({ storageKey: assetVersions.storageKey })
            .from(brazeImages)
            .innerJoin(assetVersions, eq(assetVersions.id, brazeImages.assetVersionId))
            .where(inArray(assetVersions.storageKey, keys))
        ).map((r) => r.storageKey)
      : [],
  );
  return picked.map(({ version: v, campaignName }) => ({
    versionId: v.id,
    storageKey: v.storageKey,
    campaignName,
    filename: v.filename,
    width: v.width,
    height: v.height,
    altText: v.altText,
    hosting: v.publicUrl ? "public_url" : inBraze.has(v.storageKey) ? "braze" : null,
  }));
}

export async function reusableImages(assetId: string): Promise<ReusableImage[]> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, "uploadAssets");
  return (await reusableFor(asset)).map(({ storageKey: _key, ...image }) => image);
}

/**
 * Puts an image approved in another campaign into this slot, as a new version
 * that waits for approval here. The file is the same one, so it is not
 * copied, and its public URL and Braze media library entries come with it:
 * the Braze upload finds it already there.
 */
export async function reuseImage(assetId: string, versionId: string): Promise<void> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, "uploadAssets");
  const pick = (await reusableFor(asset)).find((r) => r.versionId === versionId);
  if (!pick) throw userError("That image cannot be reused in this slot: it is no longer approved, or not a size this template takes.");
  const source = await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, versionId) });
  if (!source) throw userError("Asset version not found");

  const reusedId = await addVersion(
    asset,
    {
      storageKey: source.storageKey,
      storageKey2x: source.storageKey2x,
      publicUrl: source.publicUrl,
      publicUrl2x: source.publicUrl2x,
      altText: source.altText,
      width: source.width,
      height: source.height,
      bytes: source.bytes,
      mime: source.mime,
      filename: source.filename,
      source: "library_reuse",
    },
    "in_review",
    user.id,
  );
  const hosted = await db
    .select({ workspace: brazeImages.workspace, url: brazeImages.url, uploadedAt: brazeImages.uploadedAt })
    .from(brazeImages)
    .innerJoin(assetVersions, eq(assetVersions.id, brazeImages.assetVersionId))
    .where(eq(assetVersions.storageKey, source.storageKey));
  const byWorkspace = new Map(hosted.map((h) => [h.workspace, h]));
  if (byWorkspace.size)
    await db
      .insert(brazeImages)
      .values([...byWorkspace.values()].map((h) => ({ ...h, campaignId: asset.campaignId, assetVersionId: reusedId })));
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/**
 * Starts a slot's image from the brief's direction and the chosen reference
 * images. The image call takes 10–60 s, longer than a proxy in front of the
 * app may wait, so it runs as a job; the card polls `imageJobStatus`. A second
 * start while one is queued or running hands back that one.
 */
export async function startAssetImage(args: {
  assetId: string;
  direction: string;
  referenceAssetIds: string[];
  altText?: string;
}): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, args.assetId) });
  if (!asset) return { ok: false, error: "Asset not found" };
  await requireRightOn(asset.campaignId, user.role, "approveAssets");
  if (args.direction.length > 2000) return { ok: false, error: "Keep the direction under 2000 characters." };

  const { jobId } = await queueImage({
    campaignId: asset.campaignId,
    assetId: asset.id,
    actorId: user.id,
    direction: args.direction,
    referenceAssetIds: args.referenceAssetIds.slice(0, 6),
    ...(args.altText ? { altText: args.altText } : {}),
  });
  return { ok: true, jobId };
}

async function queueImage(payload: VisualGenerationPayload): Promise<{ jobId: string; existing: boolean }> {
  startJobRunner();
  const queued = await enqueue({ type: "visual_generation", payload, idempotencyKey: `visual_generation:${payload.assetId}` });
  if (!queued.existing) wakeJobRunner();
  return queued;
}

export type ImageJobView =
  | { status: "queued" | "running" }
  | { status: "done"; outcome: GenerateVisualOutcome }
  | { status: "failed"; error: string };

/** The newest image job for a slot, or null when it never had one. */
export async function imageJobStatus(assetId: string): Promise<ImageJobView | null> {
  await requireUser();
  const job = await latestImageJob(assetId);
  if (!job) return null;
  if (job.status === "queued" || job.status === "running") return { status: job.status };
  const outcome = job.result as GenerateVisualOutcome | null;
  if (job.status === "done" && outcome?.ok) return { status: "done", outcome };
  return { status: "failed", error: job.lastError ?? (outcome && !outcome.ok ? outcome.error : "The image was not made.") };
}

export type ImageAiStatus = {
  available: boolean;
  reason: string | null;
  model: string | null;
  placeholder: boolean;
  /** Whether references will be looked at by a vision model or only their notes used. */
  describesReferences: boolean;
};

export async function imageAiStatus(): Promise<ImageAiStatus> {
  await requireUser();
  const status = imageProviderStatus();
  const describer = status.available && !status.placeholder ? currentDescriber() : { ok: false as const, reason: "" };
  return { ...status, describesReferences: describer.ok };
}

/**
 * Remove a slot (or a reference) nobody needs, approved or not. An email
 * assembled with an approved image fingerprints its version, so removing it
 * marks that email changed and the Braze upload waits for a re-assembly. The
 * version rows go with the slot; the files stay on disk, as every other record
 * here is append-only.
 */
export async function removeAsset(assetId: string): Promise<void> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, asset.kind === "reference" ? "references" : "approveAssets");
  await db.delete(assets).where(eq(assets.id, assetId));
  await logEvent({
    campaignId: asset.campaignId,
    actorId: user.id,
    type: "asset.slot_removed",
    payload: { assetId, kind: asset.kind, label: asset.label },
  });
  revalidatePath(`/campaigns/${asset.campaignId}`, "layout");
}

export async function approveAsset(assetId: string): Promise<void> {
  const user = await requireUser();
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, "approveAssets");
  if (!asset.currentVersionId)
    throw userError("Nothing has been uploaded for this slot yet");

  const open = await openComments(assetId);
  if (open > 0)
    throw userError(`${open} open comment${open === 1 ? "" : "s"} on this image must be resolved first`);
  await markApproved(asset, user.id);
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/**
 * An open comment on any version of the image is a change someone asked for
 * and nobody has answered; approving over it would lose the request.
 */
async function openComments(assetId: string): Promise<number> {
  const versionIds = (await db.query.assetVersions.findMany({ where: eq(assetVersions.assetId, assetId) })).map((v) => v.id);
  const open = await db.query.comments.findMany({
    where: and(eq(comments.targetType, "asset_version"), inArray(comments.targetId, versionIds), isNull(comments.resolvedAt)),
  });
  return open.length;
}

async function markApproved(asset: typeof assets.$inferSelect, actorId: string): Promise<void> {
  await db.update(assets).set({ status: "approved" }).where(eq(assets.id, asset.id));
  await logEvent({ campaignId: asset.campaignId, actorId, type: "asset.approved", payload: { assetId: asset.id } });
}

/** Records where the developer hosted the file, so exports carry real URLs. */
export async function setAssetPublicUrl(
  assetVersionId: string,
  url: string,
): Promise<void> {
  const user = await requireUser();
  const version = await db.query.assetVersions.findFirst({
    where: eq(assetVersions.id, assetVersionId),
  });
  if (!version) throw userError("Asset version not found");
  const asset = await db.query.assets.findFirst({
    where: eq(assets.id, version.assetId),
  });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, "uploadAssets");
  if (url && !/^https:\/\//.test(url))
    throw userError("The public URL must be HTTPS");

  await db
    .update(assetVersions)
    .set({ publicUrl: url || null })
    .where(eq(assetVersions.id, assetVersionId));

  await logEvent({
    campaignId: asset.campaignId,
    actorId: user.id,
    type: "asset.public_url_set",
    payload: { assetVersionId, url },
  });
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/**
 * Every slot with its current version, its full version list (newest first)
 * and, for an AI version, the model that made it — so the card can say
 * "placeholder" honestly and offer the earlier versions back.
 */
export async function assetsForCampaign(campaignId: string) {
  await requireUser();
  const rows = await db.query.assets.findMany({
    where: eq(assets.campaignId, campaignId),
    orderBy: (a, { asc }) => [asc(a.createdAt)],
  });
  const ids = rows.map((r) => r.id);
  const allVersions = ids.length
    ? await db.query.assetVersions.findMany({ where: inArray(assetVersions.assetId, ids) })
    : [];
  const generationIds = allVersions.map((v) => v.aiGenerationId).filter((g): g is string => Boolean(g));
  const generations = generationIds.length
    ? await db.query.aiGenerations.findMany({ where: inArray(aiGenerations.id, generationIds) })
    : [];
  const modelOf = new Map(generations.map((g) => [g.id, g.model]));

  return rows.map((a) => {
    const versions = allVersions.filter((v) => v.assetId === a.id).sort((x, y) => y.versionNo - x.versionNo);
    const version = versions.find((v) => v.id === a.currentVersionId) ?? null;
    return {
      ...a,
      version,
      versions,
      generationModel: version?.aiGenerationId ? (modelOf.get(version.aiGenerationId) ?? null) : null,
    };
  });
}

/**
 * Make an earlier version the current one — the way back after a
 * regeneration or a re-upload that turned out worse. The slot returns to
 * "waiting for approval", and a signed-off set is voided like any other change
 * to its bytes.
 */
export async function useAssetVersion(versionId: string): Promise<void> {
  const user = await requireUser();
  const version = await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, versionId) });
  if (!version) throw userError("Asset version not found");
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, version.assetId) });
  if (!asset) throw userError("Asset not found");
  await requireRightOn(asset.campaignId, user.role, "approveAssets");
  if (asset.currentVersionId === version.id) return;

  await db.update(assets).set({ currentVersionId: version.id, status: "in_review" }).where(eq(assets.id, asset.id));
  await logEvent({
    campaignId: asset.campaignId,
    actorId: user.id,
    type: "asset.version_restored",
    payload: { assetId: asset.id, versionNo: version.versionNo, filename: version.filename },
  });
  revalidatePath(`/campaigns/${asset.campaignId}/visuals`);
}

/** What one press of "Prepare visuals" did; each list names slots by their label. */
export type PrepareVisualsOutcome = {
  created: string[];
  /** Hero and spot slots whose AI draft this press queued. */
  drafting: string[];
  /** Slots with a draft already on its way, from an earlier press or a card. */
  alreadyDrafting: string[];
  suggested: Array<{ slot: string; icon: string }>;
  failed: Array<{ slot: string; error: string }>;
  /** An Icons template whose copy has no bullets yet: its icons come once the copy has them. */
  waitingForCopy: boolean;
  summary: string;
};

/**
 * One click for everything the template and the app messages need: the missing
 * slots, an AI draft for every empty hero, spot, modal or content card image,
 * and a suggested team icon for every empty bullet icon. It only fills what is empty, so a version or an approval is
 * never replaced and a second press finds nothing left to do.
 */
export async function prepareVisuals(campaignId: string): Promise<PrepareVisualsOutcome> {
  const user = await requireUser();
  await requireRightOn(campaignId, user.role, "uploadAssets");
  await requireRightOn(campaignId, user.role, "approveAssets");
  const version = await currentBriefVersion(campaignId);
  const template = templateFor(version?.payload.templateKey ?? "");
  const bullets = template?.supportsIcons ? emailIconBullets(await itemsForCampaign(campaignId)) : [];

  const slotsNow = async () =>
    (await db.query.assets.findMany({ where: eq(assets.campaignId, campaignId), orderBy: (a, { asc }) => [asc(a.createdAt)] })).filter(
      (a) => a.kind !== "reference",
    );
  const out: Omit<PrepareVisualsOutcome, "summary"> = {
    created: [],
    drafting: [],
    alreadyDrafting: [],
    suggested: [],
    failed: [],
    waitingForCopy: Boolean(template?.supportsIcons) && bullets.length === 0,
  };

  const appSlots = version?.spec ? appImageSlots(version.spec) : [];
  const existing = await slotsNow();
  const needs = [
    ...missingSlots(template, existing, bullets.length),
    ...appSlots.filter((s) => !existing.some((a) => a.kind === s.kind)),
  ];
  for (const need of needs) {
    await insertSlot(campaignId, need.kind, need.label, user.id);
    out.created.push(need.label);
  }
  const slots = await slotsNow();

  const placed = (kind: AssetKind) =>
    kind === "hero" ? template?.requiresHero : kind === "spot" ? template?.requiresSpot : appSlots.some((s) => s.kind === kind);
  const toDraft = slots.filter((a) => placed(a.kind) && !a.currentVersionId);
  const images = imageProviderStatus();
  const legacyReferences = version?.spec
    ? []
    : (await db.query.assets.findMany({ where: and(eq(assets.campaignId, campaignId), eq(assets.kind, "reference")) })).map((r) => r.id);
  for (const slot of toDraft) {
    const references = version?.spec ? visualBrief(version.spec, appImageChannelOf(slot.kind) ?? "email").references : legacyReferences;
    if (!images.available) {
      out.failed.push({ slot: slot.label, error: `Generate with AI is off: ${images.reason}` });
      continue;
    }
    const queued = await queueImage({
      campaignId,
      assetId: slot.id,
      actorId: user.id,
      direction: "",
      referenceAssetIds: references.slice(0, 6),
    });
    (queued.existing ? out.alreadyDrafting : out.drafting).push(slot.label);
  }

  // Icon N sits beside bullet N, in the order the slots were created.
  const empty = slots
    .filter((a) => a.kind === "icon")
    .flatMap((slot, i) => (!slot.currentVersionId && bullets[i] ? [{ slot, bullet: bullets[i] }] : []));
  const picks = await suggestIcons(empty.map((e) => e.bullet));
  for (const [i, { slot }] of empty.entries()) {
    const icon = EMAIL_ICONS.find((ic) => ic.id === picks[i])!;
    try {
      await putTeamIcon(slot, icon, user.id, "in_review");
      out.suggested.push({ slot: slot.label, icon: icon.label });
    } catch (e) {
      out.failed.push({ slot: slot.label, error: (e as Error).message });
    }
  }

  revalidatePath(`/campaigns/${campaignId}/visuals`);
  return { ...out, summary: prepareSummary(out) };
}

function prepareSummary(o: Omit<PrepareVisualsOutcome, "summary">): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const drafted = (labels: string[]) =>
    labels.length === 1 ? `the ${labels[0].replace(/ image$/, "").toLowerCase()}` : n(labels.length, "image");
  const done = [
    o.created.length ? `created ${n(o.created.length, "slot")}` : "",
    o.drafting.length ? `started drafting ${drafted(o.drafting)} with AI` : "",
    o.suggested.length ? `suggested ${n(o.suggested.length, "icon")} to approve` : "",
  ].filter(Boolean);
  const still = o.alreadyDrafting.length ? `${o.alreadyDrafting.join(" and ")} still drafting.` : "";
  const later = o.waitingForCopy ? "Icons come once the copy has bullets." : "";
  const head = done.length ? `${done.join(", ").replace(/^./, (c) => c.toUpperCase())}.` : "";
  const said = [head, still, later].filter(Boolean).join(" ");
  return said || (o.failed.length ? "" : "Nothing to prepare: every slot the template needs has an image.");
}

/** Approves every suggested team icon still waiting, except one with an open comment. */
export async function approveSuggestedIcons(campaignId: string): Promise<{ approved: number; heldByComments: number }> {
  const user = await requireUser();
  await requireRightOn(campaignId, user.role, "approveAssets");
  const waiting = await db.query.assets.findMany({
    where: and(eq(assets.campaignId, campaignId), eq(assets.kind, "icon"), eq(assets.status, "in_review")),
  });
  let approved = 0;
  let heldByComments = 0;
  for (const asset of waiting) {
    const current = asset.currentVersionId
      ? await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, asset.currentVersionId) })
      : null;
    if (current?.source !== "library_reuse") continue;
    if ((await openComments(asset.id)) > 0) {
      heldByComments++;
      continue;
    }
    await markApproved(asset, user.id);
    approved++;
  }
  revalidatePath(`/campaigns/${campaignId}/visuals`);
  return { approved, heldByComments };
}

/**
 * The upload against its slot's spec as it is today, and the email visuals
 * guide's GIF rules: up to 1 MB, and looping. Returns the image's own size.
 * The bytes are stored as they came, so an animated GIF keeps its frames.
 */
async function checkAgainstSpec(
  kind: AssetKind,
  mime: string,
  bytes: Buffer,
  spec: AssetSpec = SPECS[kind],
): Promise<{ width: number; height: number }> {
  if (!spec.mime.includes(mime))
    throw userError(`${mime || "This file type"} is not allowed for a ${kind}. Allowed: ${spec.mime.join(", ")}.`);

  const gif = mime === "image/gif";
  if (gif && bytes.byteLength > GIF_MAX_BYTES)
    throw userError(`GIFs must be 1 MB or less; this one is ${(bytes.byteLength / 1_000_000).toFixed(1)} MB.`);
  if (bytes.byteLength > spec.maxBytes)
    throw userError(
      `File is ${(bytes.byteLength / 1024).toFixed(0)} KB; the budget for a ${kind} is ${(spec.maxBytes / 1024).toFixed(0)} KB.`,
    );

  const meta = await sharp(bytes, { animated: gif }).metadata();
  const width = meta.width ?? 0;
  // sharp reports an animated GIF's height as frames × height.
  const height = meta.pageHeight ?? meta.height ?? 0;
  if (gif && (meta.pages ?? 1) > 1 && meta.loop !== 0)
    throw userError(`Animated GIFs must loop; this one plays ${meta.loop} time${meta.loop === 1 ? "" : "s"} and stops.`);

  if (spec.sizes.length && !spec.sizes.some((s) => s.width === width && s.height === height))
    throw userError(`Image is ${width}×${height}; the ${kind} slot takes ${sizesText(spec)}.`);
  return { width, height };
}

function extFor(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/gif") return "gif";
  return "png";
}
