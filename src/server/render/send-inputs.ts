/**
 * What one email's bytes are built from, read as it stands now: the brief
 * version, the approved images, the current copy of the send's cells and the
 * disclaimer. Assembly, the preview and the staleness check all resolve a
 * send through here, so they cannot disagree about its inputs.
 */
import { eq } from "drizzle-orm";
import { rulesFor, type ButtonColours } from "@/lib/rules/team-rules";
import { DEFAULT_DP_ATTRIBUTE, DEFAULT_TEMPLATE_KIT, templateKitOf } from "@/lib/template-kits";
import { db } from "@/server/db";
import {
  assets,
  assetVersions,
  briefs,
  campaigns,
  briefVersions,
  contentItems,
  contentVersions,
  disclaimers,
  workstreams,
} from "@/server/db/schema";
import { getConfig } from "@/server/config";
import type { EmailCopy } from "@/lib/schemas/copy";
import type { AssembleInput } from "@/server/templates/assemble";
import { liquidPlanFor } from "@/server/templates/liquid";
import { fingerprintCtaColour, groupSends, renderFingerprint, type Send } from "@/server/templates/sends";
import { applyTemplateSlots } from "@/server/templates/slots";
import { templateFor, templateSourceHash } from "@/server/templates/registry";
import { emailBadgeOf } from "@/lib/spec/badge";
import { parseBriefVersion } from "@/lib/spec/gaps";
import { touchpointsFor } from "@/lib/schemas/brief";

export type ContentItem = typeof contentItems.$inferSelect;

/** The team's colour for this kind of email, or none, which leaves the export's red. */
const ctaColourFor = (messageType: string, colours: ButtonColours | null): string | undefined =>
  colours && (messageType === "transactional" || messageType === "marketing") ? (colours[messageType] ?? undefined) : undefined;

/** Everything on the campaign an email's bytes depend on, beyond its own cells. */
export async function assemblyContext(campaignId: string) {
  const [brief, campaign, config] = await Promise.all([
    db.query.briefs.findFirst({ where: eq(briefs.campaignId, campaignId) }),
    db
      .select({ workstreamId: campaigns.workstreamId, templateKit: workstreams.templateKit, dpAttribute: workstreams.dpAttribute })
      .from(campaigns)
      .leftJoin(workstreams, eq(workstreams.id, campaigns.workstreamId))
      .where(eq(campaigns.id, campaignId))
      .get(),
    getConfig(),
  ]);
  const row = brief?.currentVersionId
    ? await db.query.briefVersions.findFirst({ where: eq(briefVersions.id, brief.currentVersionId) })
    : null;
  if (!row) return null;
  const { payload, spec } = parseBriefVersion(row);
  const rules = rulesFor(config.teamRules, campaign?.workstreamId);
  const plan = spec ? liquidPlanFor(spec) : null;
  const kit = templateKitOf(campaign?.templateKit);
  // The team's template slots fill in the badge, footer and shell blocks the campaign leaves open, as the button colour does its colour.
  const slotted = applyTemplateSlots(kit, rules.templateSlots, {
    badge: emailBadgeOf(spec),
    footer: plan ? plan.footer : null,
    settingsFooter: config.footerSnippet,
    shellBlocksOff: config.shellBlocksOff,
  });
  return {
    briefVersionId: row.id,
    brief: payload,
    spec,
    plan,
    footer: slotted.footer,
    shellBlocksOff: slotted.shellBlocksOff,
    ctaColour: ctaColourFor(spec?.details.messageType ?? "", rules.buttonColours),
    badge: slotted.badge,
    templateSlots: slotted.slots,
    kit,
    dpAttribute: campaign?.dpAttribute || DEFAULT_DP_ATTRIBUTE,
    ...(await approvedImages(campaignId, config.publicAssetBaseUrl)),
  };
}

export type AssemblyContext = NonNullable<Awaited<ReturnType<typeof assemblyContext>>>;

export async function emailItemsOf(campaignId: string): Promise<ContentItem[]> {
  const items = await db.query.contentItems.findMany({ where: eq(contentItems.campaignId, campaignId) });
  return items.filter((i) => i.channel === "email");
}

/** A spec campaign sends one email per main cell with its DP cell branched in; an older one, one per cell. */
export const sendsOf = (spec: AssemblyContext["spec"], items: ContentItem[]): Send<ContentItem>[] =>
  spec ? groupSends(items) : items.map((main) => ({ main, dp: null }));

/**
 * One send's inputs as they stand now, and their fingerprint. Assembly stores
 * the fingerprint with the bytes; a render is current while the fingerprint
 * of the same send, taken again, still matches it.
 */
export async function resolveSend(ctx: AssemblyContext, send: Send<ContentItem>) {
  const [main, dp] = await Promise.all([
    currentEmailCopy(send.main.currentVersionId),
    send.dp ? currentEmailCopy(send.dp.currentVersionId) : null,
  ]);
  // The item's key is its cell's as of the last sync; the brief as read now is
  // the truth, and a send with a template of its own still keeps it.
  const touchpoint = touchpointsFor(ctx.brief).find((t) => t.key === send.main.touchpointKey);
  const templateKey = touchpoint ? touchpoint.templateKey || ctx.brief.templateKey : (send.main.templateKey ?? ctx.brief.templateKey);
  // Resolved fresh from the library every time — this is what makes the
  // byte-equality check in the validator meaningful.
  const disclaimer = main?.copy.disclaimerId
    ? ((await db.query.disclaimers.findFirst({ where: eq(disclaimers.id, main.copy.disclaimerId) }))?.text ?? null)
    : null;
  const fingerprint =
    main && (!send.dp || dp)
      ? renderFingerprint({
          mainVersionId: main.id,
          dpVersionId: dp?.id ?? null,
          templateKey,
          templateSource: templateFor(templateKey) ? templateSourceHash() : null,
          briefVersionId: ctx.briefVersionId,
          disclaimer,
          hero: ctx.hero,
          icons: ctx.icons,
          ...(ctx.spot ? { spot: ctx.spot } : {}),
          footer: ctx.footer,
          ...(ctx.shellBlocksOff.length ? { shellBlocksOff: ctx.shellBlocksOff } : {}),
          ...(fingerprintCtaColour(ctx.kit, ctx.ctaColour) ? { ctaColour: ctx.ctaColour } : {}),
          ...(Object.keys(ctx.templateSlots).length ? { templateSlots: ctx.templateSlots } : {}),
          ...(ctx.badge?.kind === "built" ? { badge: ctx.badge.badge } : {}),
          ...(ctx.kit !== DEFAULT_TEMPLATE_KIT ? { kit: ctx.kit } : {}),
          ...(ctx.dpAttribute !== DEFAULT_DP_ATTRIBUTE ? { dpAttribute: ctx.dpAttribute } : {}),
        })
      : null;
  return { main, dp, templateKey, disclaimer, fingerprint };
}

async function currentEmailCopy(versionId: string | null) {
  if (!versionId) return null;
  const version = await db.query.contentVersions.findFirst({
    where: eq(contentVersions.id, versionId),
  });
  const copy = version?.payload as EmailCopy | undefined;
  return version && copy?.channel === "email" ? { id: version.id, copy } : null;
}

/** The one place a send's `assemble()` inputs are built, so a preview and an assembly cannot drift. */
export function assembleInputFor(
  ctx: AssemblyContext,
  send: Send<ContentItem>,
  resolved: { templateKey: string; copy: EmailCopy; dpCopy: EmailCopy | null; disclaimer: string | null },
): AssembleInput {
  const { brief, spec, plan, footer, hero, spot, icons, shellBlocksOff, ctaColour } = ctx;
  return {
    templateKey: resolved.templateKey,
    copy: resolved.copy,
    facts: brief.facts,
    disclaimerText: resolved.disclaimer,
    hero: hero?.slot ?? null,
    spot: spot?.slot ?? null,
    icons: icons.map((i) => i?.slot ?? null),
    footerSnippet: footer,
    shellBlocksOff,
    ctaColour,
    kit: ctx.kit,
    dpAttribute: ctx.dpAttribute,
    ...(ctx.badge?.kind === "built" && { badge: ctx.badge.badge }),
    ...(plan && {
      liquid: {
        plan,
        translateAs: spec?.translationWrapper ? send.main.touchpointKey : null,
        dp: resolved.dpCopy,
      },
    }),
  };
}

/**
 * The approved hero and icons, with their public URLs where recorded. Icons
 * keep the order their slots were created in, which is the order they pair
 * with the bullets; an icon not approved yet stays in its place as null, so
 * the ones after it still sit beside their own bullets. Without a public URL or base URL the src falls back to a
 * placeholder host, so the render is still inspectable; the validator flags it
 * and the export's manifest tells the developer what to host.
 */
async function approvedImages(campaignId: string, baseUrl: string) {
  const rows = await db.query.assets.findMany({
    where: eq(assets.campaignId, campaignId),
    orderBy: (a, { asc }) => [asc(a.createdAt)],
  });
  const approved = async (asset: (typeof rows)[number]) => {
    if (asset.status !== "approved" || !asset.currentVersionId) return null;
    const version = await db.query.assetVersions.findFirst({
      where: eq(assetVersions.id, asset.currentVersionId),
    });
    return version ? { versionId: version.id, slot: toImageSlot(version, baseUrl) } : null;
  };
  const hero = rows.find((a) => a.kind === "hero" && a.status === "approved");
  const spot = rows.find((a) => a.kind === "spot" && a.status === "approved");
  const icons = await Promise.all(rows.filter((a) => a.kind === "icon").map(approved));
  return {
    hero: hero ? await approved(hero) : null,
    spot: spot ? await approved(spot) : null,
    icons,
  };
}

export function toImageSlot(
  version: {
    publicUrl: string | null;
    publicUrl2x: string | null;
    altText: string | null;
    filename: string;
    width: number;
    height: number;
  },
  baseUrl: string,
) {
  const src =
    version.publicUrl ||
    (baseUrl
      ? `${baseUrl.replace(/\/$/, "")}/${version.filename}`
      : `https://ASSET-HOST-NOT-CONFIGURED.invalid/${version.filename}`);
  return {
    src,
    src2x: version.publicUrl2x ?? null,
    alt: version.altText ?? "",
    width: version.width,
    height: version.height,
    href: null as string | null,
  };
}
