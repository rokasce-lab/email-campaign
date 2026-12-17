import { describe, expect, it } from "vitest";
import { briefCompleteness, briefGaps, briefPayload } from "@/lib/schemas/brief";
import { earlyRenewalBrief } from "@/server/db/examples/early-renewal";

/** The gap list speaks the screen's language and points at the field. */
describe("briefGaps", () => {
  it("names the doc's rows and anchors each to its control", () => {
    const gaps = briefGaps(briefPayload.parse({}));
    const byId = Object.fromEntries(gaps.map((g) => [g.id, g]));
    expect(byId.mainTg.label).toBe("Target group");
    expect(byId.mainTg.anchor).toBe("field-mainTg");
    expect(byId.mainMessage.label).toBe("Main topic of an email");
    expect(byId.landing.label).toBe("Landing page (main link)");
    expect(byId.landing.anchor).toBe("field-landing");
    expect(gaps.map((g) => g.label)).not.toContain('A URL keyed "url_primary"');
  });

  it("asks for a price when a coupon is present, never the reverse", () => {
    const withCode = briefPayload.parse({ facts: { couponCode: "NORDVIP" } });
    expect(briefGaps(withCode).some((g) => g.id === "priceMonthly")).toBe(true);
    const priceOnly = briefPayload.parse({ facts: { priceMonthly: "$4.89/month" } });
    expect(briefGaps(priceOnly).some((g) => g.id === "priceMonthly")).toBe(false);
  });

  it("checks the template against the installed set when told what is installed", () => {
    const b = earlyRenewalBrief();
    expect(briefGaps(b, { knownTemplateKeys: ["plain+none"] })).toEqual([]);
    const gaps = briefGaps(b, { knownTemplateKeys: ["plain+standard"] });
    expect(gaps.length).toBe(4);
    expect(gaps[0].label).toMatch(/not installed/);
    expect(gaps[0].anchor).toBe("section-sends");
  });

  it("keeps briefCompleteness as the label list", () => {
    expect(briefCompleteness(earlyRenewalBrief())).toEqual([]);
    expect(briefCompleteness(briefPayload.parse({}))).toContain("Campaign name");
  });
});
