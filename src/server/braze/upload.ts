import { createHash } from "node:crypto";
import { emailName } from "@/lib/rules/team-rules";
import { and, eq } from "drizzle-orm";
import { axesFor, touchpointsFor } from "@/lib/schemas/brief";
import type { ValidationReport } from "@/lib/schemas/types";
import { variantDisplayLabel, type AxisLike } from "@/lib/schemas/variant-key";
import { db } from "@/server/db";
import { assetVersions, brazeImages, brazeTemplates, campaigns } from "@/server/db/schema";
import { storage } from "@/server/assets/store";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { previewImagesForCampaign, rendersForCampaign } from "@/server/actions/render";
import { brazeCall, brazeError, requireBraze, type BrazeConfig, type BrazeTarget } from "./client";
import { liquidPlanFor } from "@/server/templates/liquid";
import { blocksIn, readBlockContents } from "./content-blocks";

/**
 * Uploads a campaign's assembled emails to Braze as email templates.
 *
 * Everything is checked before the first write: each email is assembled,
 * current and passing, and every content block its HTML names exists in the
 * workspace (Braze refuses the whole template otherwise), is not a whole email
 * of its own, and together they set every price variable the copy quotes (Braze
 * shows an unset one as nothing; an unset link variable is only a warning). The campaign's own
 * images go to the Braze media library first, as the team hosts theirs, and
 * their addresses replace the placeholders in the HTML; only `src` values
 * change. Each template is then created once and updated after that, keyed by
 * email and workspace, so uploading again never makes a duplicate. Each upload
 * is read back and compared byte for byte.
 */

export type UploadedEmail = {
  name: string;
  templateId: string;
  action: "created" | "updated" | "unchanged";
  /** Braze returned exactly the bytes sent. */
  verified: boolean;
  /** Why the bytes could not be read back to check, when Braze gave no answer. */
  unchecked?: string;
};

export type HostedImage = { file: string; url: string; action: "uploaded" | "reused" };

export type UploadOutcome =
  | { ok: false; message: string; uploaded: UploadedEmail[] }
  | { ok: true; workspace: string; emails: UploadedEmail[]; images: HostedImage[]; warnings: string[] };

const IMG_SRC = /<img\b[^>]*\bsrc="([^"]*)"/gi;

/** A block that is a document of its own; placed in an email, it nests a second email inside. */
const WHOLE_EMAIL = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

/** `{{price_2y_basic}}`: a block that assigns, captures or otherwise names the variable. */
const setsVariable = (content: string, token: string): boolean => {
  const name = token.replace(/^\{\{\s*|\s*\}\}$/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(content);
};

/** An address Braze can't load: not https, or a local or placeholder (`.invalid`) host. */
const unhosted = (src: string): boolean => {
  try {
    const u = new URL(src.replace(/&amp;/g, "&"));
    return u.protocol !== "https:" || /^(localhost|127\.)/.test(u.hostname) || u.hostname.endsWith(".invalid");
  } catch {
    return true;
  }
};

export const unhostedImages = (html: string): string[] =>
  [...html.matchAll(IMG_SRC)].map((m) => m[1]).filter(unhosted);

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * The team's naming page: the campaign name, then the send (Main, Reminder-1).
 * A send's DP version is a branch inside the same template, so no -DP name.
 * The page has no A/B variant; a real one (an axis with two or more values) is
 * added last. An axis with one value varies nothing and stays out of the name.
 */
export function templateNameFor(campaign: string, send: string, axes: AxisLike[], variantKey: string): string {
  const varying = axes.filter((a) => a.values.length > 1 && a.key !== "pricing");
  const variant = variantDisplayLabel(varying, variantKey).replace(/\s*·\s*/g, "-").replace(/\s+/g, "-");
  return [emailName(campaign, send, false), variant].filter(Boolean).join("-");
}

const DOING = { upload: ["upload", "uploading"], test: ["test", "testing"] } as const;

/** Why these emails can't go to Braze as they stand, or null: each must be assembled, current and passing. */
export function emailsNotReady(emails: Array<{ current: boolean; status: string }>, doing: keyof typeof DOING): string | null {
  const [verb, gerund] = DOING[doing];
  if (emails.length === 0) return "Nothing has been assembled yet. Assemble the emails first.";
  const stale = emails.filter((r) => !r.current).length;
  if (stale) return `${stale} email(s) changed after they were assembled. Assemble again, then ${verb}.`;
  const failing = emails.filter((r) => r.status === "failed").length;
  if (failing) return `${failing} email(s) failed validation. Fix them and assemble again before ${gerund}.`;
  return null;
}

/**
 * Checks the content blocks the emails name against what the workspace holds
 * now. `linkUnset` when nothing sets the link variable: that leaves the CTA's
 * address as written, where an unset price would show as nothing.
 */
export async function checkContentBlocks(
  config: BrazeConfig,
  emails: Array<{ html: string; tokens: string[] }>,
  linkToken: string,
): Promise<{ error: string } | { linkUnset: boolean }> {
  const blocks = await readBlockContents(config, emails.flatMap((r) => blocksIn(r.html)));
  if ("error" in blocks) return { error: `Couldn't read the workspace's content blocks: ${blocks.error}.` };
  const { missing, contents } = blocks;
  // First: a whole email's own blocks would otherwise be reported as missing.
  const wholeEmails = [...contents].filter(([, content]) => WHOLE_EMAIL.test(content)).map(([name]) => name);
  if (wholeEmails.length)
    return {
      error: `${wholeEmails.map((n) => `${n} is a whole email`).join("; ")}, so Braze would show a second email inside yours. Pick the block that holds only its part (an offer-duration line, a footer) in the details, or ask a Braze admin to fix the block.`,
    };
  if (missing.length)
    return {
      error: `${config.workspace} lacks ${missing.length === 1 ? "a content block" : "content blocks"} the emails use, so Braze would refuse them: ${missing.join(", ")}. Ask a Braze admin to add ${missing.length === 1 ? "it" : "them"}, or change the block in the details.`,
    };
  const unset = [...new Set(emails.flatMap((r) => r.tokens))].filter(
    (token) => ![...contents.values()].some((c) => setsVariable(c, token)),
  );
  const unsetPrices = unset.filter((token) => token !== linkToken);
  if (unsetPrices.length)
    return {
      error: `No content block the emails use sets ${unsetPrices.join(", ")}, so Braze would show ${unsetPrices.length === 1 ? "it" : "them"} empty. Check the deal's content block and the Braze variable names in the details.`,
    };
  return { linkUnset: linkToken !== "" && unset.includes(linkToken) };
}

/** The HTML with each image's placeholder address replaced by its hosted one. */
export const swapImages = (html: string, swaps: Map<string, string>): string =>
  [...swaps].reduce((h, [from, to]) => h.split(`src="${attr(from)}"`).join(`src="${attr(to)}"`), html);

export async function uploadCampaign(campaignId: string, target: BrazeTarget = "uat"): Promise<UploadOutcome> {
  const fail = (message: string, uploaded: UploadedEmail[] = []): UploadOutcome => ({ ok: false, message, uploaded });

  const config = requireBraze(target);
  if ("error" in config) return fail(config.error);

  const [campaign, rows, brief, spec] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    rendersForCampaign(campaignId),
    currentBrief(campaignId),
    currentSpec(campaignId),
  ]);
  if (!campaign) return fail("Campaign not found.");
  const emails = rows.filter((r) => r.channel === "email");
  const notReady = emailsNotReady(emails, "upload");
  if (notReady) return fail(notReady);

  const linkToken = spec ? liquidPlanFor(spec).linkSuffix : "";
  const blocks = await checkContentBlocks(
    config,
    emails.map((r) => ({ html: r.html, tokens: (r.report as ValidationReport | null)?.braze?.tokens ?? [] })),
    linkToken,
  );
  if ("error" in blocks) return fail(blocks.error);

  const hosted = await hostImages(config, campaignId, emails.map((r) => r.html));
  if ("error" in hosted) return fail(hosted.error);

  const axes = brief ? axesFor(brief) : [];
  const sendNames = new Map((brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.name || t.key]));
  const base = spec?.details.campaignName.trim() || campaign.name;
  const warnings: string[] = [];
  if (blocks.linkUnset)
    warnings.push(`No content block the emails use sets ${linkToken}, so the CTA link goes out without it. Check the CTA link variable in the details if the link should carry one.`);
  const stillUnhosted = [...new Set(emails.flatMap((r) => unhostedImages(swapImages(r.html, hosted.swaps))))];
  if (stillUnhosted.length)
    warnings.push(`${stillUnhosted.length} image(s) aren't on a public https address, so they will show as broken in Braze until they are hosted.`);

  const uploaded: UploadedEmail[] = [];
  for (const row of emails) {
    const report = row.report as ValidationReport | null;
    const name = templateNameFor(base, sendNames.get(row.touchpointKey) ?? row.touchpointKey, axes, row.variantKey);
    const html = swapImages(row.html, hosted.swaps);
    const htmlHash = sha256(html);
    const fields = {
      subject: report?.braze?.subject ?? "",
      preheader: report?.braze?.preheader ?? "",
      body: html,
      plaintext_body: row.plainText,
    };
    const known = await db.query.brazeTemplates.findFirst({
      where: and(eq(brazeTemplates.contentItemId, row.contentItemId), eq(brazeTemplates.workspace, config.workspaceId)),
    });

    // Same bytes under the name the rules give now: nothing to send. A renamed send or rule renames it in place.
    if (known && known.htmlHash === htmlHash && known.templateName === name) {
      uploaded.push({ name: known.templateName, templateId: known.templateId, action: "unchanged", verified: true });
      continue;
    }
    const reply = known
      ? await brazeCall(config, "POST", "/templates/email/update", { body: { email_template_id: known.templateId, template_name: name, ...fields } })
      : await brazeCall(config, "POST", "/templates/email/create", { body: { template_name: name, ...fields } });
    const templateId = known?.templateId ?? (reply.body.email_template_id as string | undefined);
    if (reply.status >= 300 || !templateId) return fail(`${name}: ${brazeError(reply)}`, uploaded);

    await remember(campaignId, row.contentItemId, config, templateId, name, htmlHash, Boolean(known));
    const back = await readBack(config, templateId, html);
    if (back.unchecked)
      warnings.push(`${name}: uploaded, but couldn't read it back to check (${back.unchecked}). Check the template in Braze.`);
    else if (!back.verified) warnings.push(`${name}: Braze stored a different body than was sent. Check the template in Braze.`);
    uploaded.push({ name, templateId, action: known ? "updated" : "created", ...back });
  }
  return { ok: true, workspace: config.workspace, emails: uploaded, images: hosted.images, warnings };
}

/**
 * Puts the campaign's approved images that the emails use, and that aren't on
 * a public address yet, into the Braze media library: once per image version
 * and workspace. Returns which address replaces which.
 */
export async function hostImages(
  config: BrazeConfig,
  campaignId: string,
  htmls: string[],
): Promise<{ swaps: Map<string, string>; images: HostedImage[] } | { error: string }> {
  const swaps = new Map<string, string>();
  const images: HostedImage[] = [];
  const local = await previewImagesForCampaign(campaignId);
  for (const [src, route] of Object.entries(local)) {
    if (!unhosted(src) || !htmls.some((h) => h.includes(`src="${attr(src)}"`))) continue;
    const versionId = route.split("/").pop() ?? "";
    const version = await db.query.assetVersions.findFirst({ where: eq(assetVersions.id, versionId) });
    if (!version) continue;
    // The same bytes in another version, such as one team icon picked for two bullets, are already there.
    const [known] = await db
      .select({ url: brazeImages.url })
      .from(brazeImages)
      .innerJoin(assetVersions, eq(assetVersions.id, brazeImages.assetVersionId))
      .where(and(eq(assetVersions.storageKey, version.storageKey), eq(brazeImages.workspace, config.workspaceId)))
      .limit(1);
    if (known) {
      swaps.set(src, known.url);
      images.push({ file: version.filename, url: known.url, action: "reused" });
      continue;
    }
    const form = new FormData();
    form.append("name", version.filename);
    form.append("asset_file", new Blob([new Uint8Array(await storage.get(version.storageKey))], { type: version.mime }), version.filename);
    const reply = await brazeCall(config, "POST", "/media_library/create", { form });
    const url = (reply.body.new_assets as Array<{ url?: unknown }> | undefined)?.[0]?.url;
    if (reply.status >= 300 || typeof url !== "string") {
      const why = (reply.body.errors as Array<{ error?: unknown }> | undefined)?.[0]?.error;
      return { error: `Couldn't put ${version.filename} in the media library: ${brazeError(reply)}${why ? ` (${String(why)})` : ""}` };
    }
    // Two people can host the same image at once; the second row would only repeat the first.
    await db
      .insert(brazeImages)
      .values({ campaignId, assetVersionId: versionId, workspace: config.workspaceId, url, uploadedAt: new Date() })
      .onConflictDoNothing();
    swaps.set(src, url);
    images.push({ file: version.filename, url, action: "uploaded" });
  }
  return { swaps, images };
}

async function remember(
  campaignId: string,
  contentItemId: string,
  config: BrazeConfig,
  templateId: string,
  templateName: string,
  htmlHash: string,
  existing: boolean,
): Promise<void> {
  const uploadedAt = new Date();
  if (existing) {
    await db
      .update(brazeTemplates)
      .set({ templateName, htmlHash, uploadedAt })
      .where(and(eq(brazeTemplates.contentItemId, contentItemId), eq(brazeTemplates.workspace, config.workspaceId)));
  } else {
    await db.insert(brazeTemplates).values({ campaignId, contentItemId, workspace: config.workspaceId, templateId, templateName, htmlHash, uploadedAt });
  }
}

/** Whether Braze holds the bytes sent; a read-back that got no answer says so instead of claiming a difference. */
async function readBack(
  config: BrazeConfig,
  templateId: string,
  html: string,
): Promise<{ verified: boolean; unchecked?: string }> {
  const back = await brazeCall(config, "GET", "/templates/email/info", { query: { email_template_id: templateId } });
  if (back.status === 0) return { verified: false, unchecked: brazeError(back) };
  return { verified: back.status === 200 && back.body.body === html };
}
