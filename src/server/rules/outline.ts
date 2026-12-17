import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";

/**
 * The headings of a page as Confluence stores it, with how much each has
 * under it. The team marks headings in three ways: a real heading, a line all
 * in bold, and a line in capitals, so all three count.
 */
export type PageSection = { heading: string; level: number; text: number; linked: number; images: number; value: boolean };

export type PageGap = { heading: string; kind: "empty" | "link" | "picture" };

/** One line of the page. `item` is a list item; `table` is which table, in page order, a cell belongs to. */
export type Line = { text: string; bold: number; linked: number; images: number; level: number | null; inItem: boolean; item: boolean; table: number | null };
type At = { bold: boolean; link: boolean; level: number | null; inItem: boolean; item: boolean; table: number | null };

const BLOCKS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "tr", "table", "ul", "ol", "ac:structured-macro", "ac:rich-text-body", "ac:plain-text-body", "br", "hr", "div"]);
/** A colour code or a content block name: a rule's value, however short the line. */
const VALUE = /#[0-9a-f]{6}\b|content_blocks|\b[A-Z]+-[\w-]+_LOC\b/i;

const TOP: At = { bold: false, link: false, level: null, inItem: false, item: false, table: null };

function linesOf(html: string): Line[] {
  const $ = cheerio.load(html, { xml: { decodeEntities: true, recognizeCDATA: true } });
  const lines: Line[] = [];
  const blank = (at: At): Line => ({ text: "", bold: 0, linked: 0, images: 0, level: at.level, inItem: at.inItem, item: at.item, table: at.table });
  let line = blank(TOP);
  let tables = 0;
  const flush = (at: At) => {
    if (line.text.trim() || line.images) lines.push({ ...line, text: line.text.replace(/\s+/g, " ").trim() });
    line = blank(at);
  };
  const walk = (node: AnyNode, at: At) => {
    if (node.type === "text") {
      const text = (node as unknown as { data: string }).data;
      const length = text.replace(/\s+/g, "").length;
      line.text += text;
      if (at.bold) line.bold += length;
      if (at.link || /^\s*https?:\/\/\S+\s*$/.test(text)) line.linked += length;
      return;
    }
    if (!("children" in node)) return;
    const el = node as Element;
    const name = el.name ?? "";
    if (name === "ac:parameter" || (name === "ac:structured-macro" && el.attribs["ac:name"] === "toc")) return;
    if (name === "ac:image" || name === "img") {
      line.images += 1;
      return;
    }
    const heading = name.match(/^h([1-6])$/);
    const inner: At = {
      bold: at.bold || name === "strong" || name === "b",
      link: at.link || name === "a" || name === "ac:link",
      level: heading ? Number(heading[1]) : at.level,
      inItem: at.inItem || name === "table" || name === "li",
      item: at.item || name === "li",
      table: name === "table" ? tables++ : at.table,
    };
    const block = BLOCKS.has(name);
    if (block) flush(inner);
    for (const child of el.children) walk(child, inner);
    if (block) flush(at);
  };
  for (const node of $.root().contents().toArray()) walk(node, TOP);
  flush(TOP);
  return lines;
}

const solid = (s: string) => s.replace(/\s+/g, "").length;

const BOLD_CAPITALS = 7;

/** 1 to 6 for a real heading, then bold capitals, capitals, and bold; null for a line of content. */
function headingLevel(line: Line): number | null {
  if (line.level !== null) return line.level;
  if (line.images || line.inItem || line.linked || VALUE.test(line.text) || line.text.length > 80) return null;
  const letters = line.text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 4) return null;
  const capitals = line.text === line.text.toUpperCase() && !/[{}<>_]/.test(line.text);
  const bold = line.bold >= solid(line.text) - 1;
  if (capitals) return bold ? BOLD_CAPITALS : 8;
  return bold ? 9 : null;
}

/** Each line of the page with its heading level, null for a line of content. */
export function pageLines(html: string): (Line & { heading: number | null })[] {
  let boldCapitals: number | null = null;
  return linesOf(html).map((line) => {
    let level = headingLevel(line);
    if (level !== null) {
      // A page that opens with bold capitals uses them for its parts, above the real headings inside each part.
      boldCapitals ??= level === BOLD_CAPITALS ? 0 : BOLD_CAPITALS;
      if (level === BOLD_CAPITALS) level = boldCapitals;
    }
    return { ...line, heading: level };
  });
}

/** A heading as the page writes it, without the colon some headings end with. */
export const headingText = (line: { text: string }) => line.text.replace(/\s*:\s*$/, "");

export function pageSections(html: string): PageSection[] {
  const sections: PageSection[] = [{ heading: "", level: 0, text: 0, linked: 0, images: 0, value: false }];
  for (const line of pageLines(html)) {
    if (line.heading !== null) {
      sections.push({ heading: headingText(line), level: line.heading, text: 0, linked: 0, images: 0, value: false });
      continue;
    }
    const at = sections[sections.length - 1];
    at.text += solid(line.text);
    at.linked += line.linked;
    at.images += line.images;
    at.value ||= VALUE.test(line.text);
  }
  return sections;
}

/** Words beside links before a section counts as more than its links: a label such as "Copy rules - ". */
const LABEL = 60;
/** Characters of text per picture below which the pictures carry the content. */
const CAPTION = 60;

/** Sections with nothing in them the app, or anyone reading the text, could use. */
export function pageGaps(sections: PageSection[]): PageGap[] {
  return sections.flatMap((s, i): PageGap[] => {
    if (!s.heading || s.value) return [];
    const next = sections[i + 1];
    if (!s.text && !s.images) return next && next.level > s.level ? [] : [{ heading: s.heading, kind: "empty" }];
    if (s.images && s.text < CAPTION * s.images) return [{ heading: s.heading, kind: "picture" }];
    if (s.linked && s.text - s.linked < LABEL) return [{ heading: s.heading, kind: "link" }];
    return [];
  });
}
