import type { CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
import { HERO_DISPLAY_WIDTH } from "@/lib/schemas/asset-specs";
import { KIT_INFO } from "@/lib/template-kits";
import * as blocks from "../blocks";
import type { ContentRegion, Finding, TemplateKit } from "./types";

/**
 * The content region is the shell's content cell minus its own leading
 * responsive spacers, so it is the same selection in an assembled email and in
 * the raw export.
 */
function contentRegion($: CheerioAPI): ContentRegion {
  const cell = $("th.content").first().children("table").children("tbody").children("tr").children("th").first();
  const children = cell.children().toArray();
  const first = children.findIndex((el) => !$(el).is("table.spacer.visible-xs, table.spacer.hidden-xs"));
  const region = $(first === -1 ? [] : children.slice(first));
  return {
    present: cell.length > 0,
    find: (selector: string) => region.filter(selector).add(region.find(selector)),
  };
}

// The icon row's own text styles and 4px gap are allowed only inside its
// column; anywhere else they are as wrong as any other off-system style.
const isIconColumn = (node: ReturnType<CheerioAPI>) =>
  node.is("div") && (node.attr("style") ?? "").trim() === blocks.ICON_ROW.columnStyle;

function design($: CheerioAPI, content: ContentRegion): Finding[] {
  const findings: Finding[] = [];
  const allowedStyles = new Set([blocks.HEADER_STYLE, blocks.BODY_STYLE, blocks.SMALL_STYLE]);
  const iconRowStyles = new Set<string>([blocks.ICON_ROW.leadStyle, blocks.ICON_ROW.textStyle]);
  content.find("p").each((_, el) => {
    const style = ($(el).attr("style") ?? "").trim();
    const allowed = isIconColumn($(el).parent()) ? iconRowStyles : allowedStyles;
    if (!allowed.has(style))
      findings.push({
        rule: "design_system_text_style",
        detail: `A <p> carries a style signature that is not one of the three approved text classes (header 30px / body 16px / small 14px).`,
        span: $(el).text().slice(0, 60),
      });
  });

  content.find("table.spacer td").each((_, el) => {
    const attr = ($(el).attr("height") ?? "").trim();
    const h = parseInt(attr, 10);
    const iconGap = attr === `${blocks.ICON_ROW.gap}px` && isIconColumn($(el).closest("table.spacer").parent());
    if (!iconGap && !blocks.SPACER_HEIGHTS.includes(h as blocks.SpacerHeight))
      findings.push({
        rule: "design_system_spacing",
        detail: `Spacer height ${h}px is not in the approved set (${blocks.SPACER_HEIGHTS.join("/")}px).`,
      });
  });

  const containers = $("table.container");
  if (!$("table.body").length || !content.present || containers.length === 0)
    findings.push({
      rule: "design_system_wrapper",
      detail: "The production shell structure is missing (table.body, table.container, th.content).",
    });
  containers.each((_, el) => {
    if (!/width:\s*600px/.test($(el).attr("style") ?? ""))
      findings.push({ rule: "design_system_wrapper", detail: "A table.container is not 600px wide." });
  });

  // A spacer may stand alone: a stacked spot row's phone-only gap has nothing to replace on desktop.
  const desktopOnly = $(".hidden-xs").not("table.spacer").length;
  const mobileOnly = $(".visible-xs").not("table.spacer").length;
  if (desktopOnly !== mobileOnly)
    findings.push({
      rule: "responsive_pair",
      detail: `hidden-xs (${desktopOnly}) and visible-xs (${mobileOnly}) blocks must come in pairs.`,
    });
  return findings;
}

export const nordvpn: TemplateKit = {
  id: "nordvpn",
  shellBlocks: blocks.SHELL_BLOCKS,
  buttonColour: blocks.BUTTON_RED,
  heroWidth: HERO_DISPLAY_WIDTH,
  slots: KIT_INFO.nordvpn.slots,
  renderShell: blocks.renderShell,
  header: blocks.header,
  body: blocks.body,
  small: blocks.small,
  spacer: blocks.spacer,
  bullets: blocks.bullets,
  image: blocks.image,
  button: blocks.button,
  iconRow: blocks.iconRow,
  spotRow: blocks.spotRow,
  badgeStrip: blocks.badgeStrip,
  check: {
    contentRegion,
    design,
    buttons: ($) => $("table.button").length,
    disclaimer: ($) => $("p.small").first().text(),
    images($, content) {
      const images = content.find("img").toArray() as Element[];
      const spots = content.find("table.row img").toArray();
      const isIcon = (el: Element) => ($(el).attr("style") ?? "") === blocks.ICON_ROW.imgStyle;
      return {
        heroes: images.filter((el) => !isIcon(el) && !spots.includes(el)),
        spots: spots.length,
        icons: images.filter(isIcon).length,
        iconRows: content.find("div").filter((_, el) => ($(el).attr("style") ?? "").trim() === blocks.ICON_ROW.columnStyle).length,
      };
    },
  },
};
