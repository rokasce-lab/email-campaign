
/**
 * The Output preview: Braze Liquid swapped for visible placeholders so a
 * reviewer sees a realistic email rather than raw template tags. The exported
 * bytes keep the Liquid untouched.
 */
const branchLabel = (text: string) =>
  `<span style="display:inline-block;margin:4px 0;padding:1px 6px;font:11px system-ui;color:#1e3a8a;background:#dbeafe;border-radius:4px">${text}</span>`;

const LIQUID_VALUE = /\{\{\s*([\w.-]+)(\s*\|[^}]*)?\}\}/gi;

/** Which side of the DP condition a reader is on. */
export type DpBranch = "dp" | "main";

const BRANCH_TAG = /\{%\s*(if|elsif|else|endif)\b[^%]*%\}/g;

/** The DP test on any product's custom attribute (server/templates/liquid.ts dpCondition). */
const DP_TEST = /\{% if \{\{custom_attribute\.\$\{[\w-]+\}\.DP\}\} == true %\}/g;

function firstDpTest(html: string, from: number): { at: number; length: number } | null {
  const test = new RegExp(DP_TEST.source, "g");
  test.lastIndex = from;
  const found = test.exec(html);
  return found ? { at: found.index, length: found[0].length } : null;
}

/** Each DP condition replaced by the side `branch` readers get; an unclosed one is left as it is. */
function pickBranch(html: string, branch: DpBranch): string {
  let out = html;
  for (let test = firstDpTest(out, 0); test; test = firstDpTest(out, test.at)) {
    const { at } = test;
    const start = at + test.length;
    BRANCH_TAG.lastIndex = start;
    let depth = 0;
    let other: { from: number; to: number } | null = null;
    let end: RegExpExecArray | null = null;
    for (let tag = BRANCH_TAG.exec(out); tag; tag = BRANCH_TAG.exec(out)) {
      if (tag[1] === "if") depth++;
      else if (tag[1] === "endif") {
        if (depth === 0) {
          end = tag;
          break;
        }
        depth--;
      } else if (depth === 0 && !other) other = { from: tag.index, to: BRANCH_TAG.lastIndex };
    }
    if (!end) break;
    const kept = branch === "dp" ? out.slice(start, other?.from ?? end.index) : other ? out.slice(other.to, end.index) : "";
    out = out.slice(0, at) + kept + out.slice(end.index + end[0].length);
  }
  return out;
}

/** `branch` shows one version of a send with a DP branch; without it, both show under a label each. */
export const previewHtml = (html: string, images: Record<string, string>, branch?: DpBranch | null): string =>
  (branch ? pickBranch(html, branch) : html)
    .replace(/\bsrc="([^"]*)"/g, (whole, src: string) => {
      const local = images[src.replace(/&amp;/g, "&")];
      return local ? `src="${local}"` : whole;
    })
    .replace(/\{% translation [\w-]+ %\}|\{% endtranslation %\}/g, "")
    .replace(DP_TEST, branchLabel("DP users"))
    .replace(/\{% else %\}/g, branchLabel("Everyone else"))
    .replace(/\{% endif %\}/g, "")
    .replace(
      /\{\{\{?\s*snippet\s+"([^"]+)"\s*\}?\}\}|\{\{content_blocks\.\$\{([^}]*footer[^}]*)\}\}\}/gi,
      (_m, snippet, block) =>
        `<div style="padding:16px;text-align:center;font:12px system-ui;color:#6b7280;background:#eef1f5;border-radius:8px;margin-top:16px">Braze snippet: ${snippet ?? block}<br/>(footer, address, unsubscribe)</div>`,
    )
    .replace(/\{\{content_blocks\.\$\{([^}]*)\}\}\}/g, (_m, block) => branchLabel(`Content block: ${block}`))
    // A chip is markup, so inside an attribute (the CTA's href) it would close
    // the quotes and spill the tag's attributes onto the page as text.
    .replace(/(=")([^"]*)(")/g, (_m, open: string, value: string, close: string) =>
      open + value.replace(LIQUID_VALUE, "") + close,
    )
    .replace(LIQUID_VALUE, (_m, tag) => `<span style="background:#fef3c7">[${tag}]</span>`);

/** A strip under the opening <body> tag saying which parts of the preview are stand-ins. */
export const withPlaceholderNote = (html: string, what: string[]): string =>
  what.length === 0
    ? html
    : html.replace(
        /<body[^>]*>/i,
        (body) =>
          `${body}<div style="padding:8px 12px;font:12px system-ui;color:#92400e;background:#fef3c7;text-align:center">Placeholder shown for: ${what.join(", ")}. The real ones replace it once they exist.</div>`,
      );


/** A strip under the opening <body> tag carrying the description of an Other template, for the reviewer. */
export const withTemplateNote = (html: string, description: string | null): string =>
  description
    ? html.replace(
        /<body[^>]*>/i,
        (body) =>
          `${body}<div style="padding:8px 12px;font:12px system-ui;color:#1e3a8a;background:#dbeafe;text-align:center">Other template, built on plain text with no image. Requested: ${escapeHtml(description)}</div>`,
      )
    : html;

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
