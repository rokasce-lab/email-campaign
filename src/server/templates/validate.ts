import * as cheerio from "cheerio";
import type { BriefFacts } from "@/lib/schemas/brief";
import type { ValidationReport } from "@/lib/schemas/types";
import { CHECKERS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { NEVER_ALLOWED_HOSTS } from "@/server/guardrails/urls";
import type { EmailBadge } from "@/lib/spec/badge";
import { heroDisplaySize, HERO_SIZE } from "@/lib/schemas/asset-specs";
import type { TemplateKitId } from "@/lib/template-kits";
import { BADGE_STRIP_MARK } from "./blocks";
import { kitFor } from "./kits";
import { templateFor } from "./registry";
import { literalPattern } from "./liquid";
import { findLiquidNesting, findUnbalancedTags } from "./tag-balance";

/**
 * The assembly gate (DESIGN.md §8.2). Runs on the rendered bytes rather than
 * on the inputs, so it catches anything the assembler itself gets wrong.
 *
 * One §8.2 rule is deliberately absent: verifying that each footer reference
 * (a `{{ snippet }}` or a `{{content_blocks.${...}}}`) exists needs the Braze
 * API, and belongs to a workspace, so it is checked when the email is uploaded
 * (`server/braze/upload.ts`), not here. The gap is recorded in the report so
 * nobody who takes the export instead mistakes silence for a pass.
 *
 * Spacing and text-style rules apply to the content region only. The shell
 * around it is the production export, which uses spacers (9/27/40/56px) and
 * markup the design-system rules do not describe, and is verified by the export.
 */

/** Gmail clips at ~102 KB and hides the footer and unsubscribe link with it. */
export const MAX_HTML_BYTES = 102 * 1024;

/**
 * A link as written in the fact sheet. Assembly appends the link variable
 * ({{link_currency}}) at the end of the address, before any #fragment, and
 * starts a query string for it if needed; only that is taken out again.
 * Liquid anywhere else stays, so it cannot stand in for part of the address.
 */
const withoutLinkSuffix = (href: string): string =>
  href.replace(/(?:\{\{[^}]*\}\})+(?=#|$)/, "").replace(/\?(?=#|$)/, "");

export type ValidateInput = {
  html: string;
  plainText: string;
  /** As stored; a key saved before the two choices names its layout too. */
  templateKey: string;
  facts: BriefFacts;
  subject: string;
  preheader: string;
  /** Byte-equality re-check against the library at build time. */
  expectedDisclaimer: string | null;
  campaignSlug: string;
  /** False while images are still local-only and not publicly reachable. */
  imagesArePublic: boolean;
  /** Deal amounts that must reach Braze as Liquid variables, never as text. */
  literalPrices?: string[];
  /** The footer reference assembly put in: the spec's footer block, or the configured footer. */
  footer: string;
  /** Step 1's content blocks a spec email carries, each exactly once. */
  contentBlocks: string[];
  /** The spec's badge pick; a built one must be in the email once, anything else not at all. */
  badge: EmailBadge | null;
  /** The product's template kit; NordVPN's when absent. */
  kit?: TemplateKitId;
};

export function validateRender(input: ValidateInput): ValidationReport {
  const errors: ValidationReport["errors"] = [];
  const warnings: ValidationReport["warnings"] = [];
  const fail = (rule: string, detail: string, span?: string) =>
    errors.push({ rule, detail, span });
  const warn = (rule: string, detail: string, span?: string) =>
    warnings.push({ rule, detail, span });

  const $ = cheerio.load(input.html);
  const kit = kitFor(input.kit);
  const content = kit.check.contentRegion($);
  const bytes = Buffer.byteLength(input.html, "utf8");

  /* 1 — size ------------------------------------------------------------- */
  if (bytes > MAX_HTML_BYTES)
    fail(
      "html_size",
      `Rendered HTML is ${(bytes / 1024).toFixed(1)} KB. Gmail clips above ${
        MAX_HTML_BYTES / 1024
      } KB, which hides the footer and the unsubscribe link.`,
    );

  /* 2 — the kit's design rules ------------------------------------------ */
  for (const f of kit.check.design($, content)) fail(f.rule, f.detail, f.span);

  const buttons = kit.check.buttons($);
  if (buttons === 0)
    fail("cta_missing", "The email has no CTA button.");
  else if (buttons > 1)
    fail(
      "cta_multiple",
      `${buttons} CTA buttons found; the design system allows exactly one.`,
    );

  /* 4 — images ------------------------------------------------------------ */
  // The logo lives in the shell, which the export verifies, and has an empty alt there.
  const images = content.find("img");
  images.each((_, el) => {
    const img = $(el);
    const src = img.attr("src") ?? "";
    if (!img.attr("alt")?.trim())
      fail("image_alt", `Image ${src} has no alt text.`, src);
    if (!img.attr("width") || !img.attr("height"))
      fail(
        "image_dimensions",
        `Image ${src} is missing an explicit width/height attribute — Outlook needs both.`,
        src,
      );
  });
  $("img").each((_, el) => {
    const src = $(el).attr("src") ?? "";
    if (src.startsWith("/") || src.startsWith("data:"))
      fail(
        "image_not_public",
        `Image "${src}" is not an absolute public URL. Mail clients fetch images from the open internet.`,
        src,
      );
  });
  if (images.length > 0 && !input.imagesArePublic)
    warn(
      "image_hosting_pending",
      "Images do not have public URLs yet. Uploading to Braze puts them in its media library. With the export, upload them yourself and record the returned URLs before sending.",
    );

  /* 5 — links and UTMs ---------------------------------------------------- */
  const hrefs = $("a[href]")
    .map((_, el) => $(el).attr("href") ?? "")
    .get()
    .filter((h) => h.startsWith("http"));

  for (const href of hrefs) {
    let host = "";
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch {
      fail("link_malformed", `"${href}" is not a valid URL.`, href);
      continue;
    }
    if (href.startsWith("http://"))
      fail("link_insecure", `"${href}" is not HTTPS.`, href);
    if (NEVER_ALLOWED_HOSTS.some((bad) => host.includes(bad)))
      fail(
        "link_forbidden_host",
        `"${host}" is an internal host and must never ship to customers.`,
        href,
      );
    if (!input.facts.urls.some((u) => href.startsWith(u.url) || withoutLinkSuffix(href).startsWith(u.url)))
      fail(
        "link_not_in_facts",
        `"${href}" is not in the brief fact sheet.`,
        href,
      );

    const params = new URL(href).searchParams;
    if (!params.get("utm_campaign"))
      warn("utm_missing", `"${href}" has no utm_campaign parameter.`, href);
    else if (params.get("utm_campaign") !== input.campaignSlug)
      warn(
        "utm_mismatch",
        `utm_campaign is "${params.get("utm_campaign")}" but the campaign slug is "${input.campaignSlug}".`,
        href,
      );
  }

  /* 6 — Braze Liquid ------------------------------------------------------ */
  // CSS closes a media query with "}}": the stylesheet is not Liquid.
  const liquidText = input.html.replace(/<style[^>]*>[\s\S]*?<\/style>/g, "");
  const opens = (liquidText.match(/\{\{/g) ?? []).length;
  const closes = (liquidText.match(/\}\}/g) ?? []).length;
  if (opens !== closes)
    fail(
      "liquid_unbalanced",
      `Unbalanced Liquid braces: ${opens} "{{" against ${closes} "}}".`,
    );

  const tagOpens = (input.html.match(/\{%/g) ?? []).length;
  const tagCloses = (input.html.match(/%\}/g) ?? []).length;
  if (tagOpens !== tagCloses)
    fail(
      "liquid_unbalanced",
      `Unbalanced Liquid tags: ${tagOpens} "{%" against ${tagCloses} "%}".`,
    );

  const footerRefs = input.footer.trim() ? input.html.split(input.footer).length - 1 : 0;
  if (footerRefs === 0)
    fail(
      "footer_snippet_missing",
      "The footer reference is missing. It carries the business address and the unsubscribe link, both of which are mandatory.",
    );
  else if (footerRefs > 1)
    fail(
      "footer_snippet_duplicate",
      `The footer reference appears ${footerRefs} times; it must appear exactly once.`,
    );
  else
    warn(
      "snippet_existence_unverified",
      `Footer reference ${input.footer} is not checked here. Uploading to Braze checks that it exists in that workspace. With the export, confirm it yourself before sending.`,
    );

  for (const block of input.contentBlocks) {
    const count = input.html.split(block).length - 1;
    if (count !== 1)
      fail(
        "content_block_count",
        `The content block ${block} from the campaign details appears ${count} times; it must appear exactly once.`,
        block,
      );
  }

  const strips = input.html.split(BADGE_STRIP_MARK).length - 1;
  const expectedStrips = input.badge?.kind === "built" && kit.badgeStrip ? 1 : 0;
  if (strips !== expectedStrips)
    fail(
      "badge_count",
      `The email has ${strips} badge strip${strips === 1 ? "" : "s"}; the campaign details ask for ${expectedStrips}.`,
    );
  if (input.badge?.kind === "described")
    warn(
      "badge_not_built",
      `The badge "${input.badge.text}" is described in words and has no design yet; the email goes without it.`,
    );
  if (input.badge?.kind === "built" && !kit.badgeStrip)
    warn("badge_not_built", `This product's email template has no badge design yet; the email goes without the badge.`);

  // Personalization tags outside snippets need a default, or the email ships
  // a blank where a name should be.
  for (const tag of input.html.match(/\{\{\s*(?!\{)[a-z_.]+\s*\}\}/gi) ?? [])
    if (!tag.includes("default"))
      warn(
        "personalization_no_default",
        `${tag} has no "| default:" fallback.`,
        tag,
      );

  for (const detail of findLiquidNesting(input.html))
    fail("liquid_nesting", detail);

  for (const literal of input.literalPrices ?? [])
    if (literal && literalPattern(literal).test(input.html))
      fail(
        "literal_price",
        `${literal} is in the email as text. Prices must be the Braze variable from the deal, so each recipient sees their own currency.`,
        literal,
      );

  /* 6b — tag balance ----------------------------------------------------- */
  for (const detail of findUnbalancedTags(input.html))
    fail("html_tag_balance", detail);

  /* 7 — subject, preheader, disclaimer, plain text ------------------------ */
  for (const f of CHECKERS.subject(input.subject, "subject", DEFAULT_LIMITS))
    f.level === "fail"
      ? fail(f.rule, f.detail)
      : warn(f.rule, f.detail);
  for (const f of CHECKERS.preheader(
    input.preheader,
    "preheader",
    DEFAULT_LIMITS,
  ))
    f.level === "fail" ? fail(f.rule, f.detail) : warn(f.rule, f.detail);

  if (input.expectedDisclaimer) {
    const rendered = kit.check.disclaimer($).trim();
    if (rendered !== input.expectedDisclaimer.trim())
      fail(
        "disclaimer_drift",
        "The rendered disclaimer does not match the current library version byte-for-byte. The library was probably updated after the copy was approved — re-approve the affected fields.",
      );
  }

  if (!input.plainText.trim())
    fail("plaintext_missing", "The plain-text alternative is empty.");

  /* 8 — slot completeness -------------------------------------------------- */
  const def = templateFor(input.templateKey);
  if (!def) fail("slot_missing", `Template "${input.templateKey}" is not one the app has.`);
  else {
    const { heroes, spots, icons, iconRows: rows } = kit.check.images($, content);
    if (def.requiresSpot && spots === 0)
      fail("slot_missing", `Template "${def.name}" requires a spot image but none was supplied.`);
    if (def.requiresHero && heroes.length === 0)
      fail("slot_missing", `Template "${def.name}" requires a hero image but none was supplied.`);
    // The hero shows 513 wide at its file's own aspect, so its height says which cut was approved.
    const size = HERO_SIZE;
    const shown = heroDisplaySize(size, kit.heroWidth);
    if (def.requiresHero && heroes.some((el) => Number($(el).attr("height")) !== shown.height))
      fail(
        "hero_size",
        `Template "${def.name}" takes a ${size.width}×${size.height} hero, and the approved hero is another size. Approve a ${size.width}×${size.height} hero on the Visuals step, or pick the image that fits it in Campaign details.`,
      );
    if (def.supportsIcons && icons < rows)
      fail(
        "slot_missing",
        `Template "${def.name}" puts an icon beside every bullet, and ${rows - icons} of ${rows} bullet${rows === 1 ? " has" : "s have"} no approved icon. On the Visuals tab, press Prepare visuals to get an icon suggested for each bullet without one (bullets added after the icons were picked have none), approve it, then assemble again.`,
      );
  }

  /* 9 — dark mode heuristics (advisory) ------------------------------------ */
  if (/color:\s*#f{3,6}/i.test(input.html))
    warn(
      "dark_mode_white_text",
      "Near-white text found; in forced dark mode this can end up white on white.",
    );

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { bytes, imageCount: images.length, linkCount: hrefs.length },
  };
}
