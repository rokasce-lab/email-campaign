/**
 * What the brief text suggests the fact sheet should hold — by rule, not by
 * model.
 *
 * The retention manager pastes "starting at $4.89/month ($117.36 in total)" and
 * "Get a 2-year plan" into the main topic; the guardrails then block every one
 * of those values until it is also in the fact sheet, and "2-year" was the
 * single most common first-time stall. So the text is scanned and each value
 * becomes a chip to tick, instead of a field to retype.
 *
 * Deterministic on purpose: nothing leaves the browser, and the security
 * sign-off for sending brief content to a model is still open. When it lands,
 * an AI pass returns the same `BriefProposal` shape and the UI does not change.
 */
import type { BriefPayload } from "./schemas/brief";
import { quotableValues } from "./schemas/brief";
import { DEFAULT_TOKEN_ALLOWLIST } from "./schemas/token-allowlist";
import type { BriefProposal, FactCandidate } from "./schemas/brief-proposal";

export const PROPOSAL_VERSION = "rules@v1";

/** Hosts whose links are background, never customer-facing. */
const INTERNAL_HOSTS = [
  "docs.google.com",
  "drive.google.com",
  "sheets.google.com",
  "figma.com",
  "atlassian.net",
  "notion.so",
  "slack.com",
];

/** Capitalised words the briefs use that are not coupon codes. */
const STOPLIST = new Set([
  "TG", "DP", "NONDP", "CTA", "URL", "WEB", "APP", "YES", "PUSH", "MODAL",
  "EMAIL", "MAIN", "VAT", "USD", "EUR", "GBP", "AI", "QA", "OK", "FAQ",
]);

const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

type Source = FactCandidate["source"];
type Draft = Omit<FactCandidate, "id" | "quotable" | "defaultOn">;

export function proposeFacts(brief: BriefPayload): BriefProposal {
  const texts: Array<[Source, string]> = [
    ["mainTopic", brief.mainMessage],
    ["otherElements", brief.contextForAi],
  ];
  for (const axis of brief.axes)
    for (const v of axis.values) {
      const t = [v.mainTopic, v.otherElements].filter(Boolean).join("\n");
      if (t) texts.push([{ axisKey: axis.key, valueKey: v.key }, t]);
    }

  const known = new Set(quotableValues(brief.facts).map(norm));
  const hasLanding = brief.facts.urls.some((u) => u.key === "url_primary");
  const drafts = new Map<string, Draft>();
  const add = (d: Draft) => {
    const id = `${d.kind}:${norm(d.value)}`;
    if (!drafts.has(id)) drafts.set(id, d);
  };

  for (const [source, raw] of texts) {
    const text = raw ?? "";

    for (const m of text.matchAll(/https?:\/\/[^\s)\]]+/g)) {
      const url = m[0].replace(/[.,;!?]+$/, "");
      let host = "";
      try {
        host = new URL(url).hostname;
      } catch {
        continue;
      }
      const internal = INTERNAL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
      add({
        kind: "url",
        value: url,
        label: host.replace(/^www\./, ""),
        source,
        target: { url: { key: hasLanding ? "" : "url_primary", label: host } },
        internal,
      });
    }

    // Digits inside URLs are the URL rule's business, not the number rule's.
    const t = text.replace(/https?:\/\/\S+/g, " ");

    for (const m of t.matchAll(/[$€£]\s?\d[\d.,]*\d\s?\/\s?(?:month|mo)\b/gi))
      add({
        kind: "priceMonthly",
        value: m[0].replace(/\s+/g, ""),
        label: "Price / month",
        source,
        target: { slot: "priceMonthly" },
        internal: false,
      });

    for (const m of t.matchAll(/[$€£]\s?\d[\d.,]*\d(?:\s?\/\s?(?:year|yr)\b)?/gi)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const after = t.slice(end, end + 18);
      const before = t.slice(Math.max(0, start - 3), start);
      if (/^\s?\/\s?(?:month|mo)\b/i.test(after)) continue; // the monthly price
      const isTotal =
        /\/\s?(?:year|yr)\b/i.test(m[0]) ||
        /^\s*(?:in total|total|per year|a year|\/\s?(?:year|yr))\b/i.test(after) ||
        /\(\s*$/.test(before);
      if (!isTotal) continue;
      add({
        kind: "priceTotal",
        value: m[0].replace(/\s+/g, ""),
        label: "Total price",
        source,
        target: { slot: "priceTotal" },
        internal: false,
      });
    }

    for (const m of t.matchAll(/\b(\d+)[-\s](year|month)s?\b/gi))
      add({
        kind: "term",
        value: `${m[1]}-${m[2].toLowerCase()}`,
        label: "Plan term",
        source,
        target: { extra: "Plan term" },
        internal: false,
      });

    for (const m of t.matchAll(/\d[\d.,]*\s?%/g))
      add({
        kind: "percent",
        value: m[0].replace(/\s+/g, ""),
        label: "Discount",
        source,
        target: { extra: "Discount" },
        internal: false,
      });

    for (const m of t.matchAll(/\b[A-Z][A-Z0-9]{3,}\b/g)) {
      const token = m[0];
      if (DEFAULT_TOKEN_ALLOWLIST.includes(token) || STOPLIST.has(token)) continue;
      const lead = t.slice(Math.max(0, (m.index ?? 0) - 30), m.index ?? 0);
      if (!/coupon|code/i.test(lead)) continue;
      add({
        kind: "coupon",
        value: token,
        label: "Coupon code",
        source,
        target: { slot: "couponCode" },
        internal: false,
      });
    }
  }

  const all = [...drafts.entries()];
  const countOf = (kind: FactCandidate["kind"]) => all.filter(([, d]) => d.kind === kind).length;
  const slotEmpty = (slot: "priceMonthly" | "priceTotal" | "couponCode") =>
    !brief.facts[slot].trim();

  const candidates: FactCandidate[] = all.map(([id, d]) => {
    const quotable =
      d.kind === "url"
        ? brief.facts.urls.some((u) => u.url === d.value)
        : known.has(norm(d.value));
    // A lone price or code is almost certainly the campaign's; a plan term
    // always needs declaring. Percentages stay off — both retention briefs say
    // the discount itself is never to be mentioned.
    const defaultOn =
      d.kind === "term" ||
      (d.kind === "priceMonthly" && countOf("priceMonthly") === 1 && slotEmpty("priceMonthly")) ||
      (d.kind === "priceTotal" && countOf("priceTotal") === 1 && slotEmpty("priceTotal")) ||
      (d.kind === "coupon" && countOf("coupon") === 1 && slotEmpty("couponCode"));
    return { ...d, id, quotable, defaultOn: defaultOn && !d.internal };
  });

  return { candidates, producedBy: "rules", version: PROPOSAL_VERSION };
}
