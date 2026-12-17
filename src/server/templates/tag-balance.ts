/**
 * Tag balance for email HTML that carries Braze Liquid.
 *
 * An HTML parser repairs an unclosed `<p>` silently, which is why the real
 * export's bug goes unseen: a `{% if %}` branch that leaves `<p>` open and an
 * `{% else %}` branch that closes it are balanced as text but not as either
 * path. So Liquid is read as control flow here. Every branch of an `{% if %}`
 * must leave the same tags open as the others; everything else in `{{ }}` and
 * `{% %}` is text.
 */

const TRACKED = new Set([
  "p", "table", "thead", "tbody", "tr", "td", "th", "a", "div", "ul", "li", "strong", "center",
]);

const TOKEN =
  /<!--[\s\S]*?-->|\{%-?\s*(\w+)[\s\S]*?%\}|\{\{[\s\S]*?\}\}|<(\/?)([a-zA-Z][\w:-]*)(?:"[^"]*"|'[^']*'|[^>"'])*>/g;

type Branching = { entry: string[]; ends: string[][]; hasElse: boolean };

const lineOf = (html: string, index: number) =>
  html.slice(0, index).split("\n").length;

export function findUnbalancedTags(html: string): string[] {
  const problems: string[] = [];
  let stack: string[] = [];
  const branching: Branching[] = [];

  for (const m of html.matchAll(TOKEN)) {
    const [, liquidTag, closing, tagName] = m;
    const at = () => `line ${lineOf(html, m.index ?? 0)}`;

    if (liquidTag) {
      if (liquidTag === "if" || liquidTag === "unless")
        branching.push({ entry: [...stack], ends: [], hasElse: false });
      else if (liquidTag === "elsif" || liquidTag === "else") {
        const top = branching[branching.length - 1];
        if (!top) continue;
        top.ends.push([...stack]);
        top.hasElse ||= liquidTag === "else";
        stack = [...top.entry];
      } else if (liquidTag === "endif" || liquidTag === "endunless") {
        const top = branching.pop();
        if (!top) continue;
        top.ends.push([...stack]);
        if (!top.hasElse) top.ends.push([...top.entry]);
        const [first, ...rest] = top.ends;
        for (const other of rest) {
          if (other.join() === first.join()) continue;
          const [longer, shorter] =
            other.length > first.length ? [other, first] : [first, other];
          let shared = 0;
          while (shared < shorter.length && longer[shared] === shorter[shared])
            shared++;
          const open = longer.slice(shared);
          problems.push(
            `${at()}: the Liquid branches of this {% if %} leave different tags open: <${open.join("><")}> stays open in one branch and is closed in another.`,
          );
          break;
        }
        // Continue from the shortest branch: the mismatch is reported once, not
        // again as every later close tag.
        stack = top.ends.reduce((a, b) => (b.length < a.length ? b : a));
      }
      continue;
    }

    if (!tagName) continue;
    const name = tagName.toLowerCase();
    if (!TRACKED.has(name)) continue;

    if (!closing) {
      stack.push(name);
      continue;
    }
    const open = stack.lastIndexOf(name);
    if (open === -1) {
      problems.push(`${at()}: </${name}> closes a tag that is not open.`);
      continue;
    }
    for (const skipped of stack.slice(open + 1))
      problems.push(`${at()}: <${skipped}> is not closed before </${name}>.`);
    stack.length = open;
  }

  for (const left of stack) problems.push(`<${left}> is never closed.`);
  return problems;
}

const LIQUID_BLOCK =
  /\{%-?\s*(if|unless|elsif|else|endif|endunless|translation|endtranslation)\b[\s\S]*?%\}/g;

/**
 * Translated text holds no control flow. The old Python wrapper put `{% if %}`
 * inside `{% translation %}`, which Crowdin cannot extract as one string, so
 * each branch's text carries its own tags instead.
 */
export function findLiquidNesting(html: string): string[] {
  const problems: string[] = [];
  let ifDepth = 0;
  let translation: string | null = null;
  for (const m of html.matchAll(LIQUID_BLOCK)) {
    const tag = m[1];
    const at = `line ${lineOf(html, m.index ?? 0)}`;
    if (tag === "translation") {
      if (translation) problems.push(`${at}: {% translation %} opens inside another translation.`);
      translation = at;
    } else if (tag === "endtranslation") {
      if (!translation) problems.push(`${at}: {% endtranslation %} has no {% translation %}.`);
      translation = null;
    } else if (translation)
      problems.push(
        `${at}: {% ${tag} %} sits inside the {% translation %} opened on ${translation}; wrap each branch's text instead.`,
      );
    else if (tag === "if" || tag === "unless") ifDepth++;
    else if (ifDepth === 0) problems.push(`${at}: {% ${tag} %} has no {% if %}.`);
    else if (tag === "endif" || tag === "endunless") ifDepth--;
  }
  if (translation) problems.push(`The {% translation %} opened on ${translation} is never closed.`);
  return problems;
}
