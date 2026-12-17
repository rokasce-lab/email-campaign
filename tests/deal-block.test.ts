import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDealBlock, pickPlan, planName, readPriceVariable, unsetNote } from "@/lib/deal-block";
import { detailsGaps } from "@/lib/spec/rules";
import { campaignSpec, type CampaignSpec } from "@/lib/spec/schema";
import { fullSpec } from "./spec-fixtures";

/** The retention team's real p23 deal block, with its Braze key replaced by REDACTED. */
const P23 = fs.readFileSync(path.join(__dirname, "fixtures/catalog_retention_p23.liquid"), "utf8");

/** A stand-in for the pricing API block it includes. */
const PRICING_API = "{%- assign api_failed = false -%}{%- assign currency_symbol = '$' -%}";

const synthetic = (plans: Array<[string, string]>) =>
  [
    "{%- assign package_id = 'retention_p25_GEO' -%}",
    ...plans.map(
      ([period, plan]) =>
        `{%- assign price_${period}_${plan} = currency_symbol | append: x -%}{%- assign price_1m-${period}_${plan} = currency_symbol | append: y -%}`,
    ),
    "{%- assign link_currency = '&currency=EUR' -%}",
  ].join("\n");

const plan3y = (title: string, slug: string, assignEnd = "-%}") =>
  `{%- if plan_item.merchant == 'NORDSEC' and plan_item.displayTitle == '${title}' and plan_item.period.interval == 3 and plan_item.period.unit == 'YEAR' -%}
      {%- assign price_3y_${slug} = currency_symbol | append: plan_item.price.totalDecimal -%}
      {%- assign price_1m-3y_${slug} = currency_symbol | append: plan_item.price.atomicDecimal -%}
      {%- assign price_3y_${slug}_discount = plan_item.price.discount.percentageDiscard ${assignEnd}
    {%- endif -%}`;

describe("naming a plan the way the block does", () => {
  const block = `{%- assign package_id = 'retention_p27_GEO' -%}
{%- for plan_item in pricing.data.package.plans -%}
${plan3y("Basic", "basic")}
${plan3y("Complete", "complete", "%}")}
${plan3y("Complete Max", "completemax")}
{%- endfor -%}`;

  it("labels each plan by its displayTitle, so Complete Max keeps its space", () => {
    const deal = parseDealBlock("Catalog_retention_p27", new Map([["Catalog_retention_p27", block]]));
    expect(deal.plans.map((p) => p.label)).toEqual(["Basic · 3 years", "Complete · 3 years", "Complete Max · 3 years"]);
    expect(deal.plans[2].vars).toEqual({
      total: "price_3y_completemax",
      monthly: "price_1m-3y_completemax",
      discount: "price_3y_completemax_discount",
    });
    expect(planName(deal.plans[2])).toBe("3-year Complete Max plan");
  });

  it("falls back to the variable's words when the block never names the plan", () => {
    const deal = parseDealBlock(
      "B",
      new Map([["B", "{%- assign price_3y_completemax = '1' -%}{%- assign price_1m-3y_completemax = '2' -%}"]]),
    );
    expect(deal.plans.map((p) => p.label)).toEqual(["Completemax · 3 years"]);
  });
});

describe("reading a deal block", () => {
  it("offers each plan and period of the real p23 block with its three variables", () => {
    const deal = parseDealBlock("Catalog_retention_p23", new Map([["Catalog_retention_p23", P23]]));
    expect(deal.packageId).toBe("retention_p23_GEO_20poff");
    expect(deal.discountHint).toBe("20% off");
    expect(deal.plans.map((p) => p.label)).toEqual([
      "Basic · 1 year",
      "Basic · 2 years",
      "Complete · 1 year",
      "Complete · 2 years",
    ]);
    expect(deal.plans.find((p) => p.key === "2y_basic")?.vars).toEqual({
      total: "price_2y_basic",
      monthly: "price_1m-2y_basic",
      discount: "price_2y_basic_discount",
    });
    expect(deal.assigned).not.toContain("price_2y_standard");
    expect(deal.other).toEqual(["package_id", "merchant", "track_body"]);
  });

  it("reads the plans of blocks it includes and keeps their other variables as raw names", () => {
    const deal = parseDealBlock(
      "Catalog_retention_p25",
      new Map([
        ["Catalog_retention_p25", `${synthetic([["2y", "standard"], ["1y", "plus"], ["2y", "plus"]])}{{content_blocks.\${Pricing_API_call_MAIN}}}`],
        ["Pricing_API_call_MAIN", PRICING_API],
      ]),
    );
    expect(deal.packageId).toBe("retention_p25_GEO");
    expect(deal.discountHint).toBeNull();
    expect(deal.plans.map((p) => [p.label, p.vars.monthly, p.vars.total, p.vars.discount])).toEqual([
      ["Standard · 2 years", "price_1m-2y_standard", "price_2y_standard", null],
      ["Plus · 1 year", "price_1m-1y_plus", "price_1y_plus", null],
      ["Plus · 2 years", "price_1m-2y_plus", "price_2y_plus", null],
    ]);
    expect(deal.other).toEqual(["package_id", "link_currency", "api_failed", "currency_symbol"]);
  });

  it("finds nothing to offer in a block without price variables", () => {
    const deal = parseDealBlock("Footer_NordVPN", new Map([["Footer_NordVPN", "<p>Footer</p>"]]));
    expect(deal).toMatchObject({ packageId: null, plans: [], assigned: [] });
  });
});

describe("a price variable's name", () => {
  it("says which plan, period and price it is", () => {
    expect(readPriceVariable("price_1m-2y_basic")).toEqual({ role: "monthly", plan: "basic", period: "2y" });
    expect(readPriceVariable("price_2y_standard")).toEqual({ role: "total", plan: "standard", period: "2y" });
    expect(readPriceVariable("price_1y_complete_discount")).toEqual({ role: "discount", plan: "complete", period: "1y" });
    expect(readPriceVariable("link_currency")).toBeNull();
  });

  it("names the plan the way the copy does", () => {
    expect(planName({ plan: "basic", period: "2y" })).toBe("2-year Basic plan");
    expect(planName({ plan: "complete", period: "1y" })).toBe("1-year Complete plan");
  });
});

describe("step 1's price variables", () => {
  const dealGaps = (vars: Partial<CampaignSpec["details"]["deal"]>) => {
    const spec = fullSpec();
    return detailsGaps({ ...spec, details: { ...spec.details, deal: { ...spec.details.deal, ...vars } } }, null, "nordvpn");
  };

  it("holds the sign-off when they mix plans, as the test email that showed blanks did", () => {
    expect(dealGaps({ liquidPriceMonthly: "price_1m-2y_basic", liquidPriceTotal: "price_2y_standard" })).toEqual([
      {
        path: "details.deal.liquidPriceTotal",
        message:
          "Braze variables mix plans: monthly price variable is Basic · 2 years, total price variable is Standard · 2 years. Pick one plan for all of them.",
      },
    ]);
    expect(dealGaps({ liquidPriceTotal: "price_1y_standard" }).map((g) => g.path)).toEqual(["details.deal.liquidPriceTotal"]);
    expect(dealGaps({ liquidDiscount: "price_2y_complete_discount" }).map((g) => g.path)).toEqual(["details.deal.liquidDiscount"]);
  });

  it("holds it when a variable sits in the wrong field", () => {
    expect(dealGaps({ liquidPriceTotal: "price_1m-2y_standard" }).map((g) => g.message)).toEqual([
      "Total price variable: price_1m-2y_standard is a monthly price, not a total one.",
    ]);
  });

  it("lets one plan's variables through, and names outside the pattern", () => {
    expect(
      dealGaps({ liquidPriceMonthly: "price_1m-2y_basic", liquidPriceTotal: "price_2y_basic", liquidDiscount: "price_2y_basic_discount" }),
    ).toEqual([]);
    expect(dealGaps({ liquidPriceMonthly: "monthly_eur", liquidPriceTotal: "price_2y_basic" })).toEqual([]);
  });

  it("ignores them on a marketing email without pricing", () => {
    const spec = fullSpec({ marketingType: { choice: "other", other: "News" } });
    spec.details.deal.liquidPriceTotal = "price_2y_basic";
    expect(detailsGaps(spec, null, "nordvpn")).toEqual([]);
  });

  it("reads a spec saved before the discount variable as having none", () => {
    expect(campaignSpec.parse({ details: { deal: { liquidPriceTotal: "price_2y_basic" } } }).details.deal.liquidDiscount).toBe("");
  });
});

describe("the note under a Braze variable the deal block doesn't set", () => {
  const lookup = {
    ok: true as const,
    workspace: "Braze UAT",
    deal: parseDealBlock("Catalog_retention_p25", new Map([["Catalog_retention_p25", "{%- assign price_2y_basic = '$81.36' -%}"]])),
  };

  it("flags an unset price as an error, since Braze would show it empty", () => {
    expect(unsetNote(lookup, "price_1m-2y_basic", "price")).toEqual({
      text: "Catalog_retention_p25 doesn't set price_1m-2y_basic, so Braze would show it empty.",
      invalid: true,
    });
  });

  it("only notes an unset link variable, since the CTA link still works without it", () => {
    expect(unsetNote(lookup, "link_currency", "link")).toMatchObject({ invalid: false });
  });

  it("says nothing about a variable the block sets", () => {
    expect(unsetNote(lookup, "price_2y_basic", "price")).toBeNull();
  });
});

describe("picking a plan", () => {
  /** The mock pricing block made for UAT on 4 Dec: prices written out, no API call. */
  const MOCK = [
    "{%- assign currency_symbol = '$' -%}",
    "{%- assign price_3y_basic = currency_symbol | append: '129.03' -%}",
    "{%- assign price_1m-3y_basic = currency_symbol | append: '3.59' -%}",
    "{%- assign price_3y_basic_discount = 74 -%}",
    "{%- assign price_3y_complete = currency_symbol | append: '165.03' -%}",
    "{%- assign price_1m-3y_complete = currency_symbol | append: '4.59' -%}",
    "{%- assign price_3y_complete_discount = 0.73 -%}",
  ].join("\n");
  const deal = fullSpec().details.deal;
  const plans = parseDealBlock("Mock", new Map([["Mock", MOCK]])).plans;
  const byKey = (key: string) => plans.find((p) => p.key === key)!;

  it("fills the plan name and the prices a block writes out", () => {
    const picked = pickPlan({ ...deal, planName: "2-year Complete plan", priceMonthly: "$4.09" }, byKey("3y_basic"));
    expect(picked).toMatchObject({
      planName: "3-year Basic plan",
      priceMonthly: "$3.59",
      priceTotal: "$129.03",
      percent: "74%",
      liquidPriceMonthly: "price_1m-3y_basic",
    });
    expect(pickPlan(picked, byKey("3y_complete"))).toMatchObject({ planName: "3-year Complete plan", priceTotal: "$165.03", percent: "73%" });
  });

  it("keeps the typed prices when the block gets them from the pricing API", () => {
    const p23 = parseDealBlock("Catalog_retention_p23", new Map([["Catalog_retention_p23", P23]])).plans;
    const typed = { ...deal, priceMonthly: "$4.09", priceTotal: "$98.16", percent: "20%" };
    expect(pickPlan(typed, p23.find((p) => p.key === "2y_basic")!)).toMatchObject({
      planName: "2-year Basic plan",
      priceMonthly: "$4.09",
      priceTotal: "$98.16",
      percent: "20%",
    });
  });
});
