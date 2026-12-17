import { describe, expect, it } from "vitest";
import { campaignSpec } from "@/lib/spec/schema";
import { hasDp, hasNoPricing } from "@/lib/spec/rules";
import { specToBrief } from "@/lib/spec/to-brief";
import { liquidPlanFor } from "@/server/templates/liquid";
import { fullSpec } from "./spec-fixtures";

const noPricing = (other = "Product news") => {
  const spec = fullSpec({ marketingType: { choice: "other", other } });
  spec.details.deal.dpText = "A special price for you";
  return spec;
};

describe("a Marketing email marked Other", () => {
  it("reads a spec saved before the pick existed as a deal", () => {
    const old = campaignSpec.parse({ details: { messageType: "marketing" } });
    expect(old.details.marketingType).toEqual({ choice: "", other: "" });
    expect(hasNoPricing(old)).toBe(false);
  });

  it("keeps Deal in the brief for a deal", () => {
    const brief = specToBrief(fullSpec({ marketingType: { choice: "deal", other: "" } }));
    expect(brief.facts.priceMonthly).toBe("$3.09");
    expect(brief.facts.couponCode).toBe("NORDVIP");
  });

  it("leaves every price, the DP wording and the content block out of the brief and the Liquid plan", () => {
    const spec = noPricing();
    const brief = specToBrief(spec);
    expect(hasNoPricing(spec)).toBe(true);
    expect(hasDp(spec)).toBe(false);
    expect(brief.facts).toMatchObject({ productName: "", priceMonthly: "", priceTotal: "", couponCode: "", extra: [] });
    expect(brief.contextForAi).toContain("Marketing email without pricing: Product news");
    const plan = liquidPlanFor(spec);
    expect([plan.prices, plan.include]).toEqual([[], ""]);
    // The CTA link variable is no price: it still gives the link its currency suffix.
    expect(plan.linkSuffix).toBe("{{link_currency}}");
  });

  it("keeps what was typed in Deal, so switching back brings it back", () => {
    expect(noPricing().details.deal.priceMonthly).toBe("$3.09");
  });
});
