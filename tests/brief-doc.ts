/**
 * A parser and renderer for the Google-Docs-exported copy briefs in
 * `docs/source-extracts/brief-examples/`.
 *
 * This is a **test asset, not a shipped export.** The deliverable is the in-app
 * workspace; this exists so the claim "the platform holds the same format" can
 * be checked against the documents themselves rather than against shapes typed
 * in by hand. Hand-transcribed fixtures prove the model *can* hold a shape;
 * only parsing the real files proves it holds what they actually say.
 *
 * The grammar is small because the export is regular: prose lines, `# heading`
 * lines, and pipe tables whose every row is `| label | value |`. A table row
 * whose value is empty and whose label names a channel block (`EMAIL`, `PUSH`,
 * `**MODAL**`, `CONTENT CARD for the whole period`, `IN-APP (MODAL)`) opens a
 * block; every other row belongs to the block above it. One markdown table can
 * therefore carry several logical blocks — which is why Early Renewal has ten
 * headings but only eight separator rows.
 */
import { BLOCK_KINDS, type BlockKind } from "@/lib/schemas/blocks";

export type DocRow = { label: string; value: string };
export type DocBlock = { name: string | null; kind: BlockKind | null; rows: DocRow[] };
export type DocSection = { heading: string; prose: string[]; blocks: DocBlock[] };
export type BriefDoc = { prose: string[]; sections: DocSection[] };

const SEPARATOR = /^\|\s*[-:]+\s*\|\s*[-:]+\s*\|\s*$/;

/** Strip the bold markers and the Google Docs backslash escapes. */
export function plain(s: string): string {
  return s.replace(/\*\*/g, "").replace(/\\([-!#*_])/g, "$1").trim();
}

/**
 * Which channel block a block-header label names. Matched on the plain label so
 * `EMAIL`, `**Email**` and `**MODAL**` all resolve, and by prefix so
 * `CONTENT CARD for the whole period` does too.
 */
export function blockKindOf(label: string): BlockKind | null {
  const t = plain(label).toUpperCase();
  if (t === "EMAIL") return "email";
  if (t === "PUSH") return "push";
  if (t === "MODAL" || t === "IN-APP (MODAL)") return "modal";
  if (t === "SLIDE-UP") return "slide_up";
  if (t.startsWith("CONTENT CARD")) return "content_card";
  return null;
}

/** Split a table row into its two cells, honouring `\|` escapes. */
function cells(line: string): [string, string] | null {
  const body = line.replace(/^\|/, "").replace(/\|\s*$/, "");
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") { cur += "|"; i++; continue; }
    if (body[i] === "|") { parts.push(cur); cur = ""; continue; }
    cur += body[i];
  }
  parts.push(cur);
  if (parts.length < 2) return null;
  // The table has two columns, but a value may contain an unescaped pipe: the
  // Upgrade campaign is literally named "26Q3 Retention flow | Upgrade period"
  // and the export did not escape it. Everything after the first separator is
  // the value.
  return [parts[0].trim(), parts.slice(1).join("|").trim()];
}

export function parseBriefDoc(src: string): BriefDoc {
  const doc: BriefDoc = { prose: [], sections: [] };
  let section: DocSection | null = null;
  let block: DocBlock | null = null;

  const push = (r: DocRow) => {
    if (!section) { section = { heading: "", prose: [], blocks: [] }; doc.sections.push(section); }
    if (!block) { block = { name: null, kind: null, rows: [] }; section.blocks.push(block); }
    block.rows.push(r);
  };

  for (const raw of src.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("# ") || line === "#") {
      section = { heading: plain(line.slice(1)), prose: [], blocks: [] };
      doc.sections.push(section);
      block = null;
      continue;
    }
    if (SEPARATOR.test(line)) continue;
    if (line.startsWith("|")) {
      const c = cells(line);
      if (!c) continue;
      const [label, value] = c;
      const kind = value === "" ? blockKindOf(label) : null;
      if (kind) {
        if (!section) { section = { heading: "", prose: [], blocks: [] }; doc.sections.push(section); }
        block = { name: plain(label), kind, rows: [] };
        section.blocks.push(block);
      } else {
        push({ label, value });
      }
      continue;
    }
    if (line.trim() === "") continue;
    if (section) section.prose.push(line);
    else doc.prose.push(line);
  }
  return doc;
}

export function renderBriefDoc(doc: BriefDoc): string {
  const out: string[] = [];
  for (const p of doc.prose) { out.push(p, ""); }
  for (const s of doc.sections) {
    out.push(`# ${s.heading}`.trimEnd(), "");
    for (const p of s.prose) out.push(p, "");
    let first = true;
    for (const b of s.blocks) {
      if (b.name !== null) {
        out.push(`| ${b.name} |  |`);
        if (first) { out.push("| ----- | :---- |"); first = false; }
      }
      for (const r of b.rows) {
        out.push(`| ${r.label} | ${r.value} |`);
        if (first) { out.push("| ----- | :---- |"); first = false; }
      }
    }
    out.push("");
  }
  return out.join("\n");
}

/* ------------------------------------------------------------------ *
 * Axis applicability, read straight off the placeholder cells.
 *
 * This is the reason the parser is worth having. In a `Pre-copywriters`
 * file the value cell of a copywriter row is not copy — it is the empty
 * skeleton retention handed over, and it names exactly which variants the
 * copywriter is expected to fill:
 *
 *   "A: B:"                -> the vertical axis only
 *   "A: Main DP B: Main DP" -> vertical x pricing
 *   "Main: Reminder 1: Reminder 2:" -> the sequence axis
 *   "Standard w/o image"   -> no axes; one value for the whole touchpoint
 *
 * So the document itself states the per-field axis map that
 * `axesForField()` computes, and the two can be compared.
 * ------------------------------------------------------------------ */

const VERTICAL = /(^|\s)A:/;
const VERTICAL_B = /(^|\s)B:/;
const SEQUENCE = /(^|\s)(Main|Reminder\s*[12])\s*(\((?:slide-up|modal)\))?\s*:/i;
const PRICING = /(^|\s)(Main|DP)(\s|$)/;

/**
 * The axis keys a placeholder cell declares. Only meaningful for the
 * `Pre-copywriters` files — once a copywriter has written prose into the cell,
 * the words "Main" or "DP" can appear as ordinary copy.
 */
export function declaredAxes(value: string): string[] {
  const v = plain(value);
  if (v === "" || v === "-") return [];
  const axes: string[] = [];
  const seq = SEQUENCE.test(v);
  if (VERTICAL.test(v) && VERTICAL_B.test(v)) axes.push("vertical");
  // "Main:" with a colon is the sequence axis; a bare "Main" beside "DP" is the
  // pricing axis. Early Renewal uses the second, HeyPolo the first.
  if (seq) axes.push("sequence");
  else if (PRICING.test(v) && /(^|\s)DP(\s|$)/.test(v)) axes.push("pricing");
  return axes;
}

/**
 * A row's label with its inline hint removed: `"Subject\vclearly communicate
 * the same main value"` -> `"Subject"`. The export puts the hint after a
 * vertical tab, a parenthesis or a colon depending on the row, and five of six
 * Pre-header labels carry a `g/` typo inside the hint — so the hint has to come
 * off before a label can be used as a key.
 */
export function labelBase(label: string): string {
  return plain(label).split(/[\v\n(:*]/)[0].replace(/\s+/g, " ").trim();
}

/**
 * The axis map a document declares, over its **copywriter** rows only.
 *
 * Restricted to rows inside a recognised channel block. The campaign header
 * table is excluded deliberately: retention's prose there says things like
 * "**Vertical A** -> ..." and "(Main and DP versions)", which the placeholder
 * vocabulary would read as axis prefixes. Those cells are instructions, not
 * skeletons.
 */
export function axisMap(doc: BriefDoc): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const s of doc.sections)
    for (const b of s.blocks) {
      if (b.kind === null) continue;
      for (const r of b.rows) map[`${s.heading}#${b.kind}#${labelBase(r.label)}`] = declaredAxes(r.value);
    }
  return map;
}

export const ALL_BLOCK_KINDS: readonly BlockKind[] = BLOCK_KINDS;
