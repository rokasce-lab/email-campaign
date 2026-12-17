/**
 * Links inside copy. Copy never holds a URL: it names a link from the brief's
 * fact sheet by key, as `[Terms and Conditions](terms_and_conditions_url)`,
 * and the email turns that into an `<a>` to the fact sheet's address. This is
 * the one place the token is read; every renderer and check goes through
 * `parseCopyLinks`.
 */

export type LinkKey = string & { readonly __brand: "LinkKey" };

const LINK_KEY = /^[a-z][a-z0-9_]*$/;

export const isLinkKey = (s: string): s is LinkKey => LINK_KEY.test(s);

export type CopySegment =
  | { kind: "text"; text: string }
  | { kind: "link"; label: string; key: LinkKey };

/** `[label](key)`. A target that is not key-shaped, such as a raw URL, stays text, and the URL check catches it. */
const TOKEN = /\[([^\[\]\n]+)\]\(([a-z][a-z0-9_]*)\)/g;

export function parseCopyLinks(text: string): CopySegment[] {
  const out: CopySegment[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > at) out.push({ kind: "text", text: text.slice(at, m.index) });
    out.push({ kind: "link", label: m[1]!, key: m[2] as LinkKey });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

/** The text as a reader of a push or an in-app message sees it: each link is its label. */
export const withLinkLabels = (text: string): string =>
  parseCopyLinks(text)
    .map((s) => (s.kind === "text" ? s.text : s.label))
    .join("");

/**
 * The copy fields a link may sit in: running text, never a subject, a
 * pre-header, a header, a title, a button or a bullet's bold lead. Email
 * paths are `body.opening`, `body.paragraphs.0`, `body.bullets.0.text`,
 * `body.closing`; the app messages' are `body`, `bodyParagraphs.0`, `bullets.0`.
 */
const LINKABLE_FIELD =
  /^(?:body\.(?:opening|closing|paragraphs\.\d+|bullets\.\d+\.text)|body|bodyParagraphs\.\d+|bullets\.\d+)$/;

export const linkAllowedIn = (fieldPath: string): boolean => LINKABLE_FIELD.test(fieldPath);
