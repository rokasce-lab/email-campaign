import * as cheerio from "cheerio";
import { GUIDANCE_HEADINGS, VISUAL_EXAMPLES } from "@/lib/rules/page-guide";
import { EXAMPLE_TEXT_MAX, EXAMPLES_MAX, GUIDANCE_MAX, type RuleExample, type RulesProposal } from "@/lib/rules/team-rules";
import { isCheckTable } from "./check-tables";
import { headingText, pageLines, type Line } from "./outline";

/**
 * The voice, the visual guidance and the examples, read from a page as
 * Confluence stores it, without the AI. They are the team's own words and go
 * to the copy and image AI as written, so nothing may reword them on the way;
 * reading the page's headings and tables gives the same result every time.
 * Anything the page gets wrong is a problem that quotes the page's own words,
 * so whoever edits the page can fix it there.
 */
type GuidanceSection = "voice" | "visualGuidance" | "examples";
export type GuidanceReading = { found: Pick<RulesProposal, GuidanceSection>; problems: { section: GuidanceSection; text: string }[] };

/** A PDF gives none of these: its headings and tables are not kept. */
export const NO_GUIDANCE: GuidanceReading = { found: { voice: null, visualGuidance: null, examples: null }, problems: [] };

type Levelled = Line & { heading: number | null };

const solid = (s: string) => s.replace(/\s+/g, "").length;

/** The app never opens links, so a line that is mostly a link tells the AI nothing. */
const mostlyLink = (line: Line) => line.linked * 2 > solid(line.text);

/** Everything under each heading that matches, down to the next heading as large, without tables or links. */
function textUnder(lines: Levelled[], heading: RegExp): { heading: string; text: string }[] {
  const out: { heading: string; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const level = lines[i].heading;
    if (level === null || !heading.test(headingText(lines[i]))) continue;
    const kept: { text: string; heading: number | null }[] = [];
    let j = i + 1;
    for (; j < lines.length && (lines[j].heading === null || lines[j].heading! > level); j++) {
      const line = lines[j];
      if (line.table !== null || !line.text || mostlyLink(line)) continue;
      kept.push({ text: line.heading === null && line.item ? `- ${line.text}` : line.text, heading: line.heading });
    }
    // A subheading stays only with words under it: one over just a table or a link would dangle.
    const words = kept.filter((k, n) => {
      if (k.heading === null) return true;
      const next = kept.slice(n + 1).find((x) => x.heading === null || x.heading <= k.heading!);
      return next !== undefined && next.heading === null;
    });
    out.push({ heading: headingText(lines[i]), text: words.map((k) => k.text).join("\n").trim() });
    i = j - 1;
  }
  return out;
}

function guidance(lines: Levelled[], heading: RegExp, problems: string[]): string | null {
  const sections = textUnder(lines, heading).filter((s) => s.text);
  if (sections.length === 0) return null;
  const text = sections.map((s) => s.text).join("\n\n");
  if (text.length > GUIDANCE_MAX)
    problems.push(
      `The "${sections[0].heading}" section is ${text.length.toLocaleString("en")} characters long; the app reads up to ${GUIDANCE_MAX.toLocaleString("en")}. Shorten it on the page.`,
    );
  return text;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const COLUMNS = {
  topic: ["topic", "rule", "ruletopic", "ruleortopic", "topicorrule", "topicrule"],
  good: ["good", "goodexample"],
  notThis: ["notthis", "notthisexample", "bad", "badexample"],
  why: ["why", "reason"],
} as const;

/** The headings above each table, outermost first, by the table's place on the page. */
export function headingsAbove(lines: Levelled[]): Map<number, string[]> {
  const above = new Map<number, string[]>();
  const stack: { text: string; level: number }[] = [];
  for (const line of lines) {
    if (line.heading !== null) {
      while (stack.length && stack[stack.length - 1].level >= line.heading) stack.pop();
      stack.push({ text: headingText(line), level: line.heading });
    } else if (line.table !== null && !above.has(line.table)) above.set(line.table, stack.map((h) => h.text));
  }
  return above;
}

/**
 * Every table whose first row has a Good column is a table of examples, but
 * for a table of checks (./check-tables.ts), whose rows carry their own. One
 * under a heading about visuals holds visual examples; any other, copy.
 */
function examples(html: string, lines: Levelled[], problems: string[]): RuleExample[] | null {
  const $ = cheerio.load(html, { xml: { decodeEntities: true, recognizeCDATA: true } });
  const above = headingsAbove(lines);
  const out: RuleExample[] = [];
  $("table").each((index, table) => {
    const rows = $(table)
      .find("tr")
      .toArray()
      .map((tr) =>
        $(tr)
          .children("th,td")
          .toArray()
          .map((cell) => $(cell).text().replace(/\s+/g, " ").trim()),
      );
    const [head, ...body] = rows;
    const column = (names: readonly string[]) => (head ?? []).findIndex((h) => names.includes(key(h) as never));
    const at = { topic: column(COLUMNS.topic), good: column(COLUMNS.good), notThis: column(COLUMNS.notThis), why: column(COLUMNS.why) };
    if (at.good < 0 || isCheckTable(head ?? [])) return;
    const headings = above.get(index) ?? [];
    const where = headings.length ? `the examples table under "${headings[headings.length - 1]}"` : "the examples table at the top of the page";
    if (at.topic < 0) {
      problems.push(`${where[0].toUpperCase()}${where.slice(1)} has no Topic column. Name its columns Topic, Good, Not this and Why.`);
      return;
    }
    const kind: RuleExample["kind"] = headings.some((h) => VISUAL_EXAMPLES.test(h)) ? "visual" : "copy";
    const cell = (row: string[], i: number) => (i < 0 ? "" : (row[i] ?? ""));
    for (const row of body) {
      const example = { kind, topic: cell(row, at.topic), good: cell(row, at.good), notThis: cell(row, at.notThis), why: cell(row, at.why) };
      if (!example.topic && !example.good && !example.notThis && !example.why) continue;
      if (!example.topic) {
        problems.push(`In ${where}, a row has no topic: "${example.good || example.notThis}".`);
        continue;
      }
      if (!example.good) {
        problems.push(`In ${where}, "${example.topic}" has no good example.`);
        continue;
      }
      const long = [example.topic, example.good, example.notThis, example.why].find((t) => t.length > EXAMPLE_TEXT_MAX);
      if (long) {
        problems.push(`In ${where}, "${example.topic}" has a cell of ${long.length} characters; keep each under ${EXAMPLE_TEXT_MAX}.`);
        continue;
      }
      out.push(example);
    }
  });
  if (out.length > EXAMPLES_MAX) problems.push(`The page has ${out.length} examples; the app reads up to ${EXAMPLES_MAX}. Keep the ones that teach the most.`);
  return out.length ? out : null;
}

export function readGuidance(html: string): GuidanceReading {
  const lines = pageLines(html);
  const problems: Record<GuidanceSection, string[]> = { voice: [], visualGuidance: [], examples: [] };
  const found = {
    voice: guidance(lines, GUIDANCE_HEADINGS.voice, problems.voice),
    visualGuidance: guidance(lines, GUIDANCE_HEADINGS.visualGuidance, problems.visualGuidance),
    examples: examples(html, lines, problems.examples),
  };
  return { found, problems: (Object.keys(problems) as GuidanceSection[]).flatMap((section) => problems[section].map((text) => ({ section, text }))) };
}
