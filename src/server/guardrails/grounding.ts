/**
 * Numeric grounding — the anti-hallucination core (DESIGN.md §6.4 rule 3).
 *
 * Every number, currency amount, percentage and coupon-shaped token appearing
 * in copy must exist verbatim in the brief's fact sheet. This runs on human
 * edits as well as generated text: a copywriter typing $0.98 where the brief
 * says $0.99 is the same defect as a model inventing it, and it is caught the
 * same way.
 *
 * Failures are hard. The remedy is either fixing the copy or adding the value
 * to the fact sheet — which is the correct workflow, because the fact sheet is
 * what the final QA checklist is diffed against.
 */
import type { BriefFacts } from "@/lib/schemas/brief";
import { quotableValues } from "@/lib/schemas/brief";
import type { LintFinding } from "@/lib/schemas/copy";

import { DEFAULT_TOKEN_ALLOWLIST } from "@/lib/schemas/token-allowlist";
export { DEFAULT_TOKEN_ALLOWLIST };

const CURRENCY = /[$€£¥]\s?\d[\d.,]*/g;
const PERCENT = /\d[\d.,]*\s?%/g;
const NUMBER = /\b\d[\d.,]*\b/g;
const UPPER_TOKEN = /\b[A-Z][A-Z0-9]{3,}\b/g;

/** Strip URLs before scanning — their digits are checked by the URL rule. */
function withoutUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/g, " ");
}

/**
 * Strip Liquid logic before scanning. `{% if days_left > 3 %}` decides what a
 * customer sees and is never shown, so its numbers and capitals are not claims.
 * Output tags stay: a literal fallback such as `default: 40` is shown to some.
 */
function withoutLiquidLogic(text: string): string {
  return text
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, " ")
    .replace(/\{%[\s\S]*?%\}/g, " ");
}

function normalise(s: string): string {
  return s.replace(/\s+/g, "").toLowerCase();
}

/** A value as it is compared: no spaces, no case, no sentence punctuation after it. */
const key = (token: string) => normalise(token).replace(/[.,]+$/, "");

/**
 * Every whole value the fact sheet states. A value in copy is grounded only if
 * it equals one of these: "$3" is not grounded by "$3.39", nor "2027" by a
 * fact's web address.
 */
function factValues(quotable: string[]): { values: Set<string>; words: Set<string> } {
  const values = new Set<string>();
  const words = new Set<string>();
  for (const fact of quotable) {
    const text = withoutUrls(fact);
    for (const re of [CURRENCY, PERCENT, NUMBER]) for (const m of text.match(re) ?? []) values.add(key(m));
    for (const m of text.match(/[A-Za-z0-9]+/g) ?? []) words.add(m.toUpperCase());
  }
  return { values, words };
}

export type GroundingOptions = {
  tokenAllowlist?: string[];
};

export function checkGrounding(
  text: string,
  facts: BriefFacts,
  fieldPath: string,
  opts: GroundingOptions = {},
): LintFinding[] {
  const findings: LintFinding[] = [];
  if (!text.trim()) return findings;

  const scanned = withoutLiquidLogic(withoutUrls(text));
  const { values, words } = factValues(quotableValues(facts));
  const grounded = (token: string) => !key(token) || values.has(key(token));
  const allowlist = (opts.tokenAllowlist ?? DEFAULT_TOKEN_ALLOWLIST).map((t) =>
    t.toUpperCase(),
  );

  const seen = new Set<string>();
  const report = (rule: string, span: string, detail: string) => {
    const key = `${rule}:${span}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ rule, level: "fail", detail, fieldPath, span });
  };

  // Currency and percentages first, so a "$0.99" is reported as money rather
  // than as a bare 0.99 — the message is more useful that way.
  for (const match of scanned.match(CURRENCY) ?? []) {
    if (!grounded(match))
      report(
        "numeric_grounding",
        match,
        `"${match}" does not appear in the brief fact sheet. Prices must be copied from the brief, not written by hand.`,
      );
  }
  for (const match of scanned.match(PERCENT) ?? []) {
    if (!grounded(match))
      report(
        "numeric_grounding",
        match,
        `"${match}" does not appear in the brief fact sheet.`,
      );
  }

  const bare = scanned.replace(CURRENCY, " ").replace(PERCENT, " ");
  for (const match of bare.match(NUMBER) ?? []) {
    if (!grounded(match))
      report(
        "numeric_grounding",
        match,
        `The number "${match}" is not in the brief fact sheet. Add it to the fact sheet if it is real, or remove it.`,
      );
  }

  for (const match of scanned.match(UPPER_TOKEN) ?? []) {
    if (allowlist.includes(match)) continue;
    if (!words.has(match))
      report(
        "coupon_grounding",
        match,
        `"${match}" looks like a coupon code but is not in the brief fact sheet.`,
      );
  }

  return findings;
}

/**
 * The completeness half of the same rule, running in the other direction: if
 * the campaign has an offer, the offer line must actually carry it.
 */
export function checkOfferCompleteness(
  offerLineText: string,
  facts: BriefFacts,
  fieldPath: string,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const hasOffer = facts.couponCode.trim() || facts.priceMonthly.trim();
  if (!hasOffer) return findings;
  // An empty offer line is a choice, not a loss: the DP variants of a priced
  // campaign carry no price on purpose, and a content card outside the send
  // flow has no email to inherit one from. The rule catches a line that
  // *exists* and has dropped the price or the code.
  if (!offerLineText.trim()) return findings;

  const body = normalise(offerLineText);
  if (facts.couponCode.trim() && !body.includes(normalise(facts.couponCode)))
    findings.push({
      rule: "offer_completeness",
      level: "fail",
      detail: `The offer line must contain the coupon code "${facts.couponCode}".`,
      fieldPath,
    });

  if (facts.priceMonthly.trim() && !body.includes(normalise(facts.priceMonthly)))
    findings.push({
      rule: "offer_completeness",
      level: "fail",
      detail: `The offer line must contain the price "${facts.priceMonthly}".`,
      fieldPath,
    });

  return findings;
}

/**
 * Urgency phrasing must match the cell.
 *
 * Catches two things with one rule: "5 days left" surviving into the last
 * reminder when the brief says the window is 5/3/1, and a day count belonging
 * to a *sibling* cell — Early Renewal runs vertical A at 24/19/14/10 days and
 * vertical B at 43/38/33/28, so "24 days" inside a vertical B email is wrong
 * even though 24 is a perfectly real number in that campaign.
 *
 * `expectedDays` is declared by the brief rather than inferred from a sequence
 * name; `knownDays` is every day count legitimate anywhere in the campaign, so
 * a number that belongs to no cell is left to numeric grounding rather than
 * being reported twice.
 */
export function checkUrgencyConsistency(
  text: string,
  expectedDays: number | null,
  knownDays: number[],
  fieldPath: string,
): LintFinding[] {
  if (expectedDays == null || knownDays.length < 2) return [];

  const findings: LintFinding[] = [];
  for (const m of text.matchAll(/(\d+)\s*days?\b/gi)) {
    const value = Number(m[1]);
    if (!knownDays.includes(value)) continue;
    if (value !== expectedDays)
      findings.push({
        rule: "urgency_consistency",
        level: "warn",
        detail: `This message's window is ${expectedDays} day(s), but the copy says "${m[0]}" — which belongs to a different variant or send.`,
        fieldPath,
        span: m[0],
      });
  }
  return findings;
}
