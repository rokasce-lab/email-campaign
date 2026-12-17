/**
 * What a deal's content block offers, read from its Liquid.
 *
 * A deal block (Catalog_retention_p23 and the like) sets a `package_id`,
 * includes the block that calls the pricing API, then `assign`s one variable
 * per plan, period and price: `price_2y_basic` (total), `price_1m-2y_basic`
 * (per month) and `price_2y_basic_discount`. Step 1 offers each plan and
 * period as one pick, so the three names always belong together.
 *
 * Pure: the server reads the blocks, the form and the gaps read this.
 */

import type { CampaignDetails } from "@/lib/spec/schema";

export type PriceRole = "total" | "monthly" | "discount";

/** One plan for one period, and the variables the block gives it. A role the block leaves out is null. */
export type PlanOption = {
  /** "2y_basic": the plan's period and name as the variables spell them. */
  key: string;
  plan: string;
  period: string;
  /** "Basic · 2 years" */
  label: string;
  /** The plan's name as the block's Liquid tests it (`displayTitle == 'Complete Max'`), when it does. */
  title: string | null;
  vars: Record<PriceRole, string | null>;
  /** What the block writes into each variable, when it writes a plain value (a mock block) instead of reading the pricing API. */
  values: Record<PriceRole, string | null>;
};

export type DealBlock = {
  block: string;
  /** `retention_p23_GEO_20poff`, or null when no block sets one. */
  packageId: string | null;
  /** "20% off", when the package id carries one. */
  discountHint: string | null;
  plans: PlanOption[];
  /** Every variable the block and the blocks it includes assign or capture. */
  assigned: string[];
  /** The assigned variables that belong to no plan. */
  other: string[];
};

export type DealLookup =
  | { ok: true; workspace: string; deal: DealBlock }
  | { ok: false; message: string };

/**
 * Under a variable field: the block was read and doesn't set this name. An
 * unset price shows as nothing in Braze, so its field is invalid; an unset
 * link variable leaves the CTA's address as written, so it is only noted.
 */
export function unsetNote(
  lookup: DealLookup | null,
  value: string,
  kind: "price" | "link",
): { text: string; invalid: boolean } | null {
  const name = value.trim();
  if (!lookup?.ok || !name || lookup.deal.assigned.includes(name)) return null;
  return kind === "price"
    ? { text: `${lookup.deal.block} doesn't set ${name}, so Braze would show it empty.`, invalid: true }
    : { text: `${lookup.deal.block} doesn't set ${name}, so the CTA link goes out without it.`, invalid: false };
}

const PERIOD = "(\\d+[dwmy])";
const PLAN = "([A-Za-z0-9]+(?:_[A-Za-z0-9]+)*?)";
const PATTERNS: Array<[PriceRole, RegExp]> = [
  ["monthly", new RegExp(`^price_1m-${PERIOD}_${PLAN}$`)],
  ["discount", new RegExp(`^price_${PERIOD}_${PLAN}_discount$`)],
  ["total", new RegExp(`^price_${PERIOD}_${PLAN}$`)],
];

/** `price_1m-2y_basic` → the 2-year Basic plan's monthly price; null for a name outside the pattern. */
export function readPriceVariable(name: string): { role: PriceRole; plan: string; period: string } | null {
  for (const [role, pattern] of PATTERNS) {
    const m = pattern.exec(name.trim());
    if (m) return { role, period: m[1], plan: m[2] };
  }
  return null;
}

const UNITS: Record<string, string> = { d: "day", w: "week", m: "month", y: "year" };

const periodWords = (period: string, joined: boolean): string => {
  const n = Number.parseInt(period, 10);
  const unit = UNITS[period.slice(-1)] ?? period;
  return joined ? `${n}-${unit}` : `${n} ${unit}${n === 1 ? "" : "s"}`;
};

const planWords = (plan: string): string =>
  plan
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

export const planLabel = (plan: string, period: string, title?: string | null): string =>
  `${title || planWords(plan)} · ${periodWords(period, false)}`;

/** "2-year Basic plan", for the Plan name field. */
export const planName = (option: Pick<PlanOption, "plan" | "period"> & { title?: string | null }): string =>
  `${periodWords(option.period, true)} ${option.title || planWords(option.plan)} plan`;

/** `assign name = expression`, for the values a block writes out. */
const ASSIGN_VALUE = /\{%-?\s*assign\s+([A-Za-z_][\w-]*)\s*=\s*(.*?)\s*-?%\}/g;

/** `'129.03'`, `74`, or `currency_symbol | append: '129.03'` with currency_symbol written out; null for anything read at send time. */
function literalOf(expression: string, known: Map<string, string>): string | null {
  const quoted = /^(['"])(.*)\1$/.exec(expression);
  if (quoted) return quoted[2];
  if (/^-?\d+(\.\d+)?$/.test(expression)) return expression;
  const appended = /^([A-Za-z_][\w-]*)\s*\|\s*append:\s*(['"])(.*)\2$/.exec(expression);
  const head = appended ? known.get(appended[1]) : undefined;
  return appended && head !== undefined ? head + appended[3] : null;
}

function writtenValues(texts: string[]): Map<string, string> {
  const known = new Map<string, string>();
  for (const [, name, expression] of texts.flatMap((t) => [...t.matchAll(ASSIGN_VALUE)])) {
    const value = literalOf(expression, known);
    if (value === null) known.delete(name);
    else known.set(name, value);
  }
  return known;
}

/** 74 or 0.74 → "74%", the way Step 1 writes a discount. */
const asPercent = (value: string): string => {
  if (value.trim().endsWith("%")) return value.trim();
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return `${n > 0 && n < 1 ? Math.round(n * 100) : n}%`;
};

/**
 * `{% if … displayTitle == 'Complete Max' … %}` … `{% endif %}`: each variable assigned inside, by the
 * plan name the pricing API gives it. Variable names squash it ("completemax"), the Liquid keeps the words.
 */
const TITLED_IF = /\{%-?\s*if\s+[^%]*?displayTitle\s*==\s*(['"])(.+?)\1[^%]*?%\}([\s\S]*?)\{%-?\s*endif/g;

function titlesOf(texts: string[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const [, , title, body] of texts.flatMap((t) => [...t.matchAll(TITLED_IF)]))
    for (const [, name] of body.matchAll(ASSIGN_NAME)) if (!titles.has(name)) titles.set(name, title);
  return titles;
}

const ASSIGN_NAME = /\{%-?\s*assign\s+([A-Za-z_][\w-]*)/g;
const ASSIGN = /\{%-?\s*(?:assign|capture)\s+([A-Za-z_][\w-]*)/g;
const PACKAGE_ID = /\{%-?\s*assign\s+package_id\s*=\s*['"]([^'"]+)['"]/;

/** `retention_p23_GEO_20poff` → "20% off". */
export const discountHintOf = (packageId: string): string | null => {
  const m = /(?:^|_)(\d{1,3})p(?:ct)?off(?:_|$)/i.exec(packageId);
  return m ? `${m[1]}% off` : null;
};

/**
 * The plans the named block offers. `contents` holds it and every block it
 * includes, by name, as `readBlockContents` returns them.
 */
export function parseDealBlock(block: string, contents: Map<string, string>): DealBlock {
  const texts = [contents.get(block) ?? "", ...[...contents].filter(([name]) => name !== block).map(([, text]) => text)];
  const assigned = [...new Set(texts.flatMap((t) => [...t.matchAll(ASSIGN)].map((m) => m[1])))];
  const packageId = texts.map((t) => PACKAGE_ID.exec(t)?.[1]).find(Boolean) ?? null;
  const written = writtenValues(texts);

  const titles = titlesOf(texts);
  const plans = new Map<string, PlanOption>();
  const other: string[] = [];
  for (const name of assigned) {
    const price = readPriceVariable(name);
    if (!price) {
      other.push(name);
      continue;
    }
    const key = `${price.period}_${price.plan}`;
    const option = plans.get(key) ?? {
      key,
      plan: price.plan,
      period: price.period,
      label: planLabel(price.plan, price.period),
      title: null,
      vars: { total: null, monthly: null, discount: null },
      values: { total: null, monthly: null, discount: null },
    };
    option.vars[price.role] = name;
    const title = titles.get(name);
    if (title && !option.title) {
      option.title = title;
      option.label = planLabel(price.plan, price.period, title);
    }
    option.values[price.role] = written.get(name) ?? null;
    plans.set(key, option);
  }
  return {
    block,
    packageId,
    discountHint: packageId ? discountHintOf(packageId) : null,
    plans: [...plans.values()],
    assigned,
    other,
  };
}

type Deal = CampaignDetails["deal"];

/**
 * What picking a plan writes: its variables together and its name. The
 * prices and discount change only when the block writes them out; a block
 * that reads the pricing API leaves the typed ones.
 */
export const pickPlan = (deal: Deal, option: PlanOption): Deal => ({
  ...deal,
  liquidPriceMonthly: option.vars.monthly ?? "",
  liquidPriceTotal: option.vars.total ?? "",
  liquidDiscount: option.vars.discount ?? "",
  planName: planName(option),
  priceMonthly: option.values.monthly ?? deal.priceMonthly,
  priceTotal: option.values.total ?? deal.priceTotal,
  percent: option.values.discount !== null ? asPercent(option.values.discount) : deal.percent,
});
