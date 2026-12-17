/**
 * Can the brief model express the three real campaigns?
 *
 * Each fixture below is reconstructed from docs/source-extracts/brief-examples/.
 * If the model cannot hold these three shapes, it is the wrong model — this file
 * is the check that says so, rather than finding out during a campaign.
 *
 * The three differ in ways that matter:
 *   - Early Renewal  4 named touchpoints, two axes, per-vertical prices and
 *                    day counts, and subject/header coarser than the body
 *   - Upgrade        two angle-touchpoints plus a period-scoped content card
 *   - HeyPolo        a section-rendered axis, and the INVERSE per-field rule:
 *                    subject and header split on sequence, the body does not
 */
import { describe, expect, it } from "vitest";
import {
  briefPayload,
  touchpointsFor,
  axesFor,
  axisKeysFor,
  axesForField,
  axesForBlock,
  briefCompleteness,
  type BriefPayload,
} from "@/lib/schemas/brief";
import { variantTuples, encodeVariantKey } from "@/lib/schemas/variant-key";

const URLS = [{ key: "url_primary", url: "https://my.nordaccount.com/plans/", label: "" }];

/** Cells a block's grid needs, as canonical variant keys. */
function cellsFor(brief: BriefPayload, tpKey: string, kind: string): string[] {
  const tp = touchpointsFor(brief).find((t) => t.key === tpKey)!;
  const block = tp.blocks.find((b) => b.kind === kind)!;
  return variantTuples(axesFor(brief), axesForBlock(brief, tp, block)).map(
    encodeVariantKey,
  );
}

/* ------------------------------------------------- 26Q3 August Early Renewal */

const earlyRenewal = (): BriefPayload => {
  // subject / pre-header / header carry no pricing split; the body does.
  // Retention stated this in prose and the copywriter honoured it.
  const emailFields = {
    subject: { axes: ["vertical"] },
    preheader: { axes: ["vertical"] },
    header: { axes: ["vertical"] },
  };
  const tp = (
    key: string,
    n: number,
    timing: string,
    days: [number, number],
    extra: string[],
  ) => ({
    key,
    name: `Early renewal #${n}`,
    timing,
    order: n - 1,
    escalationIndex: n - 1,
    templateKey: "standard-no-image",
    urlRef: "url_primary",
    disclaimerId: "disc-subscription-time-adds-up",
    // Day counts vary by touchpoint AND vertical: A runs 24/19/14/10,
    // B runs 43/38/33/28.
    factOverrides: [
      { axisValues: { vertical: "a" }, daysBefore: days[0] },
      { axisValues: { vertical: "b" }, daysBefore: days[1] },
    ],
    blocks: [
      { kind: "email", fields: emailFields },
      { kind: "push", titleLimit: 28, bodyLimit: 38 },
      ...extra.map((kind) => ({ kind })),
    ],
  });

  return briefPayload.parse({
    campaignName: "26Q3 August Early Renewal Retention flow",
    promotedAction: "Your subscription ends in X days - renew early.",
    mainTg: "Users in retention flow: long-term WEB users without auto-payments enabled",
    valueForTg: "Renew early and keep protection at a loyalty price",
    mainMessage: "Please prepare 4 emails (8 variations) for the Early renewal period.",
    templateKey: "standard-no-image",
    facts: { urls: URLS },
    axes: [
      {
        key: "vertical",
        label: "Vertical",
        values: [
          {
            key: "a",
            label: "A",
            instruction: "Same 20% off as the Upgrade period — keep it subtle.",
            facts: { priceMonthly: "$4.89/month", priceTotal: "$117.36" },
          },
          {
            key: "b",
            label: "B",
            instruction: "22% off, the highest discount — loyalty pays off.",
            facts: { priceMonthly: "$4.77/month", priceTotal: "$114.48" },
          },
        ],
      },
      {
        key: "pricing",
        label: "Pricing",
        values: [
          { key: "main", label: "Main", instruction: "State starting at $X/month ($X in total)." },
          { key: "dp", label: "DP", instruction: "No price; say special deal on a 2-year plan." },
        ],
      },
    ],
    touchpoints: [
      tp("er1", 1, "24/43 days before expiration", [24, 43], ["modal", "content_card"]),
      tp("er2", 2, "19/38 days before expiration", [19, 38], ["slide_up"]),
      tp("er3", 3, "14/33 days before expiration", [14, 33], ["modal"]),
      tp("er4", 4, "10/28 days before expiration", [10, 28], ["slide_up"]),
    ],
  });
};

describe("Early Renewal", () => {
  const brief = earlyRenewal();

  it("holds four named touchpoints, in order, each with its timing", () => {
    const tps = touchpointsFor(brief);
    expect(tps).toHaveLength(4);
    expect(tps.map((t) => t.name)).toEqual([
      "Early renewal #1",
      "Early renewal #2",
      "Early renewal #3",
      "Early renewal #4",
    ]);
    expect(tps[0].timing).toBe("24/43 days before expiration");
  });

  it("crosses two independent axes", () => {
    expect(axisKeysFor(brief)).toEqual(["vertical", "pricing"]);
  });

  it("carries per-vertical prices, which is what grounding needs", () => {
    const [a, b] = axesFor(brief)[0].values;
    expect(a.facts.priceMonthly).toBe("$4.89/month");
    expect(b.facts.priceMonthly).toBe("$4.77/month");
  });

  it("carries the day count per touchpoint AND per vertical", () => {
    const days = touchpointsFor(brief).map((t) =>
      t.factOverrides.map((o) => o.daysBefore),
    );
    expect(days).toEqual([
      [24, 43],
      [19, 38],
      [14, 33],
      [10, 28],
    ]);
  });

  it("gives the email block four cells but the subject row only two", () => {
    expect(cellsFor(brief, "er1", "email")).toHaveLength(4);

    const tp = touchpointsFor(brief)[0];
    const email = tp.blocks.find((b) => b.kind === "email")!;
    expect(axesForField(brief, tp, email, "subject")).toEqual(["vertical"]);
    expect(axesForField(brief, tp, email, "emailBody")).toEqual([
      "vertical",
      "pricing",
    ]);
    // Two subject cells, four body cells: the subject fans out. That is how it
    // appears in the source document — once per vertical, not once per cell.
    expect(
      variantTuples(axesFor(brief), ["vertical"]).map(encodeVariantKey),
    ).toEqual(["vertical=a", "vertical=b"]);
  });

  it("varies which notification blocks each touchpoint carries", () => {
    expect(
      touchpointsFor(brief).map((t) => t.blocks.map((b) => b.kind)),
    ).toEqual([
      ["email", "push", "modal", "content_card"],
      ["email", "push", "slide_up"],
      ["email", "push", "modal"],
      ["email", "push", "slide_up"],
    ]);
  });

  it("is complete", () => {
    expect(briefCompleteness(brief)).toEqual([]);
  });
});

/* ------------------------------------------------------ Upgrade period */

const upgrade = (): BriefPayload =>
  briefPayload.parse({
    campaignName: "26Q3 Retention flow / Upgrade period",
    promotedAction: "Upgrade to a higher-tier plan (Complete)",
    mainTg: "Users in retention flow: long-term WEB users without auto-payments",
    valueForTg: "Get every feature added over the past year",
    mainMessage: "Please prepare 2 emails for the Upgrade period (+ DP versions).",
    templateKey: "standard-no-image",
    facts: {
      priceMonthly: "$4.09/month",
      priceTotal: "$98.16",
      urls: URLS,
    },
    axes: [
      {
        key: "pricing",
        label: "Pricing",
        values: [
          { key: "main", label: "Main" },
          { key: "dp", label: "DP" },
        ],
      },
    ],
    touchpoints: [
      {
        key: "up1",
        name: "Trust & continuous improvement angle",
        order: 0,
        templateKey: "standard-no-image",
        urlRef: "url_primary",
        blocks: [
          { kind: "email" },
          { kind: "push", titleLimit: 28, bodyLimit: 38 },
          { kind: "modal" },
          { kind: "slide_up" },
        ],
      },
      {
        key: "up2",
        name: '"More than a VPN" product value angle',
        order: 1,
        templateKey: "standard-no-image",
        urlRef: "url_primary",
        blocks: [
          { kind: "email" },
          { kind: "push", titleLimit: 28, bodyLimit: 38 },
          { kind: "modal" },
          { kind: "slide_up" },
        ],
      },
      {
        // "CONTENT CARD for the whole period" — outside the send flow.
        key: "period",
        name: "For the whole period",
        scope: "period",
        order: 2,
        urlRef: "url_primary",
        blocks: [{ kind: "content_card", label: "CONTENT CARD for the whole period" }],
      },
    ],
  });

describe("Upgrade period", () => {
  const brief = upgrade();

  it("holds two angle touchpoints plus a period-scoped content card", () => {
    const tps = touchpointsFor(brief);
    expect(tps).toHaveLength(3);
    expect(tps.filter((t) => t.scope === "touchpoint")).toHaveLength(2);
    const period = tps.find((t) => t.scope === "period")!;
    expect(period.blocks.map((b) => b.kind)).toEqual(["content_card"]);
    expect(period.blocks[0].label).toBe("CONTENT CARD for the whole period");
  });

  it("crosses a single pricing axis, so each block is two cells", () => {
    expect(axisKeysFor(brief)).toEqual(["pricing"]);
    expect(cellsFor(brief, "up1", "email")).toEqual(["pricing=main", "pricing=dp"]);
  });

  it("is complete", () => {
    expect(briefCompleteness(brief)).toEqual([]);
  });
});

/* ------------------------------------------------------------- HeyPolo */

const heypolo = (): BriefPayload =>
  briefPayload.parse({
    campaignName: "HeyPolo x-sell campaign",
    promotedAction: "Get a HeyPolo subscription",
    mainTg: "±1-2M NordVPN users",
    valueForTg: "Family safety without surveillance",
    mainMessage: "A/B test two angles for the HeyPolo x-sell.",
    templateKey: "standard-with-image",
    facts: {
      productName: "HeyPolo",
      priceMonthly: "$0.99/month",
      priceTotal: "$11.88",
      couponCode: "NORDVIP",
      offerWindowDays: [5, 3, 1],
      urls: [{ key: "url_primary", url: "https://heypolo.com/campaigns/privacy", label: "" }],
    },
    axes: [
      {
        key: "angle",
        label: "Angle",
        // HeyPolo writes A and B as separate document sections, each
        // overriding its own Main topic, URL and Copy on visual.
        rendering: "section",
        values: [
          {
            key: "a",
            label: "A",
            mainTopic: "Anti-Surveillance / Privacy-First Angle",
            copyOnVisual: "The smarter family safety app",
          },
          {
            key: "b",
            label: "B",
            mainTopic: "Peace of Mind / Frictionless Safety Angle",
            copyOnVisual: "Peace of mind for the whole family",
          },
        ],
      },
      {
        key: "sequence",
        label: "Sequence",
        values: [
          { key: "main", label: "Main", escalationIndex: 0 },
          { key: "reminder_1", label: "Reminder 1", escalationIndex: 1 },
          { key: "reminder_2", label: "Reminder 2", escalationIndex: 2 },
        ],
      },
    ],
    touchpoints: [
      {
        key: "t1",
        name: "Email",
        order: 0,
        templateKey: "standard-with-image",
        urlRef: "url_primary",
        disclaimerId: "disc-3p-tool-first-year-v4",
        copyOnVisualNeeded: true,
        blocks: [
          {
            kind: "email",
            // The inverse of Early Renewal: HeyPolo escalates subject and
            // header across the reminders but ships ONE body per angle — and
            // one line of copy on the visual per angle.
            fields: { emailBody: { axes: ["angle"] }, copyOnVisual: { axes: ["angle"] } },
          },
          { kind: "modal", label: "IN-APP (MODAL)" },
        ],
      },
    ],
  });

describe("HeyPolo", () => {
  const brief = heypolo();

  it("renders its angle axis as document sections, with per-value overrides", () => {
    const angle = axesFor(brief)[0];
    expect(angle.rendering).toBe("section");
    expect(angle.values.map((v) => v.copyOnVisual)).toEqual([
      "The smarter family safety app",
      "Peace of mind for the whole family",
    ]);
  });

  it("escalates subject and header but keeps one body per angle", () => {
    const tp = touchpointsFor(brief)[0];
    const email = tp.blocks.find((b) => b.kind === "email")!;
    expect(axesForField(brief, tp, email, "subject")).toEqual([
      "angle",
      "sequence",
    ]);
    // Exactly the opposite narrowing from Early Renewal — which is why this
    // has to live in the brief rather than in the registry.
    expect(axesForField(brief, tp, email, "emailBody")).toEqual(["angle"]);
  });

  it("gives the email block six cells: two angles by three sends", () => {
    expect(cellsFor(brief, "t1", "email")).toHaveLength(6);
  });

  it("is complete", () => {
    expect(briefCompleteness(brief)).toEqual([]);
  });
});

/* ------------------------------------------------------- legacy payloads */

describe("legacy briefs", () => {
  it("still parse, and still yield a touchpoint", () => {
    const legacy = briefPayload.parse({
      campaignName: "Legacy",
      matrix: {
        channels: ["email", "push", "maxi_inapp", "mini_inapp"],
        variants: ["A", "B"],
        sequences: ["main", "reminder_1", "reminder_2"],
      },
    });
    const tps = touchpointsFor(legacy);
    expect(tps).toHaveLength(1);
    // maxi_inapp -> modal, and mini_inapp collapses onto push.
    expect(tps[0].blocks.map((b) => b.kind)).toEqual([
      "email",
      "push",
      "modal",
      "push",
    ]);
    // variants x sequences becomes two declared axes.
    expect(axisKeysFor(legacy)).toEqual(["variant", "sequence"]);
  });

  it("parse from nothing at all", () => {
    const empty = briefPayload.parse({});
    expect(empty.touchpoints).toEqual([]);
    // The shim still produces something to generate into.
    expect(touchpointsFor(empty)).toHaveLength(1);
    expect(touchpointsFor(empty)[0].blocks.map((b) => b.kind)).toEqual(["email"]);
  });
});
