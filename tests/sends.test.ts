import { describe, expect, it } from "vitest";
import { encodeVariantKey } from "@/lib/schemas/variant-key";
import { groupSends, sendVariantKey } from "@/server/templates/sends";

const cell = (touchpointKey: string, axes: Record<string, string>) => ({
  touchpointKey,
  variantKey: encodeVariantKey(axes),
});

describe("groupSends", () => {
  it("pairs each main cell with the DP cell of the same send and vertical", () => {
    const mainA = cell("t1", { vertical: "a", pricing: "main" });
    const dpA = cell("t1", { vertical: "a", pricing: "dp" });
    const mainB = cell("t1", { vertical: "b", pricing: "main" });
    const dpB = cell("t1", { vertical: "b", pricing: "dp" });
    const mainT2 = cell("t2", { vertical: "a", pricing: "main" });

    expect(groupSends([dpB, mainA, dpA, mainB, mainT2])).toEqual([
      { main: mainA, dp: dpA },
      { main: mainB, dp: dpB },
      { main: mainT2, dp: null },
    ]);
  });

  it("sends a campaign without a pricing split one email per cell", () => {
    const a = cell("t1", { vertical: "a" });
    const b = cell("t1", { vertical: "b" });
    expect(groupSends([a, b])).toEqual([
      { main: a, dp: null },
      { main: b, dp: null },
    ]);
  });

  it("keys the pair by the variant without its pricing", () => {
    expect(sendVariantKey(encodeVariantKey({ vertical: "a", pricing: "dp" }))).toBe(
      encodeVariantKey({ vertical: "a" }),
    );
  });
});
