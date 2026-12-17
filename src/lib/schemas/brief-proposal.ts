/**
 * What the brief text suggests the fact sheet should hold.
 *
 * Today the candidates come from rules over the retention manager's own words
 * (lib/brief-facts-extract.ts). An AI `brief_parse` step, when the security
 * sign-off allows one, returns this same shape — so the review UI is written
 * once and the proposal's origin is a field, not a redesign.
 */
export type FactCandidateKind =
  | "priceMonthly"
  | "priceTotal"
  | "term"
  | "percent"
  | "coupon"
  | "url";

export type FactTarget =
  | { slot: "priceMonthly" | "priceTotal" | "couponCode" }
  | { extra: string }
  | { url: { key: string; label: string } };

export type FactCandidate = {
  /** Stable across keystrokes: `${kind}:${normalised value}`. */
  id: string;
  kind: FactCandidateKind;
  /** Verbatim as written — "$4.89/month", "2-year", "NORDVIP". */
  value: string;
  /** Chip caption: "Price / month", "Plan term", "Discount", the URL's host. */
  label: string;
  source: "mainTopic" | "otherElements" | { axisKey: string; valueKey: string };
  target: FactTarget;
  /** Suggested on; applied once unless the user turns it off. */
  defaultOn: boolean;
  /** An internal link — shown greyed, never quotable. */
  internal: boolean;
  /** Already present in the fact sheet. */
  quotable: boolean;
};

export type BriefProposal = {
  candidates: FactCandidate[];
  producedBy: "rules" | "ai";
  version: string;
};
