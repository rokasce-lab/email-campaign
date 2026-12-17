import { describe, expect, it } from "vitest";
import { earlyRenewalBrief } from "@/server/db/examples/early-renewal";
import { expectedCells } from "@/server/copy/expected-cells";
import { emailsSharingField } from "@/server/ai/field-rewrite";
import { fieldLabel } from "@/lib/field-labels";

const brief = earlyRenewalBrief();
const items = expectedCells(brief).map((c) => ({
  touchpointKey: c.touchpointKey,
  variantKey: c.variantKey,
  channel: c.block,
}));
const landsOn = (path: string) =>
  emailsSharingField(brief, items, { touchpointKey: "er2", variantKey: "pricing=main|vertical=a", path })
    .map((i) => i.variantKey)
    .sort();

describe("which emails a one-line rewrite lands on", () => {
  it("puts a rewritten subject on Main and DP alike, since the brief shares it", () => {
    expect(landsOn("subjectOptions.0")).toEqual(["pricing=dp|vertical=a", "pricing=main|vertical=a"]);
  });

  it("keeps a rewritten body line on the version it was asked for", () => {
    expect(landsOn("body.offerLine")).toEqual(["pricing=main|vertical=a"]);
  });
});

describe("naming a line", () => {
  it("names a path that is also an object property as itself", () => {
    for (const path of ["__proto__", "constructor", "toString"]) expect(fieldLabel(path)).toBe(path);
  });
});
