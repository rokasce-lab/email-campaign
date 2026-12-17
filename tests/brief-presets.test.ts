import { describe, expect, it } from "vitest";
import {
  axesForField,
  briefCompleteness,
  briefPayload,
  touchpointsFor,
  type BriefPayload,
} from "@/lib/schemas/brief";
import {
  addPeriodBlock,
  addSend,
  applyRowRules,
  manualRowsOf,
  materialiseLegacy,
  parseTiming,
  patchAxisValue,
  patchSend,
  rowId,
  setCopyOnVisualNeeded,
  setLandingPage,
  togglePreset,
} from "@/lib/brief-builder";
import { expectedCells } from "@/server/copy/expected-cells";
import { earlyRenewalBrief } from "@/server/db/examples/early-renewal";

/**
 * The presets must reproduce the three real campaigns. If ticking "Verticals
 * A/B" and "Price shown / DP" does not give the copywriters the 34 cells the
 * finished Early Renewal document contains, the cards are decoration.
 */
const byBlock = (b: BriefPayload) =>
  expectedCells(b).reduce<Record<string, number>>((acc, c) => {
    acc[c.block] = (acc[c.block] ?? 0) + 1;
    return acc;
  }, {});

const rowAxes = (b: BriefPayload, tpKey: string, kind: string, row: Parameters<typeof axesForField>[3]) => {
  const tp = touchpointsFor(b).find((t) => t.key === tpKey)!;
  const block = tp.blocks.find((bl) => bl.kind === kind)!;
  return axesForField(b, tp, block, row);
};

describe("Early Renewal through the builder", () => {
  const b = earlyRenewalBrief();

  it("asks for the 34 cells the finished document contains", () => {
    expect(expectedCells(b)).toHaveLength(34);
    expect(byBlock(b)).toEqual({ email: 16, push: 8, modal: 4, content_card: 2, slide_up: 4 });
  });

  it("splits subject, pre-header and header on the vertical only, the body on both", () => {
    expect(rowAxes(b, "er1", "email", "subject")).toEqual(["vertical"]);
    expect(rowAxes(b, "er1", "email", "preheader")).toEqual(["vertical"]);
    expect(rowAxes(b, "er1", "email", "header")).toEqual(["vertical"]);
    expect(rowAxes(b, "er1", "email", "emailBody")).toEqual(["vertical", "pricing"]);
    expect(rowAxes(b, "er1", "push", "title")).toEqual(["vertical"]);
    expect(rowAxes(b, "er1", "modal", "body")).toEqual(["vertical"]);
  });

  it("carries the day counts per send and per vertical, parsed from the timing", () => {
    expect(touchpointsFor(b).map((t) => t.factOverrides.map((o) => o.daysBefore))).toEqual([
      [24, 43],
      [19, 38],
      [14, 33],
      [10, 28],
    ]);
  });

  it("strikes copy on visual off and keeps the per-vertical prices", () => {
    const email = touchpointsFor(b)[0].blocks.find((bl) => bl.kind === "email")!;
    expect(email.fields.copyOnVisual).toEqual({ value: "", axes: null, needed: false });
    expect(email.fields.emailBody).toBeUndefined(); // equals the scope — nothing stored
    expect(b.axes[0].values.map((v) => v.facts.priceMonthly)).toEqual(["$4.89/month", "$4.77/month"]);
    expect(b.axes.map((a) => a.preset)).toEqual(["verticals", "pricing"]);
  });

  it("is complete and re-parses to the same bytes", () => {
    expect(briefCompleteness(b)).toEqual([]);
    expect(briefPayload.parse(b)).toEqual(b);
  });
});

describe("HeyPolo through the builder", () => {
  let b = briefPayload.parse({
    campaignName: "HeyPolo x-sell campaign",
    promotedAction: "Get a HeyPolo subscription",
    mainTg: "±1-2M NordVPN users",
    valueForTg: "Family safety without surveillance",
    mainMessage: "A/B test two angles.",
    templateKey: "standard-with-image",
    facts: { productName: "HeyPolo", priceMonthly: "$0.99/month", priceTotal: "$11.88", couponCode: "NORDVIP" },
  });
  b = setLandingPage(b, "https://heypolo.com/campaigns/privacy");
  b = togglePreset(b, "angles", true);
  b = patchAxisValue(b, "angle", "a", { mainTopic: "Anti-Surveillance / Privacy-First Angle", copyOnVisual: "The smarter family safety app" });
  b = patchAxisValue(b, "angle", "b", { mainTopic: "Peace of Mind / Frictionless Safety Angle", copyOnVisual: "Peace of mind for the whole family" });
  b = togglePreset(b, "sequence", true);
  b = addSend(b, { key: "t1", name: "Email", channels: ["email", "modal"] });
  b = setCopyOnVisualNeeded(b, "t1", true);

  it("escalates subject and header across the reminders but writes one body per angle", () => {
    expect(rowAxes(b, "t1", "email", "subject")).toEqual(["angle", "sequence"]);
    expect(rowAxes(b, "t1", "email", "header")).toEqual(["angle", "sequence"]);
    expect(rowAxes(b, "t1", "email", "emailBody")).toEqual(["angle"]);
    expect(rowAxes(b, "t1", "email", "copyOnVisual")).toEqual(["angle"]);
    expect(rowAxes(b, "t1", "modal", "title")).toEqual(["angle", "sequence"]);
  });

  it("gives the email block six cells: two angles by three sends", () => {
    expect(byBlock(b).email).toBe(6);
    expect(b.axes.find((a) => a.preset === "sequence")!.values.map((v) => v.escalationIndex)).toEqual([0, 1, 2]);
  });
});

describe("Upgrade through the builder", () => {
  let b = briefPayload.parse({
    campaignName: "26Q3 Retention flow / Upgrade period",
    promotedAction: "Upgrade to Complete",
    mainTg: "Retention flow users",
    valueForTg: "Every feature added this year",
    mainMessage: "Two emails for the Upgrade period (+ DP versions).",
    templateKey: "standard-no-image",
    facts: { priceMonthly: "$4.09/month", priceTotal: "$98.16" },
  });
  b = setLandingPage(b, "https://my.nordaccount.com/plans/");
  b = togglePreset(b, "pricing", true);
  b = addSend(b, { name: "Trust & continuous improvement angle", channels: ["email", "push", "modal", "slide_up"] });
  b = addSend(b, { name: "More than a VPN product value angle", channels: ["email", "push", "modal", "slide_up"] });
  b = addPeriodBlock(b);

  it("keys the sends from their names and the period block outside the flow", () => {
    const tps = touchpointsFor(b);
    expect(tps.map((t) => t.key)).toEqual([
      "trust_continuous_improvement_ang",
      "more_than_a_vpn_product_value_an",
      "for_the_whole_period",
    ]);
    expect(tps[2].scope).toBe("period");
    expect(tps[2].escalationIndex).toBeNull();
    expect(tps[2].blocks.map((bl) => bl.kind)).toEqual(["content_card"]);
  });

  it("prices only the email body; notifications are single-valued", () => {
    const key = touchpointsFor(b)[0].key;
    expect(rowAxes(b, key, "email", "emailBody")).toEqual(["pricing"]);
    expect(rowAxes(b, key, "email", "subject")).toEqual([]);
    expect(rowAxes(b, key, "push", "title")).toEqual([]);
    expect(byBlock(b)).toEqual({ email: 4, push: 2, modal: 2, slide_up: 2, content_card: 1 });
  });
});

describe("row rules", () => {
  it("store nothing when the presets agree with the default", () => {
    let b = briefPayload.parse({ campaignName: "x" });
    b = togglePreset(b, "verticals", true);
    b = addSend(b, { name: "One", channels: ["email", "push"] });
    for (const block of touchpointsFor(b)[0].blocks) expect(block.fields).toEqual({});
  });

  it("keep a row set by hand when presets are re-applied", () => {
    let b = briefPayload.parse({ campaignName: "x" });
    b = togglePreset(b, "verticals", true);
    b = togglePreset(b, "pricing", true);
    b = addSend(b, { key: "s1", name: "One", channels: ["email"] });
    // By hand: the subject also varies by pricing.
    b = patchSend(b, "s1", {
      blocks: b.touchpoints[0].blocks.map((bl) => ({
        ...bl,
        fields: { ...bl.fields, subject: { value: "", axes: ["vertical", "pricing"], needed: true } },
      })),
    });
    const manual = manualRowsOf(b);
    expect(manual).toEqual(new Set([rowId("s1", "email", "subject")]));
    const reapplied = applyRowRules(b, manual);
    expect(rowAxes(reapplied, "s1", "email", "subject")).toEqual(["vertical", "pricing"]);
    expect(rowAxes(applyRowRules(b), "s1", "email", "subject")).toEqual(["vertical"]);
  });

  it("removing a preset drops every reference to its axis", () => {
    let b = earlyRenewalBrief();
    b = togglePreset(b, "verticals", false);
    expect(b.axes.map((a) => a.key)).toEqual(["pricing"]);
    for (const tp of b.touchpoints) {
      expect(tp.factOverrides.every((o) => !("vertical" in o.axisValues))).toBe(true);
      for (const bl of tp.blocks)
        for (const f of Object.values(bl.fields)) expect(f?.axes ?? []).not.toContain("vertical");
    }
    // Day counts fall back to a single count per send once there is no pair axis.
    expect(b.touchpoints[0].factOverrides.map((o) => o.daysBefore)).toEqual([24]);
  });
});

describe("timing", () => {
  const axes = earlyRenewalBrief().axes;
  it("reads a pair as one count per value of the two-value axis", () => {
    expect(parseTiming("24/43 days before expiration", axes)).toEqual([
      { axisValues: { vertical: "a" }, daysBefore: 24 },
      { axisValues: { vertical: "b" }, daysBefore: 43 },
    ]);
  });
  it("reads a single count for every cell, and nothing from prose", () => {
    expect(parseTiming("5 days before", axes)).toEqual([{ axisValues: {}, daysBefore: 5 }]);
    expect(parseTiming("Tuesday morning", axes)).toEqual([]);
  });
});

describe("legacy briefs", () => {
  it("open as one send with no variants when nothing has been written", () => {
    const fresh = materialiseLegacy(briefPayload.parse({ campaignName: "New" }), false);
    expect(fresh.axes).toEqual([]);
    expect(fresh.touchpoints).toHaveLength(1);
    expect(fresh.touchpoints[0].name).toBe("New");
    expect(fresh.touchpoints[0].blocks.map((b) => b.kind)).toEqual(["email"]);
  });

  it("keep the shim's keys when copy is already filed under them", () => {
    const legacy = briefPayload.parse({
      campaignName: "Old",
      matrix: { channels: ["email"], variants: ["A", "B"], sequences: ["main"] },
    });
    const opened = materialiseLegacy(legacy, true);
    expect(opened.axes.map((a) => a.key)).toEqual(["variant", "sequence"]);
    expect(opened.axes.every((a) => a.preset === "custom")).toBe(true);
    expect(opened.touchpoints[0].key).toBe("t1");
  });
});
