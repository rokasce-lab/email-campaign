import { describe, expect, it } from "vitest";
import { fullSpec } from "./spec-fixtures";
import { specToBrief } from "@/lib/spec/to-brief";
import { factsFor } from "@/server/guardrails/facts-for";
import { checkGrounding, checkOfferCompleteness } from "@/server/guardrails/grounding";
import { axesFor } from "@/lib/schemas/brief";

const spec = fullSpec();
spec.details.deal.dpText = "the 2-year Complete plan at a special price";
spec.details.deal.couponCode = "";
const brief = specToBrief(spec);
const pricingAxis = axesFor(brief).find((a) => a.preset === "pricing")!;
const facts = (pricing: "main" | "dp") =>
  factsFor(brief, { touchpointKey: "main", variantKey: `${pricingAxis.key}=${pricing}` });

describe("the DP version of a priced campaign", () => {
  it("is not asked to quote the price in its offer line", () => {
    const line = "Switch to the 2-year Complete plan at a special price.";
    expect(checkOfferCompleteness(line, facts("dp"), "body.offerLine")).toEqual([]);
    expect(checkOfferCompleteness(line, facts("main"), "body.offerLine")).not.toEqual([]);
  });

  it("may not quote the price at all, because DP users never see one", () => {
    const price = fullSpec().details.deal.priceMonthly;
    const findings = checkGrounding(`Only ${price} a month.`, facts("dp"), "body.offerLine");
    expect(findings.some((f) => f.level === "fail")).toBe(true);
    expect(checkGrounding(`Only ${price} a month.`, facts("main"), "body.offerLine")).toEqual([]);
  });
});
