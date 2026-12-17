import { namingRules } from "@/lib/rules/team-rules";
import { describe, expect, it } from "vitest";
import { detailsGaps, gapText } from "@/lib/spec/rules";
import { blankSpec } from "@/lib/spec/schema";
import { fullSpec } from "./spec-fixtures";

const NAMING = namingRules.parse({
  parts: [{ label: "Word", kind: "word", optional: false, scope: "campaign" }],
});

describe("the Still to fill lines", () => {
  it("name the campaign name field on a name limit, and leave out a name that only breaks the naming rules", () => {
    expect(detailsGaps(fullSpec({ campaignName: "Renewal Early" }), NAMING, "nordvpn").map(gapText)).toContain(
      "Campaign name: Leave out spaces; put a hyphen or an underscore between parts.",
    );
    expect(detailsGaps(fullSpec({ campaignName: "Renewal_Early_LT" }), NAMING, "nordvpn").filter((g) => g.path === "details.campaignName")).toEqual([]);
  });

  it("do not repeat a field name the message already starts with", () => {
    const gaps = detailsGaps(blankSpec(), null, "nordvpn");
    expect(gaps.map(gapText)).toContain("Jira ticket is required.");
    expect(gaps.map(gapText)).toContain("Sender is required.");
  });

  it("name the field for every kind of step 1 gap", () => {
    const spec = fullSpec({
      jiraKey: "oops",
      campaignName: "bad name",
      ctaUrl: "nordvpn.com",
      sender: { choice: "other", other: "" },
      disclaimer: { choice: "other", other: "" },
      deal: { ...fullSpec().details.deal, liquidPriceMonthly: "price_2y_standard", liquidPriceTotal: "price_2y_basic" },
    });
    const lines = [...detailsGaps(spec, NAMING, "nordvpn"), ...detailsGaps(blankSpec(), null, "nordvpn")].map(gapText);
    expect(lines).toContain("Jira ticket should look like RT-12345.");
    expect(lines).toContain("CTA URL must be a full address starting with https://, for example https://my.nordaccount.com/plans/?force_login=true");
    expect(lines.some((l) => l.startsWith("Monthly price variable: "))).toBe(true);
    expect(lines.some((l) => l.startsWith("Total price variable: Braze variables mix plans"))).toBe(true);
    expect(lines.some((l) => l.startsWith("Campaign name: "))).toBe(true);
  });

  it("leave a message alone when its field has no entry, as step 2's gaps name their channel", () => {
    expect(gapText({ path: "visuals.email.requirement", message: "Email: visual requirement is required." })).toBe(
      "Email: visual requirement is required.",
    );
  });
});
