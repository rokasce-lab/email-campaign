/**
 * The email design system, as code.
 *
 * PROVENANCE — every string below marked [VERIFIED] is copied byte-for-byte
 * from the production markup in docs/source-extracts/email-html-design-system.txt
 * (extracted from docs/source-extracts/email-html-design-system.txt). Do not
 * "tidy" them: the redundant `margin-bottom: 0` after `margin: 0`, the
 * `!important` on font-weight, the duplicated `Inter,Inter` in the header font
 * stack and the MSO `<br />` conditionals around lists are all deliberate and
 * all load-bearing in some client.
 *
 * The shell and the CTA button are verified against the Braze export in
 * templates/source/. The icon row is verified against
 * V-Onboarding_DWM_14d_LocV.html in templates/source/uat-2026-11-26/; see
 * docs/TEMPLATES-PENDING-VERIFICATION.md.
 */

import type { Badge } from "@/lib/spec/badge";
import { parseCopyLinks } from "@/lib/copy-links";
import { SHELL, SHELL_MARKERS } from "./shell";
import type { ShellOptions } from "./kits/types";

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Braze Liquid: `{{ first_name | default: 'there' }}` and `{% if %}` blocks. */
const LIQUID = /(\{\{.*?\}\}|\{%.*?%\})/gs;

/**
 * HTML-escapes copy while leaving Braze Liquid intact. Escaping the quotes
 * inside `{{ first_name | default: 'there' }}` would silently break the
 * personalization tag, so Liquid spans are lifted out, the rest is escaped,
 * and the spans are put back byte-identical.
 */
const esc = (s: string): string =>
  s
    .split(LIQUID)
    .map((part, i) => (i % 2 === 1 ? part : escapeHtml(part)))
    .join("");

/** Preserves author line breaks (signatures) without allowing markup through. */
const escMultiline = (s: string): string =>
  esc(s).replace(/\r?\n/g, "<br />");

/** A link key's address, from the brief's fact sheet. */
export type LinkHrefs = ReadonlyMap<string, string>;
const NO_LINKS: LinkHrefs = new Map();

/** [VERIFIED] The inline link of V-Xsell-Incogni's terms and privacy policy line. */
const LINK_STYLE = "color: rgb(0, 0, 0);";

/**
 * Escaped copy with each `[label](key)` as a link. A key the fact sheet does
 * not have shows its label as text; the guardrails fail the copy for it.
 */
const escLinked = (s: string, links: LinkHrefs): string =>
  parseCopyLinks(s)
    .map((seg) => {
      if (seg.kind === "text") return esc(seg.text);
      const href = links.get(seg.key);
      return href
        ? `<a href="${esc(href)}" rel="noopener" style="${LINK_STYLE}" target="_blank">${esc(seg.label)}</a>`
        : esc(seg.label);
    })
    .join("")
    .replace(/\r?\n/g, "<br />");

const HEADER_STYLE =
  "margin: 0; margin-bottom: 0; color: #000000; font-family: Inter,Inter,Roboto,Helvetica,sans-serif; font-size: 30px; font-weight: 500!important; hyphens: none!important; line-height: 1.3; padding: 0; text-align: left;";

const BODY_STYLE =
  "margin: 0; margin-bottom: 0; color: #000000; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 400!important; hyphens: none!important; line-height: 1.3; padding: 0; text-align: left;";

const SMALL_STYLE =
  "margin: 0; margin-bottom: 0; color: #000000; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 14px; font-weight: 400!important; hyphens: none!important; line-height: 1.3; padding: 0; text-align: left;";

/** [VERIFIED] Header — 30px, weight 500. */
export const header = (text: string): string =>
  `<p class="h2 fwm" style="${HEADER_STYLE}">${escMultiline(text)}</p>`;

/** [VERIFIED] Body text — 16px, weight 400. */
export const body = (text: string, links: LinkHrefs = NO_LINKS): string =>
  `<p class="h4 fwr lead" style="${BODY_STYLE}">${escLinked(text, links)}</p>`;

/** [VERIFIED] Small text — 14px. Used for the disclaimer. */
export const small = (text: string): string =>
  `<p class="small fwr" style="${SMALL_STYLE}">${escMultiline(text)}</p>`;

/**
 * [VERIFIED] Spacer table. The design system's only spacing mechanism —
 * margins are unreliable across clients, so vertical rhythm is a table row of
 * a fixed pixel height.
 *
 * Allowed heights come from the spacing rules: header→body 32, body→body 24,
 * body→image 24, body→signature 24, body→CTA 32, CTA→signature 32, bullets→text 10.
 */
export const SPACER_HEIGHTS = [10, 24, 32] as const;
export type SpacerHeight = (typeof SPACER_HEIGHTS)[number];

const spacerTable = (heightAttr: string, px: number, joiner: string): string =>
  [
    `<table class="spacer" style="border-collapse: collapse; border-spacing: 0; padding: 0; text-align: left; vertical-align: top; width: 100%;">`,
    `<tbody>`,
    `<tr style="padding: 0; text-align: left; vertical-align: top;">`,
    `<td height="${heightAttr}" style="-moz-hyphens: none; -webkit-hyphens: none; margin: 0; border-collapse: collapse!important; color: #0a0a0a; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: ${px}px; font-weight: 400; hyphens: none; line-height: ${px}px; mso-line-height-rule: exactly; padding: 0; text-align: left; vertical-align: top; word-wrap: break-word;"></td>`,
    `</tr>`,
    `</tbody>`,
    `</table>`,
  ].join(joiner);

export const spacer = (h: SpacerHeight): string => spacerTable(String(h), h, "");

/** [VERIFIED] The `<li>` style of V-DedicatedIP and V-Xsell-Incogni, verbatim: it is not the body style. */
export const LI_STYLE =
  "color: rgb(0, 0, 0); font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; line-height: 1.3; margin: 0px; padding: 0px; text-align: left; font-weight: 400 !important; hyphens: none !important;";

/**
 * [VERIFIED] Bulleted list, including the MSO conditional `<br />` pair that
 * stops Outlook collapsing the spacing around the list, and the empty
 * `display:none` div that follows it.
 */
export const bullets = (
  items: Array<{ lead: string; text: string }>,
  links: LinkHrefs = NO_LINKS,
): string => {
  if (items.length === 0) return "";
  const lis = items
    .map((item) => {
      const lead = item.lead.trim()
        ? `<strong>${esc(item.lead)}</strong> `
        : "";
      return `<li class="h4 fwr lead" style="${LI_STYLE}">${lead}${escLinked(item.text, links)}</li>`;
    })
    .join("\n");

  return (
    `<!--[if gte mso 9]><br /><![endif]--> <ul class="fixed-ul" style="list-style-type: disc;">\n` +
    `${lis}\n` +
    `</ul> <div style="display: none;"></div>\n` +
    `<!--[if gte mso 9]> <br /><![endif]-->`
  );
};

export type ImageSlot = {
  src: string;
  src2x?: string | null;
  alt: string;
  width: number;
  height: number;
  href?: string | null;
};

/** [VERIFIED] Standard image: link + alt text + explicit dimensions. */
export const image = (img: ImageSlot): string => {
  const tag =
    `<img alt="${esc(img.alt)}" height="${img.height}" src="${esc(img.src)}" ` +
    `style="clear: both; display: block; max-width: 100%; outline: 0px; text-decoration: none; width: auto;" ` +
    `width="${img.width}">`;
  const inner = img.href
    ? `<a href="${esc(img.href)}" rel="noopener" target="_blank">${tag}</a>`
    : tag;
  return `<div>${inner}</div>`;
};

/**
 * [VERIFIED] The icon row of V-Onboarding_DWM_14d_LocV.html, verbatim: the
 * text styles are the body style with the real weights (500 for the lead, 400
 * for the text, neither `!important`), and the box is 42 in the attribute and
 * 43px in the CSS, as the export has it. The validator allows these styles
 * only inside the column.
 */
export const ICON_ROW = {
  columnStyle: "display: inline-block; width: 77%; vertical-align: top;",
  leadStyle:
    "margin: 0; margin-bottom: 0; color: #000000; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 500; hyphens: none!important; line-height: 1.3; padding: 0; text-align: left;",
  textStyle:
    "margin: 0; margin-bottom: 0; color: #000000; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 400; hyphens: none!important; line-height: 1.3; padding: 0; text-align: left;",
  imgStyle:
    "-ms-interpolation-mode: bicubic; clear: both; display: inline-block; height: 43px; max-width: 100%; outline: 0; text-decoration: none; vertical-align: top; width: 43px;",
  box: 42,
  /** The gap between the lead and the text. It exists only inside the column. */
  gap: 4,
} as const;

export type IconSlot = { src: string; alt: string; title: string };

/**
 * One row of the "With icons" layout: the icon beside a column holding the
 * lead and the text. Line ends are LF, like every block. A missing icon keeps
 * the column, so approved copy is never dropped for want of a picture, and a
 * blank lead drops the lead and its gap.
 */
export const iconRow = (
  row: {
    icon: IconSlot | null;
    lead: string;
    text: string;
  },
  links: LinkHrefs = NO_LINKS,
): string => {
  const img = row.icon
    ? `<img alt="${esc(row.icon.alt)}" height="${ICON_ROW.box}" src="${esc(row.icon.src)}" style="${ICON_ROW.imgStyle}" title="${esc(row.icon.title)}" width="${ICON_ROW.box}"/>&nbsp;&nbsp;\n`
    : "";
  const lead = row.lead.trim()
    ? [
        `<p class="h4 fwr lead" style="${ICON_ROW.leadStyle}">${esc(row.lead)}</p>`,
        spacerTable(`${ICON_ROW.gap}px`, ICON_ROW.gap, "\n"),
      ]
    : [];
  return [
    `<div>${img}<div style="${ICON_ROW.columnStyle}">`,
    ...lead,
    `<p style="${ICON_ROW.textStyle}">${escLinked(row.text, links)}</p>`,
    `</div>`,
    `</div>`,
  ].join("\n");
};

/** The width a spot image shows at: half its 340×340 file, as the hero and the icons show at about half theirs. */
export const SPOT_DISPLAY = 170;

export type SpotSlot = ImageSlot & { side: "left" | "right" };

const SPOT_CELL = "margin: 0; padding: 0; text-align: left; vertical-align: top;";

/** Gives a stacked spot row its gap on phones; desktop clients hide it. */
const mobileGap = (): string =>
  spacerTable("24", 24, "").replace('class="spacer"', 'class="spacer visible-xs"').replace("width: 100%;", "width: 100%; display: none; mso-hide: all;");

/**
 * NOT VERIFIED against a sent email: the team's guide shows the spot layouts
 * as pictures only. The spot image beside the opening, in the shell's own
 * Foundation columns: `.columns th.small-12` turns each cell into a full-width
 * block on phones, so the two stack in document order, the image first on the
 * left layout and the text first on the right one.
 */
export const spotRow = (spot: SpotSlot, opening: string, links: LinkHrefs = NO_LINKS): string => {
  const picture = `<th class="small-12 columns" style="${SPOT_CELL} width: ${SPOT_DISPLAY}px;">`;
  const text = (gap: "left" | "right") => `<th class="small-12 columns" style="${SPOT_CELL} padding-${gap}: 24px;">${body(opening, links)}</th>`;
  // A fixed CSS width, unlike the hero's `width: auto`: stacked on a phone the cell is full width, and the file would show at its own 340px.
  const img = image({ ...spot, width: SPOT_DISPLAY, height: Math.round((SPOT_DISPLAY * spot.height) / spot.width) }).replace(
    "width: auto;",
    `width: ${SPOT_DISPLAY}px; height: auto;`,
  );
  const cells =
    spot.side === "left"
      ? [`${picture}${img}${mobileGap()}</th>`, text("left")]
      : [text("right"), `${picture}${mobileGap()}${img}</th>`];
  return [
    `<table class="row" style="border-collapse: collapse; border-spacing: 0; padding: 0; text-align: left; vertical-align: top; width: 100%;">`,
    `<tbody>`,
    `<tr style="padding: 0; text-align: left; vertical-align: top;">`,
    ...cells,
    `</tr>`,
    `</tbody>`,
    `</table>`,
  ].join("\n");
};

export type BadgeLook ={ label: string; background: string; foreground: string; icon: string };

/** From the Personal offer (EB2) and Black Friday emails. Typed on Badge: a badge without a look fails the build. */
export const BADGE_LOOKS: Record<Badge, BadgeLook> = {
  personal_offer: {
    label: "Personal offer",
    background: "#FDF6DE",
    foreground: "#000000",
    icon: "https://sb.nordcdn.com/m/43a92b0a1f464b22/original/icon-sparkles-yellow.png",
  },
  black_friday: {
    label: "Black Friday",
    background: "#151823",
    foreground: "#FEE071",
    icon: "https://braze-images.com/appboy/communication/assets/image_assets/images/68e8b81dc73a1d00737dff3c/original.png?1760081948",
  },
};

/** The style run every strip carries, which the validator counts strips by. */
export const BADGE_STRIP_MARK = "border-radius: 3px 3px 0 0!important; line-height: 16px; height: 52px;";

const BADGE_TEXT_STYLE =
  "margin: 0; margin-bottom: 0; color: #000000; font-family:Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 400; hyphens: none!important; line-height: 1.3; padding: 0; text-align: center;";
const BADGE_ICON_STYLE =
  "-ms-interpolation-mode: bicubic; clear: both; display: inline-block; height: 24; max-width: 100%; outline: 0; text-decoration: none; vertical-align: middle; width: 24px;";
const BADGE_LABEL_STYLE = "display: inline-block; font-size: 12px; font-weight: 500!important; line-height: 10px; vertical-align: middle;";

/**
 * [VERIFIED] The strip above the content table in the Personal offer and Black
 * Friday emails. Line ends are CRLF because it sits in the CRLF shell. The icon
 * is decorative, so its alt is empty; the label is the text. `label` may carry
 * translation tags.
 */
export const badgeStrip = (badge: Badge, label: string): string => {
  const look = BADGE_LOOKS[badge];
  return [
    `<div style="background-color: ${look.background};${BADGE_STRIP_MARK}">&nbsp;`,
    `<p class="text-center" style="${BADGE_TEXT_STYLE}"><img alt="" class="display-inline-vertical" height="24" src="${esc(look.icon)}" style="${BADGE_ICON_STYLE}" title="alert" width="24">&nbsp; <span class="display-inline-vertical micro fwm" style="color: ${look.foreground}; ${BADGE_LABEL_STYLE}">${esc(label)}</span></p>`,
    `</div>`,
    ``,
  ].join("\r\n");
};

/**
 * [VERIFIED] Desktop / mobile pair. The design system ships both and lets the
 * client CSS decide; the validator checks that they always appear together.
 */
export const responsivePair = (desktop: string, mobile: string): string =>
  `<div class="hidden-xs">${desktop}</div>\n<div class="visible-xs">${mobile}</div>`;

/**
 * [VERIFIED] CTA button, from the production export
 * (docs/TEMPLATES-PENDING-VERIFICATION.md): 50px radius, nested table so
 * Outlook paints the background. Red is the export's colour and the default;
 * the team's rules make transactional emails blue (Admin → Rules).
 */
export const BUTTON_RED = "#E02F1F";
export const button = (label: string, href: string, colour: string = BUTTON_RED): string =>
  [
    `<table class="button radius" style="margin: 0 0 16px 0; border-collapse: collapse; border-spacing: 0; margin-bottom: 0!important; padding: 0; text-align: left; vertical-align: top; width: auto;">`,
    `<tbody>`,
    `<tr style="padding: 0; text-align: left; vertical-align: top;">`,
    `<td style="-moz-hyphens: none; -webkit-hyphens: none; margin: 0; border-collapse: collapse!important; color: #0a0a0a; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 400; hyphens: none; line-height: 1.3; padding: 0; text-align: left; vertical-align: top; word-wrap: break-word;">`,
    `<table style="border-collapse: collapse; border-spacing: 0; padding: 0; text-align: left; vertical-align: top; width: 100%;">`,
    `<tbody>`,
    `<tr style="padding: 0; text-align: left; vertical-align: top;">`,
    `<td style="-moz-hyphens: none; -webkit-hyphens: none; margin: 0; background: ${colour}; border: none; border-collapse: collapse!important; border-radius: 50px; color: #fefefe; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: 400; hyphens: none; line-height: 1.3; padding: 0; text-align: left; vertical-align: top; word-wrap: break-word;"><a href="${esc(href)}" rel="noopener" style="margin: 0; border: 0 solid ${colour}; border-radius: 50px; color: #fefefe; display: inline-block; font-family: Inter,Roboto,Helvetica,sans-serif; font-size: 16px; font-weight: bold; line-height: 1.3; padding: 17px 30px; text-align: left; text-decoration: none;" target="_blank">${esc(label)}</a></td>`,
    `</tr>`,
    `</tbody>`,
    `</table>`,
    `</td>`,
    `</tr>`,
    `</tbody>`,
    `</table>`,
  ].join("\n");

/**
 * [VERIFIED] The whole email around the content: the real production shell
 * (shell.ts, extracted from the Braze export by scripts/extract-shell.ts).
 *
 * The export has no preheader, so the standard hidden preheader div is added at
 * the top of the body. The footer is a value so Braze Liquid reaches the export
 * verbatim.
 */
/** The logo's title in the production shell, the one image text the shell carries. */
const LOGO_TITLE = "NordVPN logo";

const SHELL_BLOCK_LINE = /^[ \t]*\{\{content_blocks\.\$\{([^}]+)\}\}\}\r?\n/gm;

/** The content blocks the production shell includes on lines of their own, such as the font pack. */
export const SHELL_BLOCKS: string[] = [...SHELL.matchAll(SHELL_BLOCK_LINE)].map((m) => m[1]);

export const renderShell = (opts: ShellOptions): string => {
  const fill: Record<string, string> = {
    [SHELL_MARKERS.title]: esc(opts.title),
    [SHELL_MARKERS.preheader]: `${opts.bodyTop ?? ""}<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${esc(opts.preheader)}</div>`,
    [SHELL_MARKERS.content]: opts.content,
    [SHELL_MARKERS.footer]: opts.footerSnippet,
    [SHELL_MARKERS.badge]: opts.badge ?? "",
  };
  const omit = new Set(opts.omitBlocks ?? []);
  const shell = omit.size ? SHELL.replace(SHELL_BLOCK_LINE, (line, name: string) => (omit.has(name) ? "" : line)) : SHELL;
  const filled = shell.replace(
    new RegExp(Object.keys(fill).join("|"), "g"),
    (marker) => fill[marker],
  );
  return opts.translateAs
    ? filled.replace(
        `title="${LOGO_TITLE}"`,
        `title="{% translation ${opts.translateAs}_img_title_logo %}${LOGO_TITLE}{% endtranslation %}"`,
      )
    : filled;
};

export { esc, escMultiline, BODY_STYLE, HEADER_STYLE, SMALL_STYLE };
