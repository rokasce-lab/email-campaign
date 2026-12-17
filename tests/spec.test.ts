import { describe, expect, it } from "vitest";
import { campaignSpec, blankSpec, NO_BADGE } from "@/lib/spec/schema";
import { emailBadgeOf } from "@/lib/spec/badge";
import { fullSpec } from "./spec-fixtures";
import { checkCampaignName, detailsGaps, sendsFor } from "@/lib/spec/rules";
import { namingRules } from "@/lib/rules/team-rules";
import { visualsGaps } from "@/lib/spec/visuals";
import { specToBrief } from "@/lib/spec/to-brief";
import { briefPayload, briefGaps, quotableValues } from "@/lib/schemas/brief";
import { factsFor } from "@/server/guardrails/facts-for";
import { expectedCells } from "@/server/copy/expected-cells";

describe("campaign spec shape", () => {
  it("parses an empty object into a blank draft", () => {
    const spec = campaignSpec.parse({});
    expect(spec.details.channels).toEqual([]);
    expect(spec.details.sender).toEqual({ choice: "", other: "" });
    expect(spec.schemaVersion).toBe(1);
  });

  it("prefills only the link variable on a new spec, leaving the prices to the plan picker", () => {
    expect(blankSpec().details.deal).toMatchObject({ liquidPriceMonthly: "", liquidPriceTotal: "", liquidLink: "link_currency" });
    const saved = campaignSpec.parse({ details: { deal: { priceTotal: "$74.16" } } });
    expect(saved.details.deal.liquidPriceTotal).toBe("");
  });

  it("reads a stored \"None\" badge as No badge, and on the other optional picks as no pick", () => {
    const stored = JSON.parse(JSON.stringify(fullSpec()));
    stored.details.emailTemplate.badge = { choice: "none", other: "" };
    stored.details.disclaimer = { choice: "none", other: "" };
    stored.details.offerDuration = { choice: "none", other: "" };
    const spec = campaignSpec.parse(stored);
    // The badge's "None" is the explicit No badge, so the product's default badge is not used in its place.
    expect(spec.details.emailTemplate.badge).toEqual({ choice: "none", other: "" });
    expect(emailBadgeOf(spec)).toBe(NO_BADGE);
    expect(spec.details.disclaimer).toEqual({ choice: "", other: "" });
    expect(spec.details.offerDuration).toEqual({ choice: "", other: "" });
    expect(detailsGaps(spec, null, "nordvpn")).toEqual([]);
    expect(sendsFor(spec).kind).toBe("main_only");
    const brief = specToBrief(spec);
    expect(brief.contextForAi).not.toMatch(/Badge|Disclaimer|None/);
    expect(brief.facts.offerWindowDays).toEqual([]);
  });

  it("keeps a draft with an unfinished Jira key", () => {
    expect(campaignSpec.parse({ details: { jiraKey: " rt " } }).details.jiraKey).toBe("rt");
  });
});

describe("an image placement the team retired", () => {
  it("reads a saved smaller image as the standard one", () => {
    const stored = JSON.parse(JSON.stringify(fullSpec({ emailTemplate: { text: "bullets", image: "standard", imageLocation: "", badge: { choice: "", other: "" }, templateNote: "", otherTemplate: null } })));
    stored.details.emailTemplate.image = "smaller";
    expect(campaignSpec.parse(stored).details.emailTemplate.image).toBe("standard");
  });
});

describe("sends", () => {
  const withDuration = (choice: string, other = "") =>
    fullSpec({ offerDuration: { choice: choice as never, other } });

  it("5 days is Main plus two reminders", () => {
    const plan = sendsFor(withDuration("five_days"));
    expect(plan.kind === "fixed" && plan.sends.map((s) => s.name)).toEqual([
      "Main",
      "Reminder 1",
      "Reminder 2",
    ]);
  });

  it("3 days is Main plus one reminder", () => {
    const plan = sendsFor(withDuration("three_days"));
    expect(plan.kind === "fixed" && plan.sends.map((s) => s.name)).toEqual(["Main", "Reminder"]);
  });

  it("anything else is the Main email alone, and the AI is told so", () => {
    for (const spec of [withDuration("other", "7 days"), withDuration(""), blankSpec()]) {
      expect(sendsFor(spec).sends.map((x) => x.key)).toEqual(["main"]);
    }
    const plan = sendsFor(withDuration("other", "7 days"));
    expect(plan.kind === "main_only" && plan.note).toBe(
      "Offer duration: 7 days. Only the Main email is written; there are no reminders.",
    );
  });

  it("a DP text doubles the email cells of every send", () => {
    const plain = expectedCells(specToBrief(fullSpec()));
    const dp = expectedCells(
      specToBrief(fullSpec({ deal: { ...fullSpec().details.deal, dpText: "Special deal on a 2-year plan" } })),
    );
    expect(plain).toHaveLength(3);
    expect(dp).toHaveLength(6);
    expect(new Set(dp.map((c) => c.variantKey)).size).toBe(2);
  });
});

describe("campaign name", () => {
  const naming = namingRules.parse({
    parts: [
      { label: "Product name", kind: "oneOf", values: ["V", "P"], optional: false, scope: "campaign" },
      { label: "Campaign type", kind: "words", optional: false, scope: "campaign" },
      { label: "Year and Q", kind: "yearQuarter", optional: true, scope: "campaign" },
      { label: "Deal", kind: "deal", optional: false, scope: "campaign" },
      { label: "Extra details", kind: "send", optional: false, scope: "email" },
    ],
    examples: ["V-Retention-25Q4-2y64-Main"],
  });

  it("refuses only spaces until the team's naming rules are imported", () => {
    expect(checkCampaignName("Renewal_EarlyRenewal_LT", null)).toEqual([]);
    expect(checkCampaignName("early renewal", null).map((i) => i.code)).toEqual(["has_space"]);
  });

  it("refuses a very long name before checking it against the rules", () => {
    expect(checkCampaignName(`V-${"a".repeat(200)}-2y64`, naming).map((i) => i.code)).toEqual(["too_long"]);
  });

  it("warns, without blocking, when a name breaks the imported rules, and shows the page's example cut to the campaign part", () => {
    expect(checkCampaignName("V-Retention-25Q4-2y64", naming)).toEqual([]);
    expect(checkCampaignName("V_Retention_25Q4_2y64", naming)).toEqual([]);
    expect(checkCampaignName("X-Retention-2y64", naming)).toEqual([
      {
        code: "naming_rules",
        level: "rule",
        message: "Doesn't follow the naming rules: Product name (V/P) - Campaign type - Year and Q, optional - Deal. For example V-Retention-25Q4-2y64.",
      },
    ]);
  });
});

describe("gaps", () => {
  const REQUIRED = [
    "details.jiraKey",
    "details.campaignName",
    "details.promotedAction",
    "details.mainTg",
    "details.mainTopic",
    "details.emailTemplate.text",
    "details.emailTemplate.image",
    "details.otherElements",
    "details.messageType",
    "details.sender",
    "details.contentBlock.footer",
  ];

  it("a blank spec lists every required field", () => {
    expect(detailsGaps(blankSpec(), null, "nordvpn").map((g) => g.path).sort()).toEqual([...REQUIRED].sort());
  });

  it("a full spec has none", () => {
    expect(detailsGaps(fullSpec(), null, "nordvpn")).toEqual([]);
  });

  it("flags a malformed Jira key and a bad campaign name", () => {
    const paths = detailsGaps(fullSpec({ jiraKey: "rt-1", campaignName: "A B" }), null, "nordvpn").map((g) => g.path);
    expect(paths).toEqual(["details.jiraKey", "details.campaignName"]);
  });

  it("flags 'other' without text, each in its own step", () => {
    const spec = fullSpec({ sender: { choice: "other", other: " " } });
    spec.visuals.email = { requirement: { choice: "other", other: "" }, description: "", references: [] };
    expect(detailsGaps(spec, null, "nordvpn").map((g) => g.path)).toEqual(["details.sender"]);
    expect(visualsGaps(spec).map((g) => g.path)).toEqual(["visuals.email.requirement"]);
  });

  it("never holds the sign-off for an empty Braze variable", () => {
    const deal = fullSpec().details.deal;
    const spec = fullSpec({ deal: { ...deal, liquidPriceMonthly: "", liquidPriceTotal: "", liquidLink: "" } });
    expect(detailsGaps(spec, null, "nordvpn")).toEqual([]);
  });

  it("asks for a visual requirement only where something reads it (the email)", () => {
    const spec = fullSpec({ channels: ["email", "modal", "push", "slide_up", "content_card"] });
    expect(visualsGaps(spec)).toEqual([]);
    expect(detailsGaps(spec, null, "nordvpn")).toEqual([]);
  });

  it("leaves the visuals out of the details sign-off", () => {
    const spec = fullSpec();
    spec.visuals = {};
    expect(detailsGaps(spec, null, "nordvpn")).toEqual([]);
    expect(visualsGaps(spec).map((g) => g.path)).toEqual(["visuals.email.requirement"]);
  });
});

describe("specToBrief", () => {
  it("produces a brief the existing contract accepts, with the deal prices as facts", () => {
    const brief = specToBrief(fullSpec());
    expect(briefPayload.parse(brief)).toEqual(brief);
    const cell = expectedCells(brief)[0]!;
    const facts = factsFor(brief, cell);
    expect(facts.priceMonthly).toBe("$3.09");
    expect(facts.priceTotal).toBe("$74.16");
    expect(facts.offerWindowDays).toEqual([5]);
    expect(quotableValues(facts)).toContain("NORDVIP");
  });

  it("maps the header and keeps non-deal text out of the facts", () => {
    const brief = specToBrief(fullSpec({ sender: { choice: "other", other: "NordLocker" } }));
    expect(brief).toMatchObject({
      campaignName: "Renewal_EarlyRenewal_LT",
      sender: "NordLocker",
      kind: "marketing",
      mainMessage: "Early renewal discount",
      templateKey: "plain+standard",
    });
    expect(brief.contextForAi).toContain("A/B test on subject");
    expect(JSON.stringify(brief.facts)).not.toContain("A/B test");
  });

  it.each(["currency", "x_sell", "subscription_time"] as const)(
    "passes the %s note to the AI as context and invents no disclaimer wording",
    (choice) => {
      const brief = specToBrief(fullSpec({ disclaimer: { choice, other: "" } }));
      expect(brief.contextForAi).toMatch(/^Disclaimer \/ note: .+$/m);
      expect(brief.facts.disclaimerIds).toEqual([]);
      expect(brief.touchpoints.every((t) => t.disclaimerId === null)).toBe(true);
    },
  );

  /** A spec saved before text style and image were two choices. */
  const savedWithSinglePick = (choice: string, other = "") =>
    fullSpec({ emailTemplate: { template: { choice, other }, imageLocation: "", badge: { choice: "", other: "" } } } as never);

  it.each([
    ["standard_with_image", "plain", "standard", "plain+standard"],
    ["standard_no_image", "plain", "none", "plain+none"],
    ["standard_bullets", "bullets", "none", "bullets+none"],
    ["spot_image", "plain", "spot_right", "plain+spot_right"],
    ["other", "plain", "standard", "plain+standard"],
  ])("reads an old %s pick as %s text with %s image, built as %s", (choice, text, image, key) => {
    const spec = savedWithSinglePick(choice);
    expect(spec.details.emailTemplate).toMatchObject({ text, image });
    expect(spec.details.emailTemplate).not.toHaveProperty("template");
    expect(specToBrief(spec).templateKey).toBe(key);
  });

  it("keeps an old Other template's words for the AI", () => {
    const spec = savedWithSinglePick("other", "Two-column promo");
    expect(spec.details.emailTemplate.templateNote).toBe("Two-column promo");
    expect(specToBrief(spec).contextForAi).toContain("Template, as the requester described it: Two-column promo");
  });

  it("asks for both choices", () => {
    const gaps = detailsGaps(fullSpec({ emailTemplate: { text: "bullets", image: "", imageLocation: "", badge: { choice: "", other: "" }, templateNote: "", otherTemplate: null } }), null, "nordvpn");
    expect(gaps.map((g) => g.path)).toContain("details.emailTemplate.image");
    expect(gaps.map((g) => g.path)).not.toContain("details.emailTemplate.text");
  });

  it("keeps the content block names away from the AI: assembly places them, the copy never quotes them", () => {
    const brief = JSON.stringify(specToBrief(fullSpec()));
    expect(brief).not.toContain("Offer_ends_in_5_days");
    expect(brief).not.toContain("Footer_retention_LT");
  });

  it("is the only gap-source the spec itself cannot fill", () => {
    const labels = briefGaps(specToBrief(fullSpec())).map((g) => g.label);
    expect(labels).toEqual(["Value for the target group"]);
  });

  it("emits one main send for any other duration, and tells the AI", () => {
    const brief = specToBrief(fullSpec({ offerDuration: { choice: "other", other: "7 days" } }));
    expect(brief.touchpoints.map((t) => t.key)).toEqual(["main"]);
    expect(brief.contextForAi).toContain("Only the Main email is written");
    expect(brief.facts.offerWindowDays).toEqual([]);
  });

  it("carries the DP wording to the DP variant", () => {
    const base = fullSpec();
    const brief = specToBrief(
      fullSpec({ deal: { ...base.details.deal, dpText: "Special deal on a 2-year plan" } }),
    );
    const dp = brief.axes[0]!.values.find((v) => v.key === "dp")!;
    expect(dp.instruction).toContain("Special deal on a 2-year plan");
    expect(brief.facts.extra).toContainEqual({ label: "DP text", value: "Special deal on a 2-year plan" });
  });

  it("maps templates and tolerates an unusable CTA URL", () => {
    expect(
      specToBrief(fullSpec({ emailTemplate: { text: "icons", image: "spot_left", imageLocation: "", badge: { choice: "", other: "" }, templateNote: "", otherTemplate: null } })).templateKey,
    ).toBe("icons+spot_left");
    expect(specToBrief(fullSpec({ ctaUrl: "not a url" })).facts.urls).toEqual([]);
  });
});
