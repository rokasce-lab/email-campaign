/**
 * Cuts the email shell out of a real Braze export.
 *
 * The shell is everything that is not copy: doctype, head and its CSS, the body
 * wrapper tables, the logo, the spacers, the content cell and the footer
 * reference. It is written to `src/server/templates/shell.ts` as a string with
 * five markers where the per-campaign parts go. Bytes outside the markers are
 * the export's, CRLF included. A new export is picked up by rerunning:
 *
 *   npx tsx scripts/extract-shell.ts [export.html]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SHELL_MARKERS = {
  title: "@@TITLE@@",
  preheader: "@@PREHEADER@@",
  content: "@@CONTENT@@",
  footer: "@@FOOTER@@",
  badge: "@@BADGE@@",
} as const;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = path.join(REPO, "src/server/templates");
export const DEFAULT_EXPORT = path.join(
  TEMPLATES,
  "source/V-Cancelation-Deal-2y67-Main-LOC.html",
);
const OUT = path.join(TEMPLATES, "shell.ts");

/** The text of the export that each marker replaced, in document order. */
export type Extraction = {
  shell: string;
  removed: { title: string; preheader: string; content: string; footer: string; badge: string };
};

const RESPONSIVE_SPACER =
  /^\s*<table class="spacer[^"]*(?:visible-xs|hidden-xs)[^"]*"[\s\S]*?<\/table>\s*/;

function once(html: string, re: RegExp, what: string, from = 0): RegExpExecArray {
  const rest = html.slice(from);
  const found = [...rest.matchAll(new RegExp(re.source, `${re.flags}g`))];
  if (found.length !== 1)
    throw new Error(`Expected exactly one ${what}, found ${found.length}.`);
  const m = found[0];
  m.index = (m.index ?? 0) + from;
  return m as RegExpExecArray;
}

export function extractShell(html: string): Extraction {
  for (const marker of Object.values(SHELL_MARKERS))
    if (html.includes(marker))
      throw new Error(`The export already contains the marker ${marker}.`);
  if (/preheader/i.test(html))
    throw new Error(
      "The export has a preheader already. Extend extractShell to mark it instead of inserting one.",
    );

  // Spans are collected as [start, end, marker] and applied back to front, so
  // no span shifts another's offsets.
  const spans: Array<[number, number, string]> = [];

  const title = once(html, /<title>([^<]*)<\/title>/, "<title>");
  const titleStart = (title.index ?? 0) + "<title>".length;
  spans.push([titleStart, titleStart + title[1].length, SHELL_MARKERS.title]);

  // Zero-width: the export has no preheader, so the marker is inserted.
  const body = once(html, /<body[^>]*>/, "<body> tag");
  const bodyEnd = (body.index ?? 0) + body[0].length;
  spans.push([bodyEnd, bodyEnd, SHELL_MARKERS.preheader]);

  // Content cell: the inner <th> of th.content, after its leading responsive
  // spacers, up to the </th> that precedes the expander.
  const cell = once(html, /<th class="content [^"]*"[^>]*>/, "content cell");

  // Zero-width: where the real emails put the badge strip, as the first child
  // of the white card's cell, on the line of the row table that holds the content.
  const rowTable = html.lastIndexOf('<table class="row"', cell.index ?? 0);
  if (rowTable < 0) throw new Error('Content cell has no enclosing <table class="row">.');
  const badgeAt = html.lastIndexOf("\n", rowTable) + 1;
  spans.push([badgeAt, badgeAt, SHELL_MARKERS.badge]);
  const afterCell = (cell.index ?? 0) + cell[0].length;
  const innerTh = /<th[^>]*>/.exec(html.slice(afterCell));
  if (!innerTh) throw new Error("Content cell has no inner <th>.");
  let contentStart = afterCell + innerTh.index + innerTh[0].length;
  for (let m = RESPONSIVE_SPACER.exec(html.slice(contentStart)); m; m = RESPONSIVE_SPACER.exec(html.slice(contentStart)))
    contentStart += m[0].length;
  const expander = once(html, /<th class="expander"/, "expander cell", contentStart);
  const contentEnd = html.lastIndexOf("</th>", expander.index ?? 0);
  if (contentEnd < contentStart) throw new Error("Content cell has no end.");
  spans.push([contentStart, contentEnd, SHELL_MARKERS.content]);

  const footer = once(
    html,
    /\{\{content_blocks\.\$\{[^}]*footer[^}]*\}\}\}/i,
    "footer content block",
    contentEnd,
  );
  const footerStart = footer.index ?? 0;
  spans.push([footerStart, footerStart + footer[0].length, SHELL_MARKERS.footer]);

  const removed = { title: "", preheader: "", content: "", footer: "", badge: "" };
  let shell = html;
  for (const [start, end, marker] of spans.sort((a, b) => b[0] - a[0])) {
    const key = (Object.keys(SHELL_MARKERS) as Array<keyof typeof SHELL_MARKERS>).find(
      (k) => SHELL_MARKERS[k] === marker,
    );
    if (key) removed[key] = html.slice(start, end);
    shell = shell.slice(0, start) + marker + shell.slice(end);
  }
  return { shell, removed };
}

/** One JSON string per line, so a new export reads as a line diff. */
export function renderModule(extraction: Extraction, exportName: string): string {
  const lines = extraction.shell.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return `// Generated by scripts/extract-shell.ts from source/${exportName}. Do not edit;
// rerun the script with a new export instead.
export const SHELL_MARKERS = ${JSON.stringify(SHELL_MARKERS, null, 2)} as const;

export const SHELL = [
${lines.map((l) => `  ${JSON.stringify(l)},`).join("\n")}
].join("");
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = path.resolve(process.argv[2] ?? DEFAULT_EXPORT);
  const extraction = extractShell(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(OUT, renderModule(extraction, path.basename(input)));
  console.log(`[extract-shell] ${path.relative(REPO, OUT)} from ${path.basename(input)}`);
}
