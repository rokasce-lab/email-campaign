import type { CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
import { parseCopyLinks } from "@/lib/copy-links";
import { KIT_INFO } from "@/lib/template-kits";
import { esc, type IconSlot, type ImageSlot, type LinkHrefs, type SpacerHeight } from "../blocks";
import { NORDPASS_MARKERS, NORDPASS_SHELL } from "./nordpass-shell";
import type { ContentRegion, Finding, ShellOptions, TemplateKit } from "./types";

/**
 * NordPass's email, from its drag-and-drop Braze exports in
 * source/nordpass/: a 625px Arial email, a dark band with the logo content
 * block, and a light body. Every style string is copied from those exports;
 * nordpass-with-image-and-cta.html is the shell (kits/nordpass-shell.ts).
 *
 * The editor numbers each block for its phone rules (`block-13`); the kit's
 * blocks carry classes instead (np-body, list_block, button_block, icon_row),
 * which the shell's phone rules name.
 */

const TABLE = 'width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"';
const PRESENTATION = "mso-table-lspace:0;mso-table-rspace:0";
const PAD = "padding-left:10px;padding-right:10px";

export const NP_HEADER_STYLE =
  "margin:0;color:#191a1c;direction:ltr;font-family:Arial,Sans-serif;font-size:32px;font-weight:700;letter-spacing:normal;line-height:1.2;text-align:left;margin-top:0;margin-bottom:0;mso-line-height-alt:38px";
export const NP_BODY_STYLE =
  "color:#191a1c;direction:ltr;font-family:Arial,Sans-serif;font-size:16px;font-weight:400;letter-spacing:0;line-height:1.5;text-align:left;mso-line-height-alt:24px";
export const NP_SMALL_STYLE =
  "color:#191a1c;direction:ltr;font-family:Arial,Sans-serif;font-size:14px;font-weight:400;letter-spacing:0;line-height:1.5;text-align:left;mso-line-height-alt:21px";
export const NP_LIST_STYLE = `${PRESENTATION};word-break:break-word;color:#101b24;direction:ltr;font-family:Arial,Sans-serif;font-size:16px;font-weight:400;letter-spacing:0;line-height:1.2;text-align:left;mso-line-height-alt:19px`;
/** [VERIFIED] The inline link of nordpass-with-feature-images.html. */
const LINK_STYLE = "text-decoration: underline; color: #191a1c;";

/** The button's own green, with dark bold text: the team's colour for an email kind replaces the green only. */
export const NP_BUTTON_GREEN = "#00CFB6";

/** The spacer heights the exports use. The layout's 10px gap after a list is 24px here: NordPass spaces by 24 and 32. */
export const NP_SPACER_HEIGHTS = [24, 32] as const;

const escLinked = (s: string, links: LinkHrefs): string =>
  parseCopyLinks(s)
    .map((seg) => {
      if (seg.kind === "text") return esc(seg.text);
      const href = links.get(seg.key);
      return href ? `<a href="${esc(href)}" target="_blank" style="${LINK_STYLE}">${esc(seg.label)}</a>` : esc(seg.label);
    })
    .join("")
    .replace(/\r?\n/g, "<br />");

const NO_LINKS: LinkHrefs = new Map();

/** One `<p>` per line of copy, as the exports write a signature: all but the last keep `margin-bottom:0`. */
const lines = (html: string): string => {
  const each = html.split("<br />");
  return each.map((line, i) => `<p style="${i < each.length - 1 ? "margin:0;margin-bottom:0" : "margin:0"}">${line}</p>`).join("");
};

const paragraph = (classes: string, style: string, inner: string, padding = PAD) =>
  `<table class="${classes}" ${TABLE} style="${PRESENTATION};word-break:break-word"><tr><td class="pad" style="${padding}"><div style="${style}">${lines(inner)}</div></td></tr></table>`;

const header = (text: string): string =>
  `<table class="heading_block" ${TABLE} style="${PRESENTATION}"><tr><td class="pad" style="width:100%;padding-top:40px;${PAD}" align="center"><h1 style="${NP_HEADER_STYLE}"><span class="tinyMce-placeholder" style="word-break: break-word;">${escLinked(text, NO_LINKS)}</span></h1></td></tr></table>`;

const body = (text: string, links: LinkHrefs = NO_LINKS): string => paragraph("paragraph_block np-body", NP_BODY_STYLE, escLinked(text, links));

const small = (text: string): string => paragraph("paragraph_block np-small", NP_SMALL_STYLE, escLinked(text, NO_LINKS));

const spacer = (h: SpacerHeight): string => {
  const px = h === 10 ? 24 : h;
  return `<div class="spacer_block" style="height:${px}px;line-height:${px}px;font-size:1px">&#8202;</div>`;
};

const bullets = (items: Array<{ lead: string; text: string }>, links: LinkHrefs = NO_LINKS): string => {
  if (items.length === 0) return "";
  const lis = items
    .map((item) => `<li style="Margin:0">${item.lead.trim() ? `<strong>${esc(item.lead)}</strong> ` : ""}${escLinked(item.text, links)}</li>`)
    .join("");
  return `<table class="list_block" ${TABLE} style="${NP_LIST_STYLE}"><tr><td class="pad" style="${PAD}"><div style="margin-left:-20px"><ul start="1" style="margin-top:0;margin-bottom:0;list-style-type:revert">${lis}</ul></div></td></tr></table>`;
};

/** The standard image, full width: 586px, as nordpass-with-image-and-cta.html shows it. */
export const NP_HERO_WIDTH = 586;

const image = (img: ImageSlot): string => {
  const tag = `<img src="${esc(img.src)}" style="display:block;height:auto;border:0;width:100%" width="${img.width}" alt="${esc(img.alt)}" title="${esc(img.alt)}" height="${img.height}">`;
  const inner = img.href ? `<a href="${esc(img.href)}" target="_blank">${tag}</a>` : tag;
  return `<table class="image_block" ${TABLE} style="${PRESENTATION}"><tr><td class="pad" style="width:100%;padding-left:5px;padding-right:10px" align="center"><div style="max-width:${img.width}px">${inner}</div></td></tr></table>`;
};

/** How wide the icons show: the exports show their 160px files at about 60px. */
export const NP_ICON_SIZE = 60;
const COLUMN = `${PRESENTATION};font-weight:400;text-align:left;vertical-align:top`;

/**
 * One point of the Icons layout: the icon beside the text, as
 * nordpass-with-feature-images.html has them. The export gives each point a
 * row of the email, its icon column 104px with 12px of padding; here each is
 * a stacking table inside the content cell, which already has that padding,
 * so the icon column is 92px and the icon and text land where the export's do.
 */
const iconRow = (row: { icon: IconSlot | null; lead: string; text: string }, links: LinkHrefs = NO_LINKS): string => {
  const icon = row.icon
    ? `<table class="image_block" ${TABLE} style="${PRESENTATION}"><tr><td class="pad" style="width:100%;padding:10px 10px 0 10px" align="left"><div style="max-width:${NP_ICON_SIZE}px"><img src="${esc(row.icon.src)}" style="display:block;height:auto;border:0;width:100%" width="${NP_ICON_SIZE}" alt="${esc(row.icon.alt)}" title="${esc(row.icon.title)}" height="${NP_ICON_SIZE}"></div></td></tr></table>`
    : "";
  const lead = row.lead.trim() ? `<strong>${esc(row.lead)}</strong> ` : "";
  return [
    `<table class="row-content stack icon_row" ${TABLE} style="${PRESENTATION}"><tbody><tr>`,
    `<td class="column column-1" width="92" style="${COLUMN};width:92px">${icon}</td>`,
    `<td class="column column-2" width="509" style="${COLUMN};width:509px;padding-bottom:5px;padding-top:5px">`,
    paragraph("paragraph_block np-body", NP_BODY_STYLE, `${lead}${escLinked(row.text, links)}`, "padding-right:10px"),
    `</td>`,
    `</tr></tbody></table>`,
  ].join("\n");
};

/** The label as a reader sees it, for Outlook's button width: Liquid out, the longer of two DP versions. */
const shownLabel = (label: string): string =>
  label
    .replace(/\{% (?:end)?translation[^%]*%\}/g, "")
    .split(/\{%[^%]*%\}/)
    .map((s) => s.replace(/\{\{[^}]*\}\}/g, "0000"))
    .reduce((a, b) => (b.length > a.length ? b : a), "");

/**
 * [VERIFIED] The button of the exports: a rounded span, with Outlook's own
 * rounded rectangle, whose width the editor sets from the label; it is
 * estimated here from the label's length.
 */
const button = (label: string, href: string, colour: string = NP_BUTTON_GREEN): string => {
  const fill = colour.toLowerCase();
  const width = Math.round(shownLabel(label).length * 9.5 + 60);
  return [
    `<table class="button_block" ${TABLE} style="${PRESENTATION}"><tr><td class="pad" style="${PAD}" align="left"><a href="${esc(href)}" target="_blank" style="color:#191a1c;text-decoration:none;"><!--[if mso]>`,
    `<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word"  href="${esc(href)}"  style="height:48px;width:${width}px;v-text-anchor:middle;" arcsize="17%" fillcolor="${fill}">`,
    `<v:stroke dashstyle="Solid" weight="0px" color="${fill}"/>`,
    `<w:anchorlock/>`,
    `<v:textbox inset="0px,0px,0px,0px">`,
    `<center dir="false" style="color:#191a1c;font-family:sans-serif;font-size:16px">`,
    `<![endif]-->`,
    `<span class="button" style="background-color: ${fill}; border-bottom: 0px solid transparent; border-left: 0px solid transparent; border-radius: 8px; border-right: 0px solid transparent; border-top: 0px solid transparent; color: #191a1c; display: inline-block; font-family: 'Arial', Sans-serif; font-size: 16px; font-weight: 700; mso-border-alt: none; text-align: center; width: auto; word-break: keep-all; letter-spacing: normal;"><span class="btn-pad" style="word-break: break-word; padding-left: 30px; padding-right: 30px; padding-top: 12px; padding-bottom: 12px; display: block;"><span style="word-break: break-word; line-height: 24px;">${esc(label)}</span></span></span>`,
    `<!--[if mso]></center></v:textbox></v:roundrect><![endif]--></a></td></tr></table>`,
  ].join("\n");
};

const renderShell = (opts: ShellOptions): string => {
  const fill: Record<string, string> = {
    [NORDPASS_MARKERS.title]: esc(opts.title),
    [NORDPASS_MARKERS.preheader]: `${opts.bodyTop ?? ""}<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${esc(opts.preheader)}</div>`,
    [NORDPASS_MARKERS.content]: opts.content,
    [NORDPASS_MARKERS.footer]: opts.footerSnippet,
  };
  return NORDPASS_SHELL.replace(new RegExp(Object.keys(fill).join("|"), "g"), (marker) => fill[marker]);
};

/** The light row's padded cell, less the spacer and footer paragraph the shell keeps at its end. */
function contentRegion($: CheerioAPI): ContentRegion {
  const cell = $("table.row-2 td.col-pad").first();
  const region = $(cell.children().toArray().slice(0, -2));
  return { present: cell.length > 0, find: (selector: string) => region.filter(selector).add(region.find(selector)) };
}

function design($: CheerioAPI, content: ContentRegion): Finding[] {
  const findings: Finding[] = [];
  const offStyle = (what: string, span: string) =>
    findings.push({
      rule: "design_system_text_style",
      detail: `${what} carries a style that is not one of NordPass's text styles (header 32px / body 16px / small 14px).`,
      span: span.slice(0, 60),
    });
  content.find("h1").each((_, el) => {
    if (($(el).attr("style") ?? "") !== NP_HEADER_STYLE) offStyle("A header", $(el).text());
  });
  content.find("table.paragraph_block td.pad > div").each((_, el) => {
    if (![NP_BODY_STYLE, NP_SMALL_STYLE].includes($(el).attr("style") ?? "")) offStyle("A paragraph", $(el).text());
  });
  content.find("p").each((_, el) => {
    if (!["margin:0", "margin:0;margin-bottom:0"].includes($(el).attr("style") ?? "")) offStyle("A paragraph", $(el).text());
  });
  content.find("table.list_block").each((_, el) => {
    if (($(el).attr("style") ?? "") !== NP_LIST_STYLE) offStyle("A list", $(el).text());
  });
  content.find("div.spacer_block").each((_, el) => {
    const h = /height:(\d+)px/.exec($(el).attr("style") ?? "")?.[1];
    if (!NP_SPACER_HEIGHTS.includes(Number(h) as never))
      findings.push({ rule: "design_system_spacing", detail: `Spacer height ${h}px is not in the approved set (${NP_SPACER_HEIGHTS.join("/")}px).` });
  });

  const rows = $("table.nl-container > tbody > tr > td > table.row > tbody > tr > td > table.row-content");
  if (!$("table.nl-container").length || !content.present || rows.length === 0)
    findings.push({ rule: "design_system_wrapper", detail: "NordPass's email structure is missing (table.nl-container, its rows, the content cell)." });
  rows.each((_, el) => {
    if (!/width:625px/.test($(el).attr("style") ?? "")) findings.push({ rule: "design_system_wrapper", detail: "A row of the email is not 625px wide." });
  });
  return findings;
}

export const nordpass: TemplateKit = {
  id: "nordpass",
  shellBlocks: [],
  buttonColour: NP_BUTTON_GREEN,
  heroWidth: NP_HERO_WIDTH,
  slots: KIT_INFO.nordpass.slots,
  renderShell,
  header,
  body,
  small,
  spacer,
  bullets,
  image,
  button,
  iconRow,
  check: {
    contentRegion,
    design,
    buttons: ($) => $("table.button_block").length,
    disclaimer: ($) => contentRegion($).find("table.np-small td.pad > div").last().text(),
    images($, content) {
      const images = content.find("img").toArray() as Element[];
      const inRow = (el: Element) => $(el).closest("table.icon_row").length > 0;
      return {
        heroes: images.filter((el) => !inRow(el)),
        spots: 0,
        icons: images.filter(inRow).length,
        iconRows: content.find("table.icon_row").length,
      };
    },
  },
};
