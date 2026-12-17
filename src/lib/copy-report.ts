/**
 * The shape of a set of emails, in numbers — what an eval compares and what a
 * live run prints. Kept out of the tests so the manual eval script and the
 * shape test measure the same things.
 */
import type { CopyPayload, EmailCopy } from "./schemas/copy";

const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

export type ShapeReport = {
  emails: number;
  bodyWords: { median: number; min: number; max: number };
  withBullets: number;
  subjectChars: { min: number; max: number };
  preheaderChars: { min: number; max: number };
  ctaWords: { min: number; max: number };
  distinctSubjects: number;
};

export function bodyText(e: EmailCopy): string {
  return [
    e.body.opening.text,
    ...e.body.paragraphs.map((p) => p.text),
    ...e.body.bullets.map((b) => `${b.lead.text} ${b.text.text}`),
    e.body.offerLine.text,
    e.body.closing.text,
  ]
    .filter(Boolean)
    .join(" ");
}

export function shapeReport(payloads: CopyPayload[]): ShapeReport {
  const emails = payloads.filter((p): p is EmailCopy => p.channel === "email");
  const range = (xs: number[]) => ({ min: xs.length ? Math.min(...xs) : 0, max: xs.length ? Math.max(...xs) : 0 });
  const bodies = emails.map((e) => words(bodyText(e))).sort((a, b) => a - b);
  return {
    emails: emails.length,
    bodyWords: { median: bodies[Math.floor(bodies.length / 2)] ?? 0, ...range(bodies) },
    withBullets: emails.filter((e) => e.body.bullets.length > 0).length,
    subjectChars: range(emails.flatMap((e) => e.subjectOptions.map((s) => s.text.length))),
    preheaderChars: range(emails.map((e) => e.preheader.text.length)),
    ctaWords: range(emails.map((e) => words(e.cta.label.text))),
    distinctSubjects: new Set(emails.map((e) => e.subjectOptions[e.subjectChosen]?.text ?? "")).size,
  };
}

/** The draft as prose, because the point of a live run is reading it. */
export function readableDraft(payload: CopyPayload): string {
  if (payload.channel !== "email") return JSON.stringify(payload, null, 2);
  const t = (f: { text: string }) => f.text;
  return [
    `      subject:    ${payload.subjectOptions.map(t).join(" | ")}`,
    `      preheader:  ${t(payload.preheader)}`,
    `      header:     ${t(payload.header)}`,
    `      opening:    ${t(payload.body.opening)}`,
    ...payload.body.paragraphs.map((x) => `      paragraph:  ${t(x)}`),
    ...payload.body.bullets.map((b) => `      bullet:     ${t(b.lead)} ${t(b.text)}`),
    `      offer:      ${t(payload.body.offerLine)}`,
    `      closing:    ${t(payload.body.closing)}`,
    `      cta:        ${t(payload.cta.label)}`,
    `      on visual:  ${t(payload.copyOnVisual)}`,
  ].join("\n");
}

export function formatShape(r: ShapeReport): string {
  return [
    `emails: ${r.emails} · distinct subjects: ${r.distinctSubjects}`,
    `body words: median ${r.bodyWords.median} (${r.bodyWords.min}–${r.bodyWords.max}) · with bullets: ${r.withBullets}`,
    `subjects: ${r.subjectChars.min}–${r.subjectChars.max} chars · pre-headers: ${r.preheaderChars.min}–${r.preheaderChars.max} chars · CTA: ${r.ctaWords.min}–${r.ctaWords.max} words`,
  ].join("\n");
}
