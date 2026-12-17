/**
 * Per-cell fact resolution.
 *
 * The case that matters is the one the shipped Early Renewal document got
 * wrong: touchpoint #3 quotes $4.89/$117.36 inside vertical B, which are
 * vertical A's numbers. Against a single flat fact sheet both prices are "in
 * the brief", so grounding had nothing to object to.
 */
import { describe, expect, it } from "vitest";
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import {
  factsFor,
  expectedDaysFor,
  knownDayCounts,
  escalationIndexFor,
  cellRefFor,
} from "@/server/guardrails/facts-for";
import { checkGrounding } from "@/server/guardrails/grounding";
import { encodeVariantKey } from "@/lib/schemas/variant-key";

const earlyRenewal = (): BriefPayload =>
  briefPayload.parse({
    campaignName: "Early Renewal",
    facts: {
      urls: [{ key: "url_primary", url: "https://my.nordaccount.com/", label: "" }],
      // The plan term has to be declared, or numeric grounding blocks the "2"
      // in "2-year plan" — which is in every approved Early Renewal body.
      extra: [{ label: "Plan term", value: "2-year" }],
    },
    axes: [
      {
        key: "vertical",
        values: [
          { key: "a", label: "A", facts: { priceMonthly: "$4.89/month", priceTotal: "$117.36" } },
          { key: "b", label: "B", facts: { priceMonthly: "$4.77/month", priceTotal: "$114.48" } },
        ],
      },
    ],
    touchpoints: [
      {
        key: "er1",
        name: "Early renewal #1",
        order: 0,
        factOverrides: [
          { axisValues: { vertical: "a" }, daysBefore: 24 },
          { axisValues: { vertical: "b" }, daysBefore: 43 },
        ],
        blocks: [{ kind: "email" }],
      },
      {
        key: "er3",
        name: "Early renewal #3",
        order: 2,
        factOverrides: [
          { axisValues: { vertical: "a" }, daysBefore: 14 },
          { axisValues: { vertical: "b" }, daysBefore: 33 },
        ],
        blocks: [{ kind: "email" }],
      },
    ],
  });

const cell = (tp: string, vertical: string) => ({
  touchpointKey: tp,
  variantKey: encodeVariantKey({ vertical }),
});

describe("factsFor", () => {
  const brief = earlyRenewal();

  it("resolves each vertical's own prices", () => {
    expect(factsFor(brief, cell("er1", "a")).priceMonthly).toBe("$4.89/month");
    expect(factsFor(brief, cell("er1", "b")).priceMonthly).toBe("$4.77/month");
  });

  it("resolves the day count per touchpoint AND vertical", () => {
    expect(factsFor(brief, cell("er1", "a")).daysBefore).toBe(24);
    expect(factsFor(brief, cell("er1", "b")).daysBefore).toBe(43);
    expect(factsFor(brief, cell("er3", "a")).daysBefore).toBe(14);
    expect(factsFor(brief, cell("er3", "b")).daysBefore).toBe(33);
  });

  it("accepts the plan term once the brief declares it", () => {
    // Not a grounding bug: "2-year" is a campaign fact, and the fact sheet is
    // the only place a number may come from. Undeclared, every Early Renewal
    // body is blocked on the "2".
    const facts = factsFor(brief, cell("er1", "a"));
    expect(
      checkGrounding(
        "Get a 2-year plan at a special price — starting at $4.89/month ($117.36 in total)!",
        facts,
        "body.offerLine",
      ),
    ).toEqual([]);
  });

  it("rejects a sibling vertical's price — the hole this closes", () => {
    // The exact defect in the shipped document: A's price inside a B cell.
    const bFacts = factsFor(brief, cell("er3", "b"));
    const findings = checkGrounding(
      "Get a 2-year plan — starting at $4.89/month ($117.36 in total)!",
      bFacts,
      "body.offerLine",
    );
    expect(findings.some((f) => f.level === "fail")).toBe(true);

    // B's own price passes.
    expect(
      checkGrounding(
        "Get a 2-year plan — starting at $4.77/month ($114.48 in total)!",
        bFacts,
        "body.offerLine",
      ).filter((f) => f.level === "fail"),
    ).toEqual([]);
  });

  it("collects every day count legitimate in the campaign", () => {
    expect(knownDayCounts(brief)).toEqual([14, 24, 33, 43]);
  });

  it("expects this cell's day count, not an index into a fixed sequence", () => {
    expect(expectedDaysFor(brief, cell("er3", "b"))).toBe(33);
  });

  it("falls back to touchpoint order for escalation when nothing declares one", () => {
    expect(escalationIndexFor(brief, cell("er3", "a"))).toBe(2);
  });
});

describe("cellRefFor", () => {
  it("prefers the touchpoint columns when present", () => {
    expect(cellRefFor({ touchpointKey: "er2", variantKey: "vertical=b" })).toEqual({
      touchpointKey: "er2",
      variantKey: "vertical=b",
    });
  });

  it("reconstructs a cell from the legacy columns", () => {
    expect(cellRefFor({ variantLabel: "B", sequence: "reminder_1" })).toEqual({
      touchpointKey: "t1",
      variantKey: "sequence=reminder_1|variant=b",
    });
  });

  it("handles a row with neither", () => {
    expect(cellRefFor({})).toEqual({ touchpointKey: "t1", variantKey: "-" });
  });
});
