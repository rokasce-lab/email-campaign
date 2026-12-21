import { describe, expect, it } from "vitest";
import { canvasInstruction, canvasPlan, stepsInOrder, type CanvasPlan, type CanvasPlanInput } from "@/lib/canvas-instruction";
import { axesFor, briefPayload, touchpointsFor } from "@/lib/schemas/brief";
import { encodeVariantKey, variantTuples } from "@/lib/schemas/variant-key";
import { OFFER_DAYS } from "@/lib/spec/rules";
import { campaignSpec } from "@/lib/spec/schema";
import { specToBrief } from "@/lib/spec/to-brief";
import { templateNameFor } from "@/server/braze/upload";
import { DEMO_CAMPAIGNS, WALKTHROUGH } from "@/server/db/demo/campaigns";

/**
 * The instruction Braze's assistant gets, from the demo campaigns' own
 * details. Pure: no database, no Braze. The snapshots are the text as sent,
 * so a change to it shows in review.
 */

/** The plan input the upload would give for a demo campaign: one template per send and variant, named as the upload names them. */
function inputFor(details: (typeof DEMO_CAMPAIGNS)[number]["details"], quarterTag: string): CanvasPlanInput {
  const spec = campaignSpec.parse({ details });
  const brief = specToBrief(spec);
  const axes = axesFor(brief);
  const emails = touchpointsFor(brief).flatMap((t) =>
    variantTuples(axes).map((tuple) => {
      const variantKey = encodeVariantKey(tuple);
      return { touchpointKey: t.key, variantKey, templateName: templateNameFor(details.campaignName, t.name, axes, variantKey) };
    }),
  );
  return {
    workspace: "Braze UAT",
    canvasName: details.campaignName,
    tags: ["NordVPN", quarterTag],
    audience: brief.mainTg,
    offerDays: OFFER_DAYS[spec.details.offerDuration.choice] ?? null,
    brief,
    emails,
    appCopy: null,
  };
}

const planOf = (input: CanvasPlanInput): CanvasPlan => {
  const plan = canvasPlan(input);
  if ("missing" in plan) throw new Error(plan.missing.join("; "));
  return plan;
};

const demos = [...DEMO_CAMPAIGNS, WALKTHROUGH].map((c) => ({ name: c.details.campaignName, c }));

describe("the instruction for each demo campaign", () => {
  for (const { name, c } of demos)
    it(name, () => {
      const text = canvasInstruction(planOf(inputFor(c.details, c.quarterTag)));
      expect(text).toMatchSnapshot();
      // The same campaign always gives the same text.
      expect(canvasInstruction(planOf(inputFor(c.details, c.quarterTag)))).toBe(text);
    });
});

describe("what the instruction never carries", () => {
  for (const c of DEMO_CAMPAIGNS)
    it(`${c.details.campaignName}: no copy, HTML, price, link or disclaimer`, () => {
      const text = canvasInstruction(planOf(inputFor(c.details, c.quarterTag)));
      const deal = c.details.deal ?? {};
      const copy = Object.values(c.copy).flatMap(({ main, dp }) =>
        [main, ...(dp ? [dp] : [])].flatMap((e) => [...e.subjects, e.preheader, e.header, e.opening, ...e.paragraphs, e.offerLine, e.closing, e.cta]),
      );
      for (const words of [...copy, deal.priceMonthly, deal.priceTotal, deal.dpText, deal.couponCode, c.details.ctaUrl].filter((s): s is string => Boolean(s && s.trim())))
        expect(text).not.toContain(words);
      expect(text).not.toMatch(/https?:|<[a-z!/]|\$\d|disc-/i);
      expect(text).toContain("Save it as a draft only.");
      expect(text).toContain("Do not launch the Canvas");
      expect(text).toContain("Do not write, rewrite, translate, shorten or fill in any message content.");
    });
});

describe("the plan", () => {
  const brief = briefPayload.parse({
    campaignName: "V-Renewal-Verticals-26Q4",
    mainTg: "Long-term users\nwith auto-renewal off",
    axes: [
      { key: "vertical", label: "Vertical", preset: "verticals", values: [{ key: "a", label: "A", timing: "" }, { key: "b", label: "B", timing: "43 days before expiration" }] },
      { key: "pricing", label: "Pricing", preset: "pricing", values: [{ key: "main", label: "Main" }, { key: "dp", label: "DP" }] },
    ],
    touchpoints: [
      { key: "main", name: "Main", timing: "24 days before expiration", order: 0, blocks: [{ kind: "email" }, { kind: "push" }] },
      { key: "reminder_1", name: "Reminder 1", timing: "", order: 1, blocks: [{ kind: "email" }] },
      { key: "period_card", name: "Card for the whole period", scope: "period", order: 2, blocks: [{ kind: "content_card" }] },
    ],
  });
  const emails = ["main", "reminder_1"].flatMap((t) =>
    ["a", "b"].flatMap((v) =>
      ["main", "dp"].map((p) => ({ touchpointKey: t, variantKey: encodeVariantKey({ vertical: v, pricing: p }), templateName: `V-Renewal-Verticals-26Q4-${t}-${v.toUpperCase()}` })),
    ),
  );
  const input: CanvasPlanInput = {
    workspace: "Braze UAT",
    canvasName: "V-Renewal-Verticals-26Q4",
    tags: ["NordVPN", "", "26Q4", "NordVPN"],
    audience: brief.mainTg,
    offerDays: null,
    brief,
    emails,
    appCopy: {
      block: "V-Renewal-Verticals-26Q4_app_copy",
      variables: [
        { name: "cf_main_push_title_vertical_a", send: "Main", channel: "PUSH", variant: "A", label: "Title" },
        { name: "cf_main_push_body_vertical_a", send: "Main", channel: "PUSH", variant: "A", label: "Body" },
        { name: "cf_main_push_title_vertical_b", send: "Main", channel: "PUSH", variant: "B", label: "Title" },
        { name: "cf_period_ucp_banner_title", send: "Main", channel: "UCP BANNER", variant: "", label: "Title" },
      ],
    },
  };

  it("makes a variant of each value of an axis that varies the email, sharing entrants evenly, and pricing a branch", () => {
    const plan = planOf(input);
    expect(plan.variants.map((v) => [v.label, v.split, v.steps.map((s) => [s.send, s.timing, s.email])])).toEqual([
      ["A", 50, [["Main", "24 days before expiration", "V-Renewal-Verticals-26Q4-main-A"], ["Reminder 1", "", "V-Renewal-Verticals-26Q4-reminder_1-A"]]],
      ["B", 50, [["Main", "43 days before expiration", "V-Renewal-Verticals-26Q4-main-B"], ["Reminder 1", "43 days before expiration", "V-Renewal-Verticals-26Q4-reminder_1-B"]]],
    ]);
    expect(plan.tags).toEqual(["NordVPN", "26Q4"]);
    expect(plan.audience).toBe("Long-term users with auto-renewal off");
  });

  it("names each app message's variables from the uploaded block, and leaves out what Braze does not send", () => {
    const [a, b] = planOf(input).variants;
    expect(a.steps[0].app).toEqual([{ channel: "PUSH", fields: [{ label: "Title", variable: "cf_main_push_title_vertical_a" }, { label: "Body", variable: "cf_main_push_body_vertical_a" }] }]);
    expect(b.steps[0].app).toEqual([{ channel: "PUSH", fields: [{ label: "Title", variable: "cf_main_push_title_vertical_b" }] }]);
    expect(a.steps[1].app).toEqual([]);
  });

  it("puts a Delay step before every send but an untimed first one, and lists what a person sets in Braze", () => {
    const plan = planOf(input);
    expect(stepsInOrder(plan.variants[0]).map((s) => `${s.kind}:${s.name}`)).toEqual([
      "delay:Delay before Main",
      "message:Main",
      "delay:Delay before Reminder 1",
      "message:Reminder 1",
    ]);
    expect(plan.byHand).toEqual([
      'Set the entry audience and the entry schedule. The campaign targets: "Long-term users with auto-renewal off".',
      "Set the delay before Reminder 1: the details give no timing for it.",
      "Card for the whole period runs for the whole period and is not a step of this Canvas.",
      "Check the split: the details give none, so each variant was asked for an even share.",
    ]);
  });

  it("refuses to plan a send the upload did not cover", () => {
    expect(canvasPlan({ ...input, emails: emails.filter((e) => !(e.touchpointKey === "reminder_1" && e.variantKey.includes("vertical=b"))) })).toEqual({
      missing: ["Reminder 1 (B): no uploaded email"],
    });
  });

  it("writes the instruction for variants and app copy", () => {
    expect(canvasInstruction(planOf(input))).toMatchSnapshot();
  });

  it("restates the whole Canvas in a follow-up, after the differences", () => {
    const plan = planOf(input);
    const first = canvasInstruction(plan);
    const fix = canvasInstruction(plan, { canvasId: "c-123", differences: ['Variant "B" has no step sending the email "X" (Reminder 1).'] });
    expect(fix.split("\n").slice(0, 3)).toEqual([
      'Change the existing Canvas named "V-Renewal-Verticals-26Q4" (Canvas id c-123) in the Braze workspace "Braze UAT". It is a draft: keep it a draft.',
      "Make it match the description below exactly. A check of the Canvas against this description found these differences:",
      '- Variant "B" has no step sending the email "X" (Reminder 1).',
    ]);
    expect(fix.endsWith(first.slice(first.indexOf("\n\nRules for everything below:")))).toBe(true);
  });
});
