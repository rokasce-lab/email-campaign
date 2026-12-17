/**
 * Human names for storage paths.
 *
 * `walkFields` yields JSON paths (`body.bullets.2.lead`). Those are identity —
 * locks, comments and diffs are keyed on them and they must never change. A
 * reviewer, though, should read "Bullet 3 lead", not a storage path. One map,
 * used by the lint list, the diff view, the comment composer and the AI notes,
 * so the four cannot name the same field four ways.
 */
const LEAF: Record<string, string> = {
  preheader: "Pre-header",
  header: "Header",
  "body.opening": "Opening",
  "body.offerLine": "Offer line",
  "body.closing": "Closing",
  "body.signature": "Signature",
  "cta.label": "CTA label",
  "cta.urlRef": "CTA link",
  copyOnVisual: "Copy on visual",
  disclaimerId: "Disclaimer",
  title: "Title",
  body: "Body",
  offerLine: "Offer line",
  extraText: "Extra text",
  slideUp: "Slide-up",
};

export function fieldLabel(path: string): string {
  if (!path) return "Whole item";
  if (Object.hasOwn(LEAF, path)) return LEAF[path];

  let m = path.match(/^subjectOptions\.(\d+)$/);
  if (m) return `Subject option ${Number(m[1]) + 1}`;
  m = path.match(/^body\.paragraphs\.(\d+)$/);
  if (m) return `Paragraph ${Number(m[1]) + 1}`;
  m = path.match(/^body\.bullets\.(\d+)\.(lead|text)$/);
  if (m) return `Bullet ${Number(m[1]) + 1} ${m[2]}`;
  m = path.match(/^bodyParagraphs\.(\d+)$/);
  if (m) return `Body paragraph ${Number(m[1]) + 1}`;
  m = path.match(/^bullets\.(\d+)$/);
  if (m) return `Bullet ${Number(m[1]) + 1}`;
  return path;
}

/**
 * Diff paths may carry an item prefix — `diffSinceLastApproval` writes
 * "Early renewal #1 · EMAIL · A · body.opening". Keep the prefix, name the leaf.
 */
export function diffPathLabel(path: string): string {
  const at = path.lastIndexOf(" · ");
  if (at < 0) return fieldLabel(path);
  return `${path.slice(0, at + 3)}${fieldLabel(path.slice(at + 3))}`;
}
