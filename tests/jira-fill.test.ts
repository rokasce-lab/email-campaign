import { describe, expect, it } from "vitest";
import { acceptExtraction, planJiraFill, type Extracted } from "@/lib/jira-fill";
import type { JiraSource } from "@/lib/jira-sources";
import { applyFill } from "@/lib/spec/demo-fill";
import { campaignDetails, type CampaignDetails } from "@/lib/spec/schema";

const blank = (): CampaignDetails => campaignDetails.parse({});
const withDetails = (patch: Record<string, unknown>) => campaignDetails.parse(patch);

const epic: JiraSource = {
  key: "RT-1",
  kind: "epic",
  summary: "26Q4 Call protection promo",
  status: "To Do",
  url: "https://x.atlassian.net/browse/RT-1",
  text: "Summary: 26Q4 Call protection promo\nMessage type: Promotions\nSender: NordVPN\nChannels: email and push\nPrice $3.66/mo,  $43.88 in total\nSave 20 % on the 2y plan\nTemplate: 5-day offer + 2 reminders",
};
const setup: JiraSource = {
  key: "RT-2",
  kind: "task",
  summary: "Setup flow",
  status: "Done",
  url: "https://x.atlassian.net/browse/RT-2",
  text: "Summary: Setup flow\nSender name: The NordVPN team\nComment (2026-11-04): Campaign activated, TA size: 109k",
};
const sources = [epic, setup];

const field = (path: string, value: string | string[], quote: string, source = "RT-1") => ({ path, value, quote, source });

describe("planning a fill from the epic", () => {
  it("fills empty fields and carries each quote", () => {
    const plan = planJiraFill(blank(), {
      fields: [field("deal.priceMonthly", "$3.66/mo", "$3.66/mo"), field("messageType", "marketing", "Message type: Promotions")],
      notes: [],
    } as Extracted);
    expect(plan.filled).toEqual([
      { label: "Monthly price", value: "$3.66/mo", quote: "$3.66/mo", source: "RT-1" },
      { label: "Message type", value: "marketing", quote: "Message type: Promotions", source: "RT-1" },
    ]);
    const { details } = applyFill(blank(), plan.patch);
    expect(details.deal.priceMonthly).toBe("$3.66/mo");
    expect(details.messageType).toBe("marketing");
  });

  it("reports a different value and leaves it alone", () => {
    const form = withDetails({ deal: { priceMonthly: "$4.10/mo" } });
    const plan = planJiraFill(form, { fields: [field("deal.priceMonthly", "$3.66/mo", "$3.66/mo")], notes: [] } as Extracted);
    expect(plan.patch).toEqual({});
    expect(plan.filled).toEqual([]);
    expect(plan.mismatches).toEqual([{ label: "Monthly price", current: "$4.10/mo", jira: "$3.66/mo", quote: "$3.66/mo", source: "RT-1" }]);
  });

  it("counts a differently written price as the same", () => {
    const form = withDetails({ deal: { priceMonthly: "3.66 USD per month", percent: "20%" } });
    const plan = planJiraFill(form, {
      fields: [field("deal.priceMonthly", "$3.66/mo", "$3.66/mo"), field("deal.percent", "20 %", "20 %")],
      notes: [],
    } as Extracted);
    expect(plan.same).toEqual(["Monthly price", "Percent"]);
    expect(plan.mismatches).toEqual([]);
  });

  it("compares text without case or spacing", () => {
    const form = withDetails({ promotedAction: "  call  Protection " });
    const plan = planJiraFill(form, { fields: [field("promotedAction", "Call protection", "Call protection promo")], notes: [] } as Extracted);
    expect(plan.same).toEqual(["Promoted action"]);
  });

  it("fills an empty sender and offer length, and flags a different sender", () => {
    const empty = planJiraFill(blank(), {
      fields: [field("sender", "nordvpn", "Sender: NordVPN"), field("offerDuration", "five_days", "5-day offer")],
      notes: [],
    } as Extracted);
    expect(applyFill(blank(), empty.patch).details.sender).toEqual({ choice: "nordvpn", other: "" });
    const other = planJiraFill(withDetails({ sender: { choice: "nordpass" } }), {
      fields: [field("sender", "nordvpn", "Sender: NordVPN")],
      notes: [],
    } as Extracted);
    expect(other.mismatches).toHaveLength(1);
  });

  it("keeps an unlisted sender as Other", () => {
    const plan = planJiraFill(blank(), { fields: [field("sender", "Surfshark", "Sender: Surfshark")], notes: [] } as Extracted);
    expect(applyFill(blank(), plan.patch).details.sender).toEqual({ choice: "other", other: "Surfshark" });
  });

  it("fills channels in the app's order, and compares them as a set", () => {
    const fillPlan = planJiraFill(blank(), { fields: [field("channels", ["push", "email"], "email and push")], notes: [] } as Extracted);
    expect(applyFill(blank(), fillPlan.patch).details.channels).toEqual(["email", "push"]);
    expect(fillPlan.filled[0].value).toBe("Push message, Email");
    const equal = planJiraFill(withDetails({ channels: ["email", "push"] }), { fields: [field("channels", ["push", "email"], "email and push")], notes: [] } as Extracted);
    expect(equal.same).toEqual(["Channels"]);
    const differs = planJiraFill(withDetails({ channels: ["email"] }), { fields: [field("channels", ["push", "email"], "email and push")], notes: [] } as Extracted);
    expect(differs.mismatches).toHaveLength(1);
  });

  it("merges several deal fields into one patch", () => {
    const plan = planJiraFill(blank(), {
      fields: [field("deal.priceMonthly", "$3.66/mo", "$3.66/mo"), field("deal.priceTotal", "$43.88", "$43.88")],
      notes: [],
    } as Extracted);
    const { details } = applyFill(blank(), plan.patch);
    expect([details.deal.priceMonthly, details.deal.priceTotal]).toEqual(["$3.66/mo", "$43.88"]);
  });
});

describe("accepting the AI's answer", () => {
  it("drops fields whose quote is in no ticket", () => {
    const out = acceptExtraction(
      { fields: [field("messageType", "marketing", "Message type: Promotions"), field("sender", "nordvpn", "Sender is NordVPN, said nobody")], notes: ["A/B test 2y74 vs 2y76"] },
      sources,
    );
    expect(out.fields.map((f) => f.path)).toEqual(["messageType"]);
    expect(out.notes).toEqual(["A/B test 2y74 vs 2y76"]);
  });

  it("drops a code the ticket only gives as an example", () => {
    const codes: JiraSource = { ...setup, key: "RT-3", text: "Code length: 20 characters, example → Rt26n4njicL4BNe12345\nCoupon code: SPRING25" };
    const out = acceptExtraction(
      { fields: [field("deal.couponCode", "Rt26n4njicL4BNe12345", "Code length: 20 characters, example → Rt26n4njicL4BNe12345", "RT-3")], notes: [] },
      [codes],
    );
    expect(out.fields).toEqual([]);
    const real = acceptExtraction({ fields: [field("deal.couponCode", "SPRING25", "Coupon code: SPRING25", "RT-3")], notes: [] }, [codes]);
    expect(real.fields.map((f) => f.value)).toEqual(["SPRING25"]);
  });

  it("finds a quote across different whitespace and case", () => {
    const out = acceptExtraction({ fields: [field("deal.priceTotal", "$43.88", "price $3.66/mo, $43.88 in   TOTAL")], notes: [] }, sources);
    expect(out.fields).toHaveLength(1);
  });

  it("drops values a field does not allow", () => {
    const out = acceptExtraction(
      {
        fields: [
          field("messageType", "newsletter", "Message type: Promotions"),
          field("channels", ["email", "carrier_pigeon"], "email and push"),
          field("channels", "email", "email and push"),
          field("nonsense", "x", "Sender: NordVPN"),
        ],
        notes: [],
      },
      sources,
    );
    expect(out.fields.map((f) => [f.path, f.value])).toEqual([["channels", ["email"]]]);
  });

  it("drops a price that its own quote does not contain", () => {
    const out = acceptExtraction({ fields: [field("deal.priceMonthly", "$2.99/mo", "$3.66/mo")], notes: [] }, sources);
    expect(out.fields).toEqual([]);
  });

  it("keeps the first answer for a field and survives garbage", () => {
    const out = acceptExtraction(
      { fields: [field("messageType", "marketing", "Promotions"), field("messageType", "transactional", "Promotions"), 7, null] },
      sources,
    );
    expect(out.fields.map((f) => f.value)).toEqual(["marketing"]);
    expect(acceptExtraction("nope", sources)).toEqual({ fields: [], notes: [] });
  });
});

describe("quotes and their tickets", () => {
  it("records the ticket a quote is in, and takes it from a task", () => {
    const out = acceptExtraction({ fields: [field("sender", "nordvpn", "Sender name: The NordVPN team", "RT-2")], notes: [] }, sources);
    expect(out.fields).toEqual([field("sender", "nordvpn", "Sender name: The NordVPN team", "RT-2")]);
  });

  it("checks the quote against the ticket it names, then falls back to the one it is really in", () => {
    const wrong = acceptExtraction({ fields: [field("sender", "nordvpn", "Sender name: The NordVPN team", "RT-1")], notes: [] }, sources);
    expect(wrong.fields[0].source).toBe("RT-2");
    const unknown = acceptExtraction({ fields: [field("messageType", "marketing", "Message type: Promotions", "RT-99")], notes: [] }, sources);
    expect(unknown.fields[0].source).toBe("RT-1");
    const missing = acceptExtraction({ fields: [{ path: "messageType", value: "marketing", quote: "Message type: Promotions" }], notes: [] }, sources);
    expect(missing.fields[0].source).toBe("RT-1");
  });

  it("still drops a quote that is in no ticket", () => {
    const out = acceptExtraction({ fields: [field("sender", "nordvpn", "Sender name: Someone else", "RT-2")], notes: [] }, sources);
    expect(out.fields).toEqual([]);
  });

  it("carries the source into the plan", () => {
    const plan = planJiraFill(blank(), { fields: [field("sender", "nordvpn", "Sender name: The NordVPN team", "RT-2")], notes: [] });
    expect(plan.filled[0].source).toBe("RT-2");
  });
});

describe("holding back what the form's rules turn down", () => {
  const extracted = {
    fields: [
      field("campaignName", "V-Campaign_DuoFamily_26Nov", "Canvas name V-Campaign_DuoFamily_26Nov", "RT-2"),
      field("sender", "nordvpn", "Sender name: The NordVPN team", "RT-2"),
    ],
    notes: [],
  } as Extracted;
  const namingRule = (path: string) => (path === "campaignName" ? "It doesn't follow the naming rules." : null);

  it("leaves a held field empty, lists it with its quote, and still fills the rest", () => {
    const plan = planJiraFill(blank(), extracted, namingRule);
    expect(applyFill(blank(), plan.patch).details.campaignName).toBe("");
    expect(plan.held).toEqual([
      { label: expect.any(String), value: "V-Campaign_DuoFamily_26Nov", quote: "Canvas name V-Campaign_DuoFamily_26Nov", source: "RT-2", reason: "It doesn't follow the naming rules." },
    ]);
    expect(plan.filled.map((f) => f.value)).toEqual(["nordvpn"]);
  });

  it("only holds back fills: a typed name that differs is still a mismatch", () => {
    const plan = planJiraFill(withDetails({ campaignName: "V-Referral-26Q4-November" }), extracted, namingRule);
    expect(plan.held).toEqual([]);
    expect(plan.mismatches.map((m) => m.jira)).toEqual(["V-Campaign_DuoFamily_26Nov"]);
  });
});
