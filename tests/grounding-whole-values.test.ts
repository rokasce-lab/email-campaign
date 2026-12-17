import { describe, expect, it } from "vitest";
import { briefFacts } from "@/lib/schemas/brief";
import { checkGrounding } from "@/server/guardrails/grounding";

const facts = briefFacts.parse({
  productName: "NordVPN",
  priceMonthly: "$3.39",
  priceTotal: "$81.36",
  couponCode: "SAVE65NOW",
  extra: [{ label: "Discount", value: "65% off" }],
  urls: [{ key: "deal_url", label: "Deal", url: "https://nordvpn.com/deal/2027-offer?ref=12345" }],
});
const flagged = (text: string) => checkGrounding(text, facts, "body").map((f) => f.span);

describe("the price check", () => {
  it("passes the brief's own values", () => {
    expect(flagged("Only $3.39 a month, $81.36 in total.")).toEqual([]);
    expect(flagged("Get 65% off with SAVE65NOW.")).toEqual([]);
    expect(flagged("That's $3.39.")).toEqual([]);
  });

  it("fails a value that only appears inside a longer fact", () => {
    expect(flagged("Just $3 a month")).toEqual(["$3"]);
    expect(flagged("Save 5% today")).toEqual(["5%"]);
    expect(flagged("Pay $81 once")).toEqual(["$81"]);
    expect(flagged("Get 6 extra months")).toEqual(["6"]);
    expect(flagged("20 percent of 202 users")).toEqual(["20", "202"]);
    expect(flagged("Use code SAVE65")).toEqual(["SAVE65"]);
  });

  it("never takes its values from the fact sheet's web addresses", () => {
    expect(flagged("Offer ends 2027")).toEqual(["2027"]);
    expect(flagged("Join 12345 others")).toEqual(["12345"]);
  });

  it("checks a bare number even when a price containing it is also in the copy", () => {
    expect(flagged("$3.39 a month for 3 devices")).toEqual(["3"]);
  });
});
