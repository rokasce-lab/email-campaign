import { describe, expect, it } from "vitest";
import { quotableField } from "@/lib/spec/quotable";

describe("quotableField", () => {
  it.each([
    ["$4.89/month", "priceMonthly"],
    ["€ 3,09 / mo", "priceMonthly"],
    ["$4.89", "priceTotal"],
    ["£74.16", "priceTotal"],
    ["SAVE2024", "couponCode"],
  ])("puts %s in %s", (value, field) => {
    expect(quotableField(value)).toBe(field);
  });

  it.each(["VAT may apply", "5 days", "abc1", "$", ""])("fits no field: %j", (value) => {
    expect(quotableField(value)).toBeNull();
  });
});
