import { z } from "zod";
import type { JiraSource } from "@/lib/jira-sources";
import type { FillPatch } from "@/lib/knowledge/hub";
import { CHANNEL_LABELS, MESSAGE_TYPES, OFFER_DURATIONS, SENDERS, SPEC_CHANNELS, type CampaignDetails } from "@/lib/spec/schema";

/**
 * One row per field the epic can fill. `kind` says how the value is checked
 * and compared. `read` is the form's current value as text (or a list), and
 * `write` is the patch that sets it.
 */
type Shared = { label: string; read: (d: CampaignDetails) => string | string[]; write: (v: never) => FillPatch };
type Row = Shared &
  (
    | { kind: "text" }
    | { kind: "literal" }
    | { kind: "price" }
    | { kind: "enum"; allowed: readonly string[] }
    | { kind: "enumList"; allowed: readonly string[] }
    | { kind: "choiceWithOther"; allowed: readonly string[] }
  );

const text = (label: string, key: "campaignName" | "promotedAction" | "mainTg" | "mainTopic" | "otherElements"): [string, Row] => [
  key,
  { kind: "text", label, read: (d) => d[key], write: ((v: string) => ({ [key]: v })) as Shared["write"] },
];
const dealRow = (label: string, key: "planName" | "priceMonthly" | "priceTotal" | "percent" | "couponCode" | "contentBlockName", kind: "text" | "literal" | "price"): [string, Row] => [
  `deal.${key}`,
  { kind, label, read: (d) => d.deal[key], write: ((v: string) => ({ deal: { [key]: v } })) as Shared["write"] },
];
const choiceRow = (label: string, key: "sender" | "offerDuration", allowed: readonly string[]): [string, Row] => [
  key,
  {
    kind: "choiceWithOther",
    label,
    allowed,
    read: (d) => (d[key].choice === "other" ? d[key].other : d[key].choice),
    write: ((v: string) => ({ [key]: allowed.includes(v) ? { choice: v, other: "" } : { choice: "other", other: v } })) as Shared["write"],
  },
];

const ROWS = Object.fromEntries([
  text("Campaign name", "campaignName"),
  text("Promoted action", "promotedAction"),
  text("Main target group", "mainTg"),
  text("Main topic", "mainTopic"),
  ["ctaUrl", { kind: "literal", label: "CTA link", read: (d) => d.ctaUrl, write: ((v: string) => ({ ctaUrl: v })) as Shared["write"] }],
  text("Other elements", "otherElements"),
  dealRow("Plan name", "planName", "text"),
  dealRow("Monthly price", "priceMonthly", "price"),
  dealRow("Total price", "priceTotal", "price"),
  dealRow("Percent", "percent", "price"),
  dealRow("Coupon code", "couponCode", "literal"),
  dealRow("Deal content block", "contentBlockName", "literal"),
  ["messageType", { kind: "enum", label: "Message type", allowed: MESSAGE_TYPES, read: (d) => d.messageType, write: ((v: string) => ({ messageType: v })) as Shared["write"] }],
  choiceRow("Sender", "sender", SENDERS),
  choiceRow("Offer duration", "offerDuration", OFFER_DURATIONS),
  ["channels", { kind: "enumList", label: "Channels", allowed: SPEC_CHANNELS, read: (d) => d.channels, write: ((v: string[]) => ({ channels: SPEC_CHANNELS.filter((c) => v.includes(c)) })) as Shared["write"] }],
] as Array<[string, Row]>) as Record<string, Row>;

export const FILL_PATHS = Object.keys(ROWS) as [string, ...string[]];
export type FillPath = (typeof FILL_PATHS)[number];

const fillPath = z.enum(FILL_PATHS);

export const extractedField = z.object({
  path: fillPath,
  value: z.union([z.string(), z.array(z.string())]),
  quote: z.string().min(1),
  /** The key of the ticket the quote is from. */
  source: z.string().min(1),
});
export type ExtractedField = z.infer<typeof extractedField>;

/** What the AI is asked for: the fields the epic and its tasks state, each with its words and ticket, and what they state that has no field. */
export const extractionInput = z.object({
  fields: z.array(extractedField),
  notes: z.array(z.string()),
});
export type Extracted = z.infer<typeof extractionInput>;

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const squashAll = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** A value as the form stores it, or null when it is not one this field allows. */
function coerce(row: Row, value: string | string[]): string | string[] | null {
  if (row.kind === "enumList") {
    const list = (Array.isArray(value) ? value : [value]).map((v) => v.trim().toLowerCase());
    const ok = list.length > 0 && list.every((v) => row.allowed.includes(v));
    return ok ? [...new Set(list)] : null;
  }
  if (Array.isArray(value)) return null;
  const v = value.trim();
  if (!v) return null;
  if (row.kind === "enum") return row.allowed.includes(v.toLowerCase()) ? v.toLowerCase() : null;
  if (row.kind === "choiceWithOther") return row.allowed.includes(v.toLowerCase()) ? v.toLowerCase() : v;
  return v;
}

/**
 * The boundary for the AI's answer: keeps a field only when its path is known,
 * its value is one the form allows, and its quote is in the ticket it names.
 * A key that names no source falls back to any source, and the field then
 * records the ticket the quote is really in. A price, link or code must also
 * appear in its own quote, so none can be invented.
 */
const EXAMPLE = /\b(?:example|e\.g\.|for instance|sample|placeholder)\b/i;

export function acceptExtraction(raw: unknown, sources: JiraSource[]): Extracted {
  const input = raw && typeof raw === "object" ? (raw as { fields?: unknown; notes?: unknown }) : {};
  const haystacks = sources.map((s) => ({ key: s.key, text: squash(s.text) }));
  const seen = new Set<string>();
  const fields: ExtractedField[] = [];
  for (const item of Array.isArray(input.fields) ? input.fields : []) {
    const parsed = extractedField.partial({ source: true }).safeParse(item);
    if (!parsed.success || seen.has(parsed.data.path)) continue;
    const row = ROWS[parsed.data.path];
    const value = coerce(row, parsed.data.value);
    if (value === null) continue;
    const quote = squash(parsed.data.quote);
    const named = haystacks.find((h) => h.key === parsed.data.source);
    const from = named?.text.includes(quote) ? named : haystacks.find((h) => h.text.includes(quote));
    if (!from) continue;
    const literal = row.kind === "price" || row.kind === "literal";
    if (literal && !squashAll(parsed.data.quote).includes(squashAll(value as string))) continue;
    // A ticket shows what a code or link looks like with a made-up one; that is not the campaign's value.
    if (literal && EXAMPLE.test(parsed.data.quote)) continue;
    seen.add(parsed.data.path);
    fields.push({ ...parsed.data, value, source: from.key });
  }
  const notes = (Array.isArray(input.notes) ? input.notes : []).filter((n): n is string => typeof n === "string" && n.trim() !== "");
  return { fields, notes };
}

export type JiraFillPlan = {
  patch: FillPatch;
  filled: Array<{ label: string; value: string; quote: string; source: string }>;
  mismatches: Array<{ label: string; current: string; jira: string; quote: string; source: string }>;
  same: string[];
  /** Found in Jira for an empty field, but not filled because the form's own rules turn it down. */
  held: Array<{ label: string; value: string; quote: string; source: string; reason: string }>;
};

/** Why a value Jira states should not go into the form, or null when it may. */
export type HoldBack = (path: string, value: string | string[]) => string | null;

const show = (v: string | string[]) => (Array.isArray(v) ? v.map((c) => CHANNEL_LABELS[c as keyof typeof CHANNEL_LABELS] ?? c).join(", ") : v);
const isEmpty = (v: string | string[]) => (Array.isArray(v) ? v.length === 0 : v.trim() === "");

/** The numbers in a price or percent, so "$3.66/mo" and "3.66 USD per month" match. */
const numbers = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(",", ".")));

function same(row: Row, a: string | string[], b: string | string[]): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const [x, y] = [[a].flat().map(squash).sort(), [b].flat().map(squash).sort()];
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  if (row.kind === "price") {
    const [x, y] = [numbers(a), numbers(b)];
    if (x.length > 0 && y.length > 0) return x.length === y.length && x.every((n, i) => n === y[i]);
  }
  return squash(a) === squash(b);
}

/**
 * What Jira's reading does to the form as it is now. Only empty fields are
 * filled. A field that holds something different is reported and left alone.
 */
export function planJiraFill(current: CampaignDetails, extracted: Extracted, holdBack: HoldBack = () => null): JiraFillPlan {
  const plan: JiraFillPlan = { patch: {}, filled: [], mismatches: [], same: [], held: [] };
  for (const { path, value, quote, source } of extracted.fields) {
    const row = ROWS[path];
    const now = row.read(current);
    const reason = isEmpty(now) ? holdBack(path, value) : null;
    if (reason) plan.held.push({ label: row.label, value: show(value), quote, source, reason });
    else if (isEmpty(now)) {
      const { deal, ...top } = row.write(value as never);
      plan.patch = { ...plan.patch, ...top, ...(deal && { deal: { ...plan.patch.deal, ...deal } }) };
      plan.filled.push({ label: row.label, value: show(value), quote, source });
    } else if (same(row, now, value)) plan.same.push(row.label);
    else plan.mismatches.push({ label: row.label, current: show(now), jira: show(value), quote, source });
  }
  return plan;
}

/** The fields in words, for the extractor's prompt: path, label and the values a closed field allows. */
export const FILL_FIELD_GUIDE = Object.entries(ROWS)
  .map(([path, row]) => `- ${path} (${row.label})${"allowed" in row ? `: one of ${row.allowed.join(", ")}${row.kind === "choiceWithOther" ? ", or the name as written if none fits" : ""}${row.kind === "enumList" ? "; value is a list" : ""}` : ""}`)
  .join("\n");
