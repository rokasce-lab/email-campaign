"use server";

import { revalidatePath } from "next/cache";
import { userError } from "@/server/user-error";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/server/db";
import {
  assets,
  assetVersions,
  campaigns,
  contentItems,
  renders,
  templateDefinitions,
  templateVersions,
} from "@/server/db/schema";
import { requireRole, requireUser } from "@/server/auth";
import { getConfig } from "@/server/config";
import { assemble } from "@/server/templates/assemble";
import { nothingBuilt } from "@/lib/spec/schema";
import { emailTemplateOf } from "@/lib/spec/rules";
import { sendVariantKey } from "@/server/templates/sends";
import { buildSend } from "@/server/render/build-send";
import { templateFor } from "@/server/templates/registry";
import { placeholderEmailCopy, placeholderImage } from "@/server/templates/placeholder";
import type { DpBranch } from "@/lib/preview-html";
import type { EmailCopy } from "@/lib/schemas/copy";
import { insertEvent } from "@/server/workflow/event-row";
import { axesFor, touchpointsFor } from "@/lib/schemas/brief";
import { variantDisplayLabel } from "@/lib/schemas/variant-key";
import { layoutRefusal } from "@/lib/template-kits";
import {
  assembleInputFor,
  assemblyContext,
  emailItemsOf,
  resolveSend,
  sendsOf,
  toImageSlot,
  type AssemblyContext,
  type ContentItem,
} from "@/server/render/send-inputs";

/**
 * Assembly.
 *
 * Resolves every send first and refuses the whole run if any of them is
 * missing copy, so a run never leaves some emails assembled and others not.
 * The disclaimer is resolved from the library at build time (not from
 * whatever was stored with the copy). All renders and the event are written in
 * one transaction.
 *
 * Re-running is safe: each run appends a new render row, so a report is always
 * tied to the exact bytes it described.
 */
export async function assembleCampaign(
  campaignId: string,
): Promise<{ rendered: number; failed: number }> {
  const user = await requireRole("developer", "retention");
  const [campaign, ctx] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    assemblyContext(campaignId),
  ]);
  if (!campaign || !ctx) throw userError("Campaign or brief missing");
  const { brief, spec, plan } = ctx;
  const unbuilt = nothingBuilt(spec);
  if (unbuilt) throw userError(unbuilt);
  if (plan && !plan.footer) throw userError("Fill in the footer content block in the campaign details first");

  const sends = sendsOf(spec, await emailItemsOf(campaignId));
  if (sends.length === 0) throw userError("There are no email items to assemble");

  const resolved = await Promise.all(sends.map(async (send) => ({ send, ...(await resolveSend(ctx, send)) })));
  // The product's email template lacks a layout picked in Step 1: nothing is built on another one instead.
  const refusals = new Set(resolved.flatMap(({ templateKey }) => {
    const def = templateFor(templateKey);
    const refusal = def && layoutRefusal(ctx.kit, def.layout);
    return refusal ? [refusal] : [];
  }));
  if (refusals.size) throw userError([...refusals].join(" "));
  const axes = axesFor(brief);
  const names = new Map(touchpointsFor(brief).map((t) => [t.key, t.name || t.key]));
  const emailName = (item: ContentItem) =>
    [names.get(item.touchpointKey) ?? item.touchpointKey, variantDisplayLabel(axes, sendVariantKey(item.variantKey))]
      .filter(Boolean)
      .join(" · ");
  const missing = resolved.flatMap(({ send, main, dp, templateKey }) => [
    ...(main ? [] : [`"${emailName(send.main)}" has no copy yet.`]),
    ...(send.dp && !dp ? [`The DP version of "${emailName(send.main)}" has no copy yet.`] : []),
    ...(templateFor(templateKey) ? [] : [`"${emailName(send.main)}" asks for an unknown template, "${templateKey}".`]),
  ]);
  if (missing.length > 0) throw userError(`Nothing was assembled. ${missing.join(" ")}`);
  const ready = resolved.flatMap((r) =>
    r.main && templateFor(r.templateKey) ? [{ ...r, main: r.main }] : [],
  );

  const rows = await Promise.all(
    ready.map(async ({ send, main, dp, templateKey: key, disclaimer, fingerprint }) => {
      const { result, report } = buildSend(ctx, campaign.slug, send, { templateKey: key, copy: main.copy, dpCopy: dp?.copy ?? null, disclaimer });
      return {
        campaignId,
        contentItemId: send.main.id,
        contentVersionId: main.id,
        dpContentVersionId: dp?.id ?? null,
        templateVersionId: await currentTemplateVersionId(templateFor(key)!.key),
        inputsHash: fingerprint,
        html: result.html,
        plainText: result.plainText,
        htmlHash: result.hash,
        validationReport: report,
        status: report.ok ? ("validated" as const) : ("failed" as const),
      };
    }),
  );

  const rendered = rows.filter((r) => r.status === "validated").length;
  const failed = rows.length - rendered;
  db.transaction((tx) => {
    tx.insert(renders).values(rows).run();
    insertEvent(tx, {
      campaignId,
      actorId: user.id,
      type: "render.assembled",
      payload: { rendered, failed, userId: user.id },
    });
  });

  revalidatePath(`/campaigns/${campaignId}/assemble`);
  return { rendered, failed };
}

/**
 * The HTML Assemble would produce for the send this item belongs to, from the
 * copy saved now. Nothing is validated or stored. Where assembly refuses (no
 * copy, no approved hero, spot or icon) this fills the gap with a placeholder and names it in
 * `placeholders`, so the page can show the structure before the pieces exist.
 * `branch` is the version the item is: the HTML holds both, and the preview
 * shows the one this item's readers get. `placeholders` names only what that
 * version shows.
 */
export async function previewSend(
  campaignId: string,
  itemId: string,
): Promise<{ html: string; placeholders: PreviewPlaceholder[]; branch: DpBranch | null; templateNote: string | null } | { refused: string } | null> {
  await requireUser();
  const ctx = await assemblyContext(campaignId);
  if (!ctx) return null;
  const send = sendsOf(ctx.spec, await emailItemsOf(campaignId)).find(
    (s) => s.main.id === itemId || s.dp?.id === itemId,
  );
  if (!send) return null;
  const { main, dp, templateKey, disclaimer } = await resolveSend(ctx, send);
  const def = templateFor(templateKey);
  if (!def) return null;
  const refused = layoutRefusal(ctx.kit, def.layout);
  if (refused) return { refused };

  const branch: DpBranch | null = send.dp ? (send.dp.id === itemId ? "dp" : "main") : null;
  const placeholders: PreviewPlaceholder[] = [];
  // The subject and preheader come from the main copy in both versions.
  if (!main) placeholders.push("copy");
  if (branch === "dp" && !dp) placeholders.push("dp copy");
  const missingHero = def.requiresHero && !ctx.hero;
  if (missingHero) placeholders.push("hero image");
  const missingSpot = def.requiresSpot && !ctx.spot;
  if (missingSpot) placeholders.push("spot image");

  const standIn = placeholderEmailCopy(def);
  const copy = main?.copy ?? standIn;
  const dpCopy = send.dp ? (dp?.copy ?? standIn) : null;
  // Icon N sits beside bullet N, so a bullet whose icon is not approved gets a box of its own.
  const lacksIcon = (c: EmailCopy | null) => def.supportsIcons && !!c && c.body.bullets.some((_, i) => !ctx.icons[i]);
  if (lacksIcon(branch === "dp" ? dpCopy : copy)) placeholders.push("bullet icon");
  const iconRows = Math.max(copy.body.bullets.length, dpCopy?.body.bullets.length ?? 0);

  const standIns: AssemblyContext = {
    ...ctx,
    ...(missingHero && { hero: { versionId: "", slot: placeholderImage("hero") } }),
    ...(missingSpot && { spot: { versionId: "", slot: placeholderImage("spot") } }),
    ...((lacksIcon(copy) || lacksIcon(dpCopy)) && {
      icons: Array.from({ length: iconRows }, (_, i) => ctx.icons[i] ?? { versionId: "", slot: placeholderImage("icon") }),
    }),
  };
  return { html: assemble(assembleInputFor(standIns, send, { templateKey, copy, dpCopy, disclaimer })).html, placeholders, branch, templateNote: ctx.spec ? (emailTemplateOf(ctx.spec.details)?.other ?? null) : null };
}

export type PreviewPlaceholder = "copy" | "dp copy" | "hero image" | "spot image" | "bullet icon";

async function currentTemplateVersionId(key: string): Promise<string> {
  const def = await db.query.templateDefinitions.findFirst({
    where: eq(templateDefinitions.key, key),
  });
  if (!def?.currentVersionId)
    throw userError(
      `Template "${key}" is not registered. Run: npm run seed:admin`,
    );
  const version = await db.query.templateVersions.findFirst({
    where: eq(templateVersions.id, def.currentVersionId),
  });
  if (!version) throw userError(`Template version missing for "${key}"`);
  return version.id;
}

/**
 * For the preview only: each approved image's email src, mapped to the app's
 * own copy of the file. Without a public host the src points nowhere, and the
 * reviewer would see holes where the visuals go. The exported bytes keep the
 * public src.
 */
export async function previewImagesForCampaign(
  campaignId: string,
): Promise<Record<string, string>> {
  await requireUser();
  const config = await getConfig();
  const rows = await db.query.assets.findMany({
    where: eq(assets.campaignId, campaignId),
  });
  const map: Record<string, string> = {};
  for (const asset of rows) {
    if (asset.status !== "approved" || !asset.currentVersionId) continue;
    const version = await db.query.assetVersions.findFirst({
      where: eq(assetVersions.id, asset.currentVersionId),
    });
    if (!version) continue;
    const slot = toImageSlot(version, config.publicAssetBaseUrl);
    map[slot.src] = `/api/assets/${version.id}`;
  }
  return map;
}

export async function rendersForCampaign(campaignId: string) {
  await requireUser();
  const [rows, items, ctx] = await Promise.all([
    db
      .select({
        id: renders.id,
        contentItemId: renders.contentItemId,
        html: renders.html,
        plainText: renders.plainText,
        htmlHash: renders.htmlHash,
        contentVersionId: renders.contentVersionId,
        dpContentVersionId: renders.dpContentVersionId,
        inputsHash: renders.inputsHash,
        status: renders.status,
        report: renders.validationReport,
        createdAt: renders.createdAt,
        channel: contentItems.channel,
        touchpointKey: contentItems.touchpointKey,
        variantKey: contentItems.variantKey,
      })
      .from(renders)
      .innerJoin(contentItems, eq(contentItems.id, renders.contentItemId))
      .where(eq(renders.campaignId, campaignId))
      .orderBy(desc(sql`${renders}.rowid`)),
    emailItemsOf(campaignId),
    assemblyContext(campaignId),
  ]);
  const sendByMain = new Map(sendsOf(ctx?.spec ?? null, items).map((s) => [s.main.id, s]));

  // Only the newest render per item is interesting; the rest are history.
  // Newest by rowid: created_at is to the second, and two assemblies in one
  // second would tie.
  const seen = new Set<string>();
  const newest = rows.filter((r) => {
    if (seen.has(r.contentItemId)) return false;
    seen.add(r.contentItemId);
    return true;
  });
  return Promise.all(
    newest.map(async (r) => {
      const send = sendByMain.get(r.contentItemId);
      const now = ctx && send ? (await resolveSend(ctx, send)).fingerprint : null;
      return {
        ...r,
        // A render that branches main and DP is the email for both cells.
        variantKey: r.dpContentVersionId ? sendVariantKey(r.variantKey) : r.variantKey,
        current: r.inputsHash !== null && r.inputsHash === now,
      };
    }),
  );
}
