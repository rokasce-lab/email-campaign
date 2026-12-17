import fs from "node:fs/promises";
import { variantSlug } from "@/lib/schemas/variant-key";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { assets, assetVersions, campaigns } from "@/server/db/schema";
import { currentBrief, currentSpec } from "@/server/actions/copy";
import { inboxTestCsv, inboxTestEmails } from "@/server/export/inbox-test";
import { appMessagesCsv, pasteReadyFiles, type AppMessage } from "@/server/export/app-messages";
import { appMessagesFor } from "@/server/copy/app-messages";
import { emailTemplateOf } from "@/lib/spec/rules";
import { appImageChannelOf } from "@/lib/spec/app-images";
import type { AssetKind } from "@/lib/schemas/types";
import { liquidPlanFor } from "@/server/templates/liquid";
import { getCurrentUser } from "@/server/auth";
import { getConfig } from "@/server/config";
import { rendersForCampaign } from "@/server/actions/render";
import { assetPath } from "@/server/assets/store";
import { logEvent } from "@/server/workflow/engine";
import { ROLE_LABELS } from "@/server/auth";
import { exportable, positionOf, STATE_LABELS } from "@/server/workflow/states";

/**
 * Campaign export.
 *
 * Ships the HTML, the plain-text alternative, the image files and — the part
 * that matters while there is no CDN — an image manifest plus a README telling
 * the developer exactly what to upload where. Without that, an export with
 * unhosted images looks finished and is not.
 *
 * `?only=templates` is the email templates alone: the same templates/ files,
 * nothing else, for pasting into Braze.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return new Response("Not signed in", { status: 401 });

  const { id } = await params;
  const campaign = await db.query.campaigns.findFirst({
    where: eq(campaigns.id, id),
  });
  if (!campaign) return new Response("Not found", { status: 404 });

  // DESIGN.md §2.3: nothing customer-facing leaves the tool without sign-off.
  // A valid session alone used to be enough, so any signed-in user could pull
  // the production HTML mid-assembly, before either QA key existed.
  if (!exportable(positionOf(campaign)))
    return new Response(
      campaign.pausedAt
        ? "This campaign is paused. Resume it to export."
        : `This campaign is at ${STATE_LABELS[campaign.status]}. The export is available at the Output step.`,
      { status: 409 },
    );

  if (!["developer", "retention", "admin"].includes(user.role))
    return new Response(
      `${ROLE_LABELS[user.role]} accounts cannot export production HTML — the requester or the email developer does that.`,
      { status: 403 },
    );

  const [rows, config, brief, spec] = await Promise.all([
    rendersForCampaign(id),
    getConfig(),
    currentBrief(id),
    currentSpec(id),
  ]);
  const jiraKey = spec?.details.jiraKey || null;
  const otherTemplate = spec ? (emailTemplateOf(spec.details)?.other ?? null) : null;
  if (rows.length === 0)
    return new Response("Nothing has been assembled yet", { status: 409 });
  const outOfDate = rows.filter((r) => !r.current).length;
  if (outOfDate > 0)
    return new Response(
      `${outOfDate} email(s) changed after they were assembled. Assemble again on the Output tab, then export.`,
      { status: 409 },
    );

  const templatesOnly = new URL(request.url).searchParams.get("only") === "templates";
  const fileName = (row: (typeof rows)[number]) =>
    [campaign.slug, row.touchpointKey, row.channel, variantSlug(row.variantKey)].filter(Boolean).join("-");

  if (templatesOnly) {
    // These go straight into Braze, with no manifest to say what failed: refuse them as the upload does.
    const failing = rows.filter((r) => r.status === "failed").length;
    if (failing > 0)
      return new Response(
        `${failing} email(s) failed validation. Fix them and assemble again on the Output tab, then download.`,
        { status: 409 },
      );
    const templates = new JSZip();
    for (const row of rows) templates.file(`templates/${fileName(row)}.html`, row.html);
    await logEvent({
      campaignId: id,
      actorId: user.id,
      type: "campaign.exported",
      payload: { emails: rows.length, images: 0, appMessages: 0, only: "templates" },
    });
    return new Response(new Uint8Array(await templates.generateAsync({ type: "nodebuffer" })), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${campaign.slug}-email-templates.zip"`,
      },
    });
  }

  const zip = new JSZip();
  const manifest: Array<Record<string, unknown>> = [];

  for (const row of rows) {
    // The touchpoint has to be in the filename. Built from variant+sequence
    // alone, every touchpoint of a multi-send campaign collapsed onto the same
    // name — Early Renewal's four touchpoints x two verticals all became
    // "<slug>-A-" and silently overwrote each other inside the zip.
    const name = fileName(row);

    zip.file(`templates/${name}.html`, row.html);
    zip.file(`text/${name}.txt`, row.plainText);
    const braze = row.report?.braze ?? null;
    manifest.push({
      file: `templates/${name}.html`,
      touchpoint: row.touchpointKey,
      variant: row.variantKey,
      htmlHash: row.htmlHash,
      validation: row.status,
      errors: row.report?.errors ?? [],
      warnings: row.report?.warnings ?? [],
      ...(braze && {
        subject: braze.subject,
        preheader: braze.preheader,
        liquid: braze.tokens,
        dpBranch: braze.dpBranch,
        translationTags: braze.translated,
      }),
    });
  }
  zip.file("inbox-test.csv", inboxTestCsv(await inboxTestEmails(rows, brief)));

  /* app messages ---------------------------------------------------------- */
  // Every channel but email is handed over as text, not assembled into HTML: their
  // strings go out as they were written, in the order the copy screen lists them,
  // with the deal's prices as its Braze variables.
  const liquidPlan = spec ? liquidPlanFor(spec) : null;
  const appMessages: AppMessage[] = await appMessagesFor(id, brief, liquidPlan);
  const tagApp = Boolean(spec?.translationWrapper);
  if (appMessages.length > 0) zip.file("app-messages.csv", appMessagesCsv(appMessages, tagApp));
  if (tagApp) for (const f of pasteReadyFiles(appMessages)) zip.file(f.path, f.content);

  /* images ---------------------------------------------------------------- */
  const assetRows = await db.query.assets.findMany({
    where: eq(assets.campaignId, id),
  });
  const images: Array<Record<string, unknown>> = [];

  for (const asset of assetRows) {
    if (!asset.currentVersionId) continue;
    const version = await db.query.assetVersions.findFirst({
      where: eq(assetVersions.id, asset.currentVersionId),
    });
    if (!version) continue;

    try {
      const bytes = await fs.readFile(assetPath(version.storageKey));
      zip.file(`images/${version.filename}`, bytes);
    } catch {
      // The record survives even if the file is gone; say so rather than
      // silently shipping a manifest entry with no file behind it.
      zip.file(
        `images/${version.filename}.MISSING.txt`,
        "This file was recorded in the database but could not be read from the volume.",
      );
    }

    images.push({
      filename: version.filename,
      kind: asset.kind,
      width: version.width,
      height: version.height,
      bytes: version.bytes,
      altText: version.altText,
      publicUrl: version.publicUrl ?? null,
      status: asset.status,
    });
  }

  zip.file(
    "manifest.json",
    JSON.stringify(
      {
        jiraKey,
        ...(otherTemplate && { emailTemplate: { kind: "other", description: otherTemplate, builtOn: "plain text, no image" } }),
        campaign: { name: campaign.name, slug: campaign.slug, status: campaign.status },
        exportedAt: new Date().toISOString(),
        exportedBy: user.email,
        publicAssetBaseUrl: config.publicAssetBaseUrl || null,
        emails: manifest,
        images,
      },
      null,
      2,
    ),
  );

  const needsHosting = images.filter((i) => !i.publicUrl);
  zip.file(
    "README.txt",
    [
      `${campaign.name} — export`,
      ...(jiraKey ? [`Jira: ${jiraKey}`] : []),
      ...(otherTemplate
        ? [
            "",
            "OTHER EMAIL TEMPLATE. The requester asked for a template the tool",
            "does not have. These emails are built on plain text with no image;",
            "adjust them to match:",
            `  ${otherTemplate}`,
          ]
        : []),
      "",
      "templates/  the assembled emails. Paste each into a Braze email template,",
      "        or use the upload on the Output screen, which does it for you.",
      "text/   the plain-text alternative for each email.",
      "images/ the approved image files.",
      ...(images.some((i) => appImageChannelOf(i.kind as AssetKind))
        ? [
            "        The modal and content card images are among them, named",
            "        modal_… and card_… with braze in the name. They are not in",
            "        any HTML: upload each to the Braze media library and set it",
            "        as the image of its message.",
          ]
        : []),
      "inbox-test.csv  each email's subject options, each paired with every",
      "        preheader written for its send. Send each row with that send and",
      "        variant's HTML to every test inbox.",
      ...(appMessages.length > 0
        ? [
            "app-messages.csv  the push, modal, slide-up, content card and UCP",
            "        banner copy, one row per field, with each item's review",
            "        status. These channels are not assembled into HTML; set",
            "        them up from this sheet.",
            ...(tagApp
              ? [
                  "        translation_id and tagged give each string's Braze translation",
                  "        id and the string inside its tag.",
                  "app-messages/  one file per message, each field labelled with",
                  "        its translation id and its text in the tag, as plain text:",
                  "        paste each into the matching field in Braze. Ids are",
                  "        <send>_<channel>_<field>, with _dp for the DP version, and",
                  "        stay the same on every export. Text that branches on a",
                  "        Liquid {% if %} has one tag per branch, _part<n>, and the",
                  "        {% if %} stays outside the tags.",
                ]
              : []),
            ...(liquidPlan?.include && liquidPlan.prices.length > 0
              ? [
                  "        Prices in it are Braze variables, as in the email: include",
                  `        ${liquidPlan.include} in each message that quotes one.`,
                ]
              : []),
          ]
        : []),
      "",
      needsHosting.length > 0
        ? [
            "BEFORE SENDING — images are not hosted yet.",
            "",
            `${needsHosting.length} image(s) have no public URL. Mail clients fetch`,
            "images from the open internet, so the src attributes in these files",
            "do not resolve as they stand.",
            "",
            "Either:",
            "  1. upload images/ to the Braze media library, then record the",
            "     returned URLs against each asset in Content Factory and",
            "     re-export; or",
            "  2. set the PUBLIC_ASSET_BASE_URL setting once a CDN exists.",
            "",
            "Files needing a host:",
            ...needsHosting.map((i) => `  - ${i.filename}`),
          ].join("\n")
        : "All images carry public URLs.",
      "",
      "Braze Liquid (the footer snippet, personalization tags) is preserved",
      "verbatim and will resolve inside Braze.",
      ...(rows.some((r) => r.report?.braze)
        ? [
            "",
            "Prices and the CTA link are Braze variables, never literal values.",
            "The deal's content block is included at the top of the body and",
            "defines them. The offer-duration block sits after the body text,",
            "directly above the CTA button, and the footer block ends the",
            "email, both as named in the campaign",
            "details. A send with a DP version is one file: its body",
            "branches on custom_attribute DP. manifest.json gives each email's",
            "subject and preheader as Braze should get them.",
            "",
            "Translation tags, where on, wrap each copy slot. Their ids are",
            "<send>_<slot>, with _<n> for numbered paragraphs and bullets and",
            "_dp for the DP version of a slot, and stay the same for the same",
            "slot on every export, so Crowdin keeps its translations.",
          ]
        : []),
      "",
      "The export does not check that the content blocks these emails name",
      "exist in your workspace. Uploading from the Output screen does; if you",
      "paste by hand, confirm them before sending.",
    ].join("\n"),
  );

  const blob = await zip.generateAsync({ type: "nodebuffer" });
  await logEvent({
    campaignId: id,
    actorId: user.id,
    type: "campaign.exported",
    payload: { emails: rows.length, images: images.length, appMessages: appMessages.length },
  });

  return new Response(new Uint8Array(blob), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${campaign.slug}-export.zip"`,
    },
  });
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
