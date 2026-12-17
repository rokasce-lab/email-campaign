import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";

/**
 * The headings of a page as Confluence stores it, with how much each has
 * under it. The team marks headings in three ways: a real heading, a line all
 * in bold, and a line in capitals, so all three count.
 */
export type PageSection = { heading: string; level: number; text: number; linked: number; images: number; value: boolean };

export type PageGap = { heading: string; kind: "empty" | "link" | "picture" };

type Line = { text: string; bold: number; linked: number; images: number; level: number | null; inItem: boolean };

const BLOCKS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "tr", "table", "ul", "ol", "ac:structured-macro", "ac:rich-text-body", "ac:plain-text-body", "br", "hr", "div"]);
/** A colour code or a content block name: a rule's value, however short the line. */
const VALUE = /#[0-9a-f]{6}\b|content_blocks|\b[A-Z]+-[\w-]+_LOC\b/i;

function linesOf(html: string): Line[] {
  const $ = cheerio.load(html, { xml: { decodeEntities: true, recognizeCDATA: true } });
  const lines: Line[] = [];
  const blank = (level: number | null, inItem: boolean): Line => ({ text: "", bold: 0, linked: 0, images: 0, level, inItem });
  let line = blank(null, false);
  const flush = (level: number | null, inItem: boolean) => {
    if (line.text.trim() || line.images) lines.push({ ...line, text: line.text.replace(/\s+/g, " ").trim() });
    line = blank(level, inItem);
  };
  const walk = (node: AnyNode, at: { bold: boolean; link: boolean; level: number | null; inItem: boolean }) => {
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
    const inner = {
      bold: at.bold || name === "strong" || name === "b",
      link: at.link || name === "a" || name === "ac:link",
      level: heading ? Number(heading[1]) : at.level,
      inItem: at.inItem || name === "table" || name === "li",
    };
    const block = BLOCKS.has(name);
    if (block) flush(inner.level, inner.inItem);
    for (const child of el.children) walk(child, inner);
    if (block) flush(at.level, at.inItem);
  };
  for (const node of $.root().contents().toArray()) walk(node, { bold: false, link: false, level: null, inItem: false });
  flush(null, false);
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

export function pageSections(html: string): PageSection[] {
  const sections: PageSection[] = [{ heading: "", level: 0, text: 0, linked: 0, images: 0, value: false }];
  let boldCapitals: number | null = null;
  for (const line of linesOf(html)) {
    let level = headingLevel(line);
    if (level !== null) {
      // A page that opens with bold capitals uses them for its parts, above the real headings inside each part.
      boldCapitals ??= level === BOLD_CAPITALS ? 0 : BOLD_CAPITALS;
      if (level === BOLD_CAPITALS) level = boldCapitals;
      sections.push({ heading: line.text.replace(/\s*:\s*$/, ""), level, text: 0, linked: 0, images: 0, value: false });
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
