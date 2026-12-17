import type { CampaignSpec } from "@/lib/spec/schema";

export type QuotableField = "priceMonthly" | "priceTotal" | "couponCode";

export function quotableField(value: string): QuotableField | null {
  if (/^[$€£]\s?\d[\d.,]*\s?\/\s?(month|mo)$/i.test(value)) return "priceMonthly";
  if (/^[$€£]\s?\d[\d.,]*$/.test(value)) return "priceTotal";
  if (/^[A-Z][A-Z0-9]{3,}$/.test(value)) return "couponCode";
  return null;
}

type Deal = CampaignSpec["details"]["deal"];

/** The Deal field `value` goes in: the one it fits, when that is empty or already holds it. */
export function dealFieldFor(value: string, deal: Deal): QuotableField | null {
  const field = quotableField(value);
  return field && (deal[field] === "" || deal[field] === value) ? field : null;
}

/** Whether "Add to the fact sheet" can place `value`. A campaign without a spec (`deal` null) takes any value. */
export function canAddFact(value: string, deal: Deal | null): boolean {
  return deal === null || dealFieldFor(value, deal) !== null;
}
