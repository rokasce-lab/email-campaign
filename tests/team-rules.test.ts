import { describe, expect, it } from "vitest";
import { describeName, emailName, namePattern, namingProblems, namingRules } from "@/lib/rules/team-rules";

/** The "Braze template naming rules" page, as the extractor should read it. */
const PAGE_NAMING = namingRules.parse({
  parts: [
    { label: "Product name", kind: "oneOf", values: ["V", "P", "L", "NA"], optional: false, scope: "campaign" },
    { label: "Campaign type or flow name", kind: "words", optional: false, scope: "campaign", note: "If xsell, add the offered product name." },
    { label: "Year and Q", kind: "yearQuarter", optional: true, scope: "campaign", note: "Not needed for a standard flow." },
    { label: "Month in full", kind: "month", optional: false, scope: "campaign" },
    { label: "General segment name", kind: "word", optional: true, scope: "campaign", note: "Skip if random." },
    { label: "Deal we're offering", kind: "deal", optional: false, scope: "campaign" },
    { label: "Extra details", kind: "send", optional: false, scope: "email" },
    { label: "If DP, add DP", kind: "literal", values: ["DP"], optional: true, scope: "email" },
  ],
  examples: ["V-Xsell-DedicatedIP-25Q2-June-6m4.69-Reminder-2-DP", "P-Retention-24Q4-September-Expired-1y48-Main"],
});

describe("naming rules", () => {
  it("accept the page's own examples", () => {
    expect(namingProblems(PAGE_NAMING)).toEqual([]);
  });

  it("check a campaign name without the send and DP", () => {
    const campaign = namePattern(PAGE_NAMING, "campaign");
    expect(campaign.test("V-Retention-25Q4-December-EB-2y64")).toBe(true);
    expect(campaign.test("V-Billings-December-2y64")).toBe(true);
    expect(campaign.test("Renewal_EarlyRenewal-26Q4_LT")).toBe(false);
    expect(campaign.test("V-Retention-25Q4-December-EB-2y64-Main")).toBe(false);
    expect(campaign.test("X-Retention-December-2y64")).toBe(false);
  });

  it("build email names that the email rule accepts", () => {
    const email = namePattern(PAGE_NAMING, "email");
    for (const [send, dp] of [["Main", false], ["Reminder 1", false], ["Reminder 2", true]] as const)
      expect(email.test(emailName("V-Retention-25Q4-December-EB-2y64", send, dp))).toBe(true);
    expect(emailName("V-Retention-December-2y64", "Reminder 2", true)).toBe("V-Retention-December-2y64-Reminder-2-DP");
  });

  it("say which example a wrong rule refuses", () => {
    const strict = { ...PAGE_NAMING, parts: PAGE_NAMING.parts.map((p) => (p.label === "Year and Q" ? { ...p, optional: false } : p)) };
    expect(namingProblems({ ...strict, examples: ["V-Billings-December-2y64-Main"] })).toEqual([
      'The page\'s own example "V-Billings-December-2y64-Main" does not follow these parts.',
    ]);
  });

  it("read as a sentence for people", () => {
    expect(describeName(PAGE_NAMING, "campaign")).toBe(
      "Product name (V/P/L/NA) - Campaign type or flow name - Year and Q, optional - Month in full - General segment name, optional - Deal we're offering",
    );
  });
});

describe("naming rules, from the review", () => {
  it("refuse a year-quarter that does not exist hidden inside a free part", () => {
    expect(namePattern(PAGE_NAMING, "campaign").test("V-Retention-25Q5-June-2y64")).toBe(false);
    expect(namePattern(PAGE_NAMING, "campaign").test("V-Retention-25Q4-June-2y64")).toBe(true);
  });

  it("let an optional first part be left out without a leading hyphen", () => {
    const tg = namingRules.parse({
      parts: [
        { label: "Prefix", kind: "literal", values: ["TG"], optional: true, scope: "campaign" },
        { label: "Product", kind: "oneOf", values: ["V", "P"], optional: false, scope: "campaign" },
        { label: "Type", kind: "words", optional: false, scope: "campaign" },
        { label: "Deal", kind: "deal", optional: false, scope: "campaign" },
      ],
      examples: ["TG-V-Retention-2y64", "V-Retention-2y64"],
    });
    const p = namePattern(tg, "campaign");
    expect([p.test("V-Retention-2y64"), p.test("TG-V-Retention-2y64"), p.test("-V-Retention-2y64")]).toEqual([true, true, false]);
  });

  it("refuse rules with more than one free multi-word part, which would make the check slow", () => {
    const slow = namingRules.parse({
      parts: [1, 2, 3, 4, 5].map((n) => ({ label: `Words ${n}`, kind: "words", optional: false, scope: "campaign" })),
      examples: ["a-b-c-d-e"],
    });
    expect(namingProblems(slow)).toContain("Only one part can be several words; this page makes 5 of them so.");
  });

  it("refuse rules with no example to check them against, or nothing required in a campaign name", () => {
    expect(namingProblems({ ...PAGE_NAMING, examples: [] })).toContain("The page gives no example name to check these rules against.");
    const emailOnly = { ...PAGE_NAMING, parts: PAGE_NAMING.parts.map((p) => ({ ...p, optional: p.scope === "campaign" ? true : p.optional })) };
    expect(namingProblems(emailOnly)).toContain("A campaign name needs at least one part that is not optional.");
  });

  it("number a lone reminder, as the page names sends", () => {
    expect(emailName("V-Retention-December-2y64", "Reminder", false)).toBe("V-Retention-December-2y64-Reminder-1");
    for (const send of ["Main", "Reminder", "Reminder 1", "Reminder 2"])
      expect(namePattern(PAGE_NAMING, "email").test(emailName("V-Retention-December-2y64", send, true))).toBe(true);
  });
});

/** Andrius's interim order (v3 feedback item 6), with Month and Segment optional. */
const INTERIM = namingRules.parse({
  parts: [
    { label: "Product", kind: "oneOf", values: ["V", "P", "L", "NA"], optional: false, scope: "campaign" },
    { label: "Campaign type or flow", kind: "word", optional: false, scope: "campaign" },
    { label: "Feature or product full name", kind: "word", optional: false, scope: "campaign" },
    { label: "Year and Q", kind: "yearQuarter", optional: false, scope: "campaign" },
    { label: "Month", kind: "month", optional: true, scope: "campaign" },
    { label: "Segment", kind: "words", optional: true, scope: "campaign" },
  ],
  examples: ["V-Xsell-DedicatedIP-25Q2"],
});
const withOptional = (labels: string[]) => ({
  ...INTERIM,
  parts: INTERIM.parts.map((p) => (labels.includes(p.label) ? { ...p, optional: true } : p)),
});

describe("naming rules, with hyphens or underscores between parts", () => {
  it("accept either separator, mixed in one name", () => {
    const p = namePattern(INTERIM, "campaign");
    expect(
      ["V-Xsell-DedicatedIP-25Q2", "V_Xsell_DedicatedIP_25Q2", "V-Xsell_DedicatedIP-25Q2-November", "P-Renewal-Standard-26Q1-March-LT_users"].map((n) => p.test(n)),
    ).toEqual([true, true, true, true]);
  });

  it("still refuse a doubled, leading or trailing separator, and a missing required part", () => {
    const p = namePattern(INTERIM, "campaign");
    expect(["V--Xsell-DedicatedIP-25Q2", "_V-Xsell-DedicatedIP-25Q2", "V-Xsell-DedicatedIP-25Q2_", "V-Xsell-25Q2", "V-Xsell-DedicatedIP"].map((n) => p.test(n))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("accept the Billings example once the feature part is optional", () => {
    expect(namePattern(INTERIM, "campaign").test("V-Billings_26Q4_November_LT_users")).toBe(false);
    const p = namePattern(withOptional(["Feature or product full name"]), "campaign");
    expect(["V-Billings_26Q4_November_LT_users", "V-Billings_26Q4", "V-Billings_26Q4_LT", "V-Xsell-DedicatedIP-25Q2"].map((n) => p.test(n))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("check a long name built to make the pattern backtrack in well under a second", () => {
    const loose = namePattern(withOptional(["Campaign type or flow", "Feature or product full name", "Month"]), "campaign");
    const names = [
      `V-Xsell-DedicatedIP-25Q2-${"a-".repeat(60)}!`,
      `V-Xsell-DedicatedIP-25Q2_${"a_".repeat(60)}!`,
      `V${"_a-b".repeat(36)}!`,
      `V-${"a_".repeat(70)}25Q5`,
      `V-Xsell-DedicatedIP-25Q2${"-November".repeat(14)}-`,
      `NA${"-1".repeat(74)}`,
    ];
    const started = performance.now();
    for (const name of names) expect(loose.test(name.slice(0, 150))).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
