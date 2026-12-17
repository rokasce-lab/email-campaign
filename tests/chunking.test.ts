/**
 * Splitting a generation into calls that fit.
 *
 * The numbers below are the real 26Q3 August Early Renewal shape: four
 * touchpoints, two verticals, two pricing variants, and a different set of
 * notification blocks per touchpoint.
 */
import { describe, expect, it } from "vitest";
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import {
  planChunks,
  estimateChunk,
  issueOrder,
  DEFAULT_BUDGET_TOKENS,
} from "@/server/ai/plan-chunks";
import { expectedCells } from "@/server/copy/expected-cells";
import { BLOCK_ROWS } from "@/lib/schemas/field-registry";

const emailFields = {
  subject: { axes: ["vertical"] },
  preheader: { axes: ["vertical"] },
  header: { axes: ["vertical"] },
};

// Notification rows split on the vertical only — the delivered document carries
// "A:" / "B:" in every notification cell and never "Main" / "DP".
const verticalOnly = (kind: keyof typeof BLOCK_ROWS) =>
  Object.fromEntries(
    BLOCK_ROWS[kind]
      .filter((r) => r.filledBy === "copywriter")
      .map((r) => [r.key, { axes: ["vertical"] }]),
  );

const touchpoint = (key: string, n: number, extra: Array<keyof typeof BLOCK_ROWS>) => ({
  key,
  name: `Early renewal #${n}`,
  order: n - 1,
  templateKey: "standard-no-image",
  urlRef: "url_primary",
  blocks: [
    { kind: "email", fields: emailFields },
    { kind: "push", titleLimit: 28, bodyLimit: 38, fields: verticalOnly("push") },
    ...extra.map((kind) => ({ kind, fields: verticalOnly(kind) })),
  ],
});

const earlyRenewal = (): BriefPayload =>
  briefPayload.parse({
    campaignName: "Early Renewal",
    templateKey: "standard-no-image",
    facts: { urls: [{ key: "url_primary", url: "https://x.example/", label: "" }] },
    axes: [
      { key: "vertical", values: [{ key: "a" }, { key: "b" }] },
      { key: "pricing", values: [{ key: "main" }, { key: "dp" }] },
    ],
    touchpoints: [
      touchpoint("er1", 1, ["modal", "content_card"]),
      touchpoint("er2", 2, ["slide_up"]),
      touchpoint("er3", 3, ["modal"]),
      touchpoint("er4", 4, ["slide_up"]),
    ],
  });

describe("planChunks", () => {
  const brief = earlyRenewal();

  it("would not fit in one call, which is why this exists", () => {
    const all = expectedCells(brief);
    // 16 emails (both axes) + 18 notification cells (vertical only), which is
    // what the delivered document contains.
    expect(all).toHaveLength(34);
    expect(all.filter((c) => c.block === "email")).toHaveLength(16);
    expect(all.filter((c) => c.block === "push")).toHaveLength(8);
    // Against max_tokens 16000, with adaptive thinking drawing from the same
    // budget, one call has no headroom.
    expect(estimateChunk(all)).toBeGreaterThan(DEFAULT_BUDGET_TOKENS);
  });

  it("splits by touchpoint, one chunk each", () => {
    const chunks = planChunks(brief);
    expect(chunks.map((c) => c.touchpointKeys)).toEqual([
      ["er1"],
      ["er2"],
      ["er3"],
      ["er4"],
    ]);
  });

  it("keeps every chunk inside the budget", () => {
    for (const chunk of planChunks(brief))
      expect(chunk.estimatedOutputTokens).toBeLessThanOrEqual(
        DEFAULT_BUDGET_TOKENS,
      );
  });

  it("covers every cell exactly once", () => {
    const planned = planChunks(brief).flatMap((c) =>
      c.cells.map((x) => `${x.touchpointKey}#${x.variantKey}#${x.block}`),
    );
    const wanted = expectedCells(brief).map(
      (x) => `${x.touchpointKey}#${x.variantKey}#${x.block}`,
    );
    expect(planned.sort()).toEqual(wanted.sort());
    expect(new Set(planned).size).toBe(planned.length);
  });

  it("splits a single touchpoint by axis when even one will not fit", () => {
    // A budget below one touchpoint's cost forces the deeper split.
    const chunks = planChunks(brief, { budgetTokens: 2500 });
    const er1 = chunks.filter((c) => c.touchpointKeys[0] === "er1");
    expect(er1.length).toBeGreaterThan(1);
    // Each piece is a coherent slice of one axis, not an arbitrary cut.
    for (const chunk of er1) expect(Object.keys(chunk.axisFilter).length).toBeGreaterThan(0);
    // And still covers er1 completely.
    const covered = er1.flatMap((c) => c.cells.map((x) => x.variantKey + x.block));
    expect(new Set(covered).size).toBe(
      expectedCells(brief).filter((c) => c.touchpointKey === "er1").length,
    );
  });

  it("restricts to the touchpoints asked for", () => {
    const chunks = planChunks(brief, { onlyTouchpointKeys: ["er2"] });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].touchpointKeys).toEqual(["er2"]);
  });

  it("restricts to a set of cells, for regenerating one email's group", () => {
    const wanted = new Set(
      expectedCells(brief)
        .filter((c) => c.touchpointKey === "er2" && c.tuple.vertical === "a")
        .map((c) => `${c.touchpointKey}#${c.variantKey}#${c.block}`),
    );
    const chunks = planChunks(brief, { onlyTouchpointKeys: ["er2"], onlyCells: wanted });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].cells.every((c) => c.tuple.vertical === "a")).toBe(true);
    // 2 emails (main, dp) + push a + slide_up a
    expect(chunks[0].cells).toHaveLength(4);
  });

  it("leaves a small campaign as a single call", () => {
    const small = briefPayload.parse({
      campaignName: "HeyPolo",
      templateKey: "standard-with-image",
      facts: { urls: [{ key: "url_primary", url: "https://x.example/", label: "" }] },
      touchpoints: [{ key: "t1", name: "Email", order: 0, blocks: [{ kind: "email" }] }],
    });
    expect(planChunks(small)).toHaveLength(1);
  });

  it("issues the first chunk alone so the rest read the prompt cache", () => {
    const chunks = planChunks(brief);
    const { first, rest } = issueOrder(chunks);
    expect(first).toBe(chunks[0]);
    expect(rest).toHaveLength(chunks.length - 1);
  });

  it("plans nothing for a brief with no touchpoints to generate", () => {
    const empty = briefPayload.parse({});
    // The compatibility shim still yields one, so this is one chunk not zero.
    expect(planChunks(empty)).toHaveLength(1);
    expect(planChunks(empty, { onlyTouchpointKeys: ["nope"] })).toHaveLength(0);
  });
});
