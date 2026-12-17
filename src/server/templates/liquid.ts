import { dealOf } from "@/lib/spec/rules";
import type { CampaignSpec } from "@/lib/spec/schema";
import { DEFAULT_DP_ATTRIBUTE } from "@/lib/template-kits";
import { findUnbalancedTags } from "./tag-balance";

/**
 * Braze Liquid for a spec campaign's email, as pure functions over copy text.
 *
 * The real export (source/V-Cancelation-Deal-2y67-Main-LOC.html) never carries
 * a literal price: a content block assigns per-currency variables, the copy
 * quotes `{{price_2y_standard}}`, and the CTA URL ends in `{{link_currency}}`.
 * Copy is written and approved with the deal's literal values, so assembly
 * swaps them here, inside the copy slots only. The shell is never touched.
 */
export type LiquidPlan = {
  /** Literal deal amount and the Liquid output that replaces it, longest literal first. */
  prices: Array<{ literal: string; token: string }>;
  /** Appended to the CTA href, as the export does. "" when there is none. */
  linkSuffix: string;
  /** The content block that defines the variables. "" when there is none. */
  include: string;
  /** Step 1's offer-duration content block, placed after the body text, directly above the CTA, as the team's sent emails place it. */
  offerDuration: string;
  /** Step 1's footer content block, in place of the configured footer. */
  footer: string;
};

/** The export's DP test, verbatim, on the product's custom attribute. */
export const dpCondition = (attribute: string): string => `{% if {{custom_attribute.\${${attribute}}.DP}} == true %}`;

/** NordVPN's DP test, which every product has unless Admin → Products names another attribute. */
export const DP_CONDITION = dpCondition(DEFAULT_DP_ATTRIBUTE);

const output = (name: string) => `{{${name.trim()}}}`;

export const contentBlock = (name: string) =>
  name.trim() ? `{{content_blocks.\${${name.trim()}}}}` : "";

/** "$3.09/month" quotes the amount; the variable holds the amount alone. */
const amountOf = (value: string) =>
  value.trim().replace(/\s?\/\s?(month|mo)$/i, "").trim();

/**
 * Adds the link variable to the CTA URL. Braze sets it to "&currency=EUR" (or
 * nothing), so it must follow a query string: one is started when the URL has
 * none, and a #fragment stays last, where it belongs.
 */
export function withLinkSuffix(url: string, suffix: string): string {
  if (!suffix) return url;
  const hash = url.indexOf("#");
  const [base, fragment] = hash < 0 ? [url, ""] : [url.slice(0, hash), url.slice(hash)];
  return `${base}${base.includes("?") ? "" : "?"}${suffix}${fragment}`;
}

export function liquidPlanFor(spec: CampaignSpec): LiquidPlan {
  const { ctaUrl, contentBlock: blocks } = spec.details;
  const deal = dealOf(spec);
  const prices = [
    { literal: amountOf(deal.priceMonthly), name: deal.liquidPriceMonthly },
    { literal: amountOf(deal.priceTotal), name: deal.liquidPriceTotal },
  ]
    .filter((p) => p.literal && p.name.trim())
    .map((p) => ({ literal: p.literal, token: output(p.name) }))
    .sort((a, b) => b.literal.length - a.literal.length);
  return {
    prices,
    linkSuffix: ctaUrl.trim() && deal.liquidLink.trim() ? output(deal.liquidLink) : "",
    include: contentBlock(deal.contentBlockName),
    // The same block named for the deal and for the offer's length is one block: it goes in once, where the deal's is.
    offerDuration: blocks.offerDuration.trim() === deal.contentBlockName.trim() ? "" : contentBlock(blocks.offerDuration),
    footer: contentBlock(blocks.footer),
  };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** An exact amount, not the start of a longer one: "$3.09" is not in "$3.099". */
export const literalPattern = (literal: string) =>
  new RegExp(`${escapeRegExp(literal)}(?!\\d)`, "g");

export function toLiquid(text: string, plan: LiquidPlan): string {
  return plan.prices.reduce(
    (out, p) => out.replace(literalPattern(p.literal), p.token),
    text,
  );
}

/** Braze translation tags around one slot. Empty text stays empty, so an unused slot stays out of the layout. */
export const translated = (id: string, text: string): string =>
  text ? `{% translation ${id} %}${text}{% endtranslation %}` : "";

/** Both versions of one slot's inline text, so the DP recipient reads theirs. */
export const branchInline = (main: string, dp: string, condition: string = DP_CONDITION): string =>
  main === dp ? main : `${condition}${dp}{% else %}${main}{% endif %}`;

/**
 * The smallest runs of lines that leave no tag open, so each run can sit inside
 * a Liquid branch whole. A `<p>` is never split across `{% else %}`, which is
 * the bug in the production export's DP branch.
 */
function balancedChunks(content: string): string[] {
  const chunks: string[] = [];
  let open: string[] = [];
  for (const line of content.split("\n")) {
    if (!line.trim() && open.length === 0) continue;
    open.push(line);
    const text = open.join("\n");
    if (findUnbalancedTags(text).length === 0) {
      chunks.push(text);
      open = [];
    }
  }
  if (open.length) chunks.push(open.join("\n"));
  return chunks;
}

/**
 * One body for both recipients: blocks the two versions share appear once, and
 * each run that differs becomes `{% if DP %}dp{% else %}main{% endif %}` with
 * whole blocks in each branch.
 */
export function branchBlocks(main: string, dp: string, condition: string = DP_CONDITION): string {
  const a = balancedChunks(main);
  const b = balancedChunks(dp);
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);

  const out: string[] = [];
  let mainRun: string[] = [];
  let dpRun: string[] = [];
  const flush = () => {
    if (mainRun.length || dpRun.length)
      out.push(condition, ...dpRun, "{% else %}", ...mainRun, "{% endif %}");
    mainRun = [];
    dpRun = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush();
      out.push(a[i]);
      i++;
      j++;
    } else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
      dpRun.push(b[j++]);
    } else {
      mainRun.push(a[i++]);
    }
  }
  flush();
  return out.join("\n");
}
