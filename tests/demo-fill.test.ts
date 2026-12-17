import { describe, expect, it } from "vitest";
import { SAMPLE_BRIEF, applyFill, copyPatch, fromPastedBrief } from "@/lib/spec/demo-fill";
import { DEFAULT_HUB, anglePatch, campaignNameFor, dealPatch, knowledgeHub, typePatch, typeSummary } from "@/lib/knowledge/hub";
import { checkCampaignName } from "@/lib/spec/rules";
import { detailsGaps } from "@/lib/spec/rules";
import { campaignDetails, campaignSpec } from "@/lib/spec/schema";

/** The demo's ways of filling Campaign details: each must leave a form the app accepts. */
const blank = campaignDetails.parse({});
const hub = DEFAULT_HUB;
const gapsOf = (details: typeof blank) => detailsGaps(campaignSpec.parse({ details }), null, "nordvpn").map((g) => g.path);

describe("demo fill modes", () => {
  it("every campaign type and deal is a valid patch of the form", () => {
    for (const t of hub.types) expect(() => campaignDetails.parse(applyFill(blank, typePatch(hub, t)).details), t.name).not.toThrow();
    for (const d of hub.deals) expect(applyFill(blank, dealPatch(d)).filled.length, d.name).toBeGreaterThan(3);
  });

  it("builds a campaign name that passes the naming rule, from the type, the quarter and the audience's code", () => {
    expect(hub.types.map((t) => campaignNameFor(hub, t, "27Q1"))).toEqual([
      "Renewal_EarlyRenewal-27Q1_LT",
      "Cancellation_SaveDeal-27Q1_LT",
      "Upgrade_Complete-27Q1_LT",
    ]);
    for (const t of hub.types) expect(checkCampaignName(campaignNameFor(hub, t, "27Q1"), null)).toEqual([]);
    expect(campaignNameFor(hub, hub.types[0], null)).toBe("Renewal_EarlyRenewal_LT");
    expect(campaignNameFor(hub, { ...hub.types[0], nameTopic: "Early renewal!" }, "27 Q1")).toBe("Renewal_Earlyrenewal-27Q1_LT");
    // No half-built names: without the audience's code there is nothing to offer.
    expect(campaignNameFor(hub, { ...hub.types[0], audienceId: "gone" }, "27Q1")).toBe("");
    expect(typePatch(hub, { ...hub.types[0], nameWorkflow: "" }, "27Q1").campaignName).toBeUndefined();
    expect(typePatch(hub, hub.types[0], "27Q1").campaignName).toBe("Renewal_EarlyRenewal-27Q1_LT");
  });

  it("a type brings its name, its audience, its deal and its blocks, leaving only the ticket and the topic", () => {
    for (const t of hub.types) {
      const typed = applyFill(blank, typePatch(hub, t)).details;
      expect(gapsOf(typed).sort(), t.name).toEqual(["details.jiraKey", "details.mainTopic"]);
    }
    const renewal = applyFill(blank, typePatch(hub, hub.types[0])).details;
    expect(renewal.mainTg).toBe(hub.audiences[0].description);
    expect(renewal.deal.priceMonthly).toBe("$3.39");
    // The real footer; no offer-duration block is named until the team names a real one.
    expect(renewal.contentBlock).toEqual({ offerDuration: "", footer: "V-footer-general-without-socials_LOC" });
    expect(typeSummary(hub, hub.types[0])).toBe("5-day deal · 2-year Basic · Long-term, no auto-payments · 1 channel");
  });

  it("a change in the hub reaches every type that points at it", () => {
    const edited = knowledgeHub.parse({
      ...hub,
      deals: hub.deals.map((d) => (d.id === "basic_2y" ? { ...d, priceMonthly: "$2.99" } : d)),
      blocks: { ...hub.blocks, five_days: "Offer_ends_in_5_days_v2" },
    });
    const renewal = applyFill(blank, typePatch(edited, edited.types[0])).details;
    expect(renewal.deal.priceMonthly).toBe("$2.99");
    expect(renewal.contentBlock.offerDuration).toBe("Offer_ends_in_5_days_v2");
  });

  it("a type whose deal or audience is gone still fills the rest", () => {
    const orphan = { ...hub.types[0], dealId: "gone", audienceId: "gone" };
    const patch = typePatch(hub, orphan);
    expect(patch.deal).toBeUndefined();
    expect(patch.mainTg).toBeUndefined();
    expect(patch.messageType).toBe("marketing");
  });

  it("names the fields a fill changed, and nothing when it changes nothing", () => {
    const first = applyFill(blank, { deal: { planName: "2-year Basic plan" }, messageType: "marketing" });
    expect(first.filled).toEqual(["Message type", "Plan name"]);
    expect(applyFill(first.details, { deal: { planName: "2-year Basic plan" }, messageType: "marketing" }).filled).toEqual([]);
  });

  it("copies a past campaign without its ticket or its name", () => {
    const past = { ...applyFill(blank, typePatch(hub, hub.types[1])).details, jiraKey: "RT-1", campaignName: "Old_Name_LT" };
    const mine = { ...blank, jiraKey: "RT-2", campaignName: "New_Name_LT" };
    const out = applyFill(mine, copyPatch(past)).details;
    expect([out.jiraKey, out.campaignName]).toEqual(["RT-2", "New_Name_LT"]);
    expect(out.mainTg).toBe(past.mainTg);
    expect(out.channels).toEqual(["email", "push"]);
  });

  it("reads the sample brief into a form with nothing left to fill", () => {
    const patch = fromPastedBrief(SAMPLE_BRIEF);
    expect(patch).toMatchObject({
      jiraKey: "RT-14402",
      campaignName: "Renewal_EarlyRenewal-27Q1_LT",
      promotedAction: "Renew early and get a 2-year plan at a special price",
      mainTg: "Long-term web users without auto-payments enabled",
      ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
      deal: { planName: "2-year Basic plan", priceMonthly: "$3.39", priceTotal: "$81.36", percent: "20%", contentBlockName: "Catalog_retention_p23" },
      offerDuration: { choice: "five_days" },
      channels: ["email", "push"],
      sender: { choice: "nordvpn" },
      messageType: "marketing",
    });
    expect(patch.mainTopic).toMatch(/^We want to thank loyal users/);
  });

  it("finds nothing in text that says nothing", () => {
    expect(fromPastedBrief("hello there")).toEqual({});
  });

  it("writes an angle's topic around the plan and the action already in the form", () => {
    const details = { ...blank, promotedAction: "Renew early: get a 2-year plan", deal: { ...blank.deal, planName: "2-year Basic plan" } };
    const patch = anglePatch(hub.angles[1], details);
    expect(patch.mainTopic).toBe("A limited-time deal on the 2-year Basic plan: renew early before it ends. Each email is more urgent than the last.");
    expect(anglePatch(hub.angles[0], blank).mainTopic).toContain("take the offer and get the plan");
    expect(anglePatch(hub.angles[2], details).mainTopic).toContain("ends with your plan. Renew early to keep");
  });
});
