import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runGuardrails } from "@/server/guardrails";
import { DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { GUARDRAIL_RULE_IDS, GUARDRAIL_RULES, type RuleStates } from "@/lib/rules/rule-states";
import { NO_RULES, parseTeamRules, ruleStatesFor } from "@/lib/rules/team-rules";
import { copyPayload, type CopyPayload } from "@/lib/schemas/copy";
import { heypoloEmail, heypoloFacts } from "./fixtures";

const f = (text: string) => ({ text, source: "human" as const, status: "draft" as const, locked: false, lastEditedBy: null });

/** Copy that trips as many rules as one email can, each for a reason a person could make. */
function messyEmail(): CopyPayload {
  return heypoloEmail({
    subjectOptions: [f("A subject line that goes on and on well past the hard limit for any inbox at all")],
    preheader: f("Too short"),
    header: f(""),
    body: {
      opening: f("Act now: this is guaranteed to work, FREE MONEY TODAY!!"),
      paragraphs: [f("See http://heypolo.com/campaigns/privacy and staging.example.internal for the terms and conditions."), f("Only 5 days left, use NORDVIPP.")],
      bullets: Array.from({ length: 3 }, (_, i) => ({ lead: f(`A bullet lead of far too many words ${i}`), text: f("Text.") })),
      offerLine: f("Get it for $0.98/month."),
      closing: f("[Read more](nowhere)"),
      signature: f("Stay safe!\nThe NordVPN team"),
    },
    cta: { label: f("Go"), urlRef: "url_missing" },
    disclaimerId: "disc-not-in-library",
    copyOnVisual: f("Copy on the visual that is much too long to read"),
  });
}

const push = copyPayload.parse({ channel: "push", title: f("A push title that runs past its declared limit"), body: f("Body.") });

const CASES: Array<[string, CopyPayload, Parameters<typeof runGuardrails>[2], Parameters<typeof runGuardrails>[3]]> = [
  ["a clean email", heypoloEmail(), {}, {}],
  ["a messy email", messyEmail(), { expectedDays: 3, knownDays: [5, 3, 1], templateSupportsBullets: false }, { knownDisclaimerIds: ["disc-3p-tool-first-year-v4"], limits: { ...DEFAULT_LIMITS, bulletsMax: 2 } }],
  ["an email with no disclaimer", heypoloEmail({ disclaimerId: null }), {}, {}],
  ["an email with another disclaimer", heypoloEmail({ disclaimerId: "disc-other" }), {}, {}],
  ["a push over its declared limit", push, { blockLimits: { titleLimit: 28, bodyLimit: 38 } }, {}],
];

const DEFAULTS: RuleStates = Object.fromEntries(GUARDRAIL_RULE_IDS.map((id) => [id, GUARDRAIL_RULES[id].defaultState]));

describe("rule ids", () => {
  it("name every rule the checkers write, at the level they write it", () => {
    const dir = path.join(process.cwd(), "src/server/guardrails");
    const written = new Map<string, string>();
    for (const file of fs.readdirSync(dir)) {
      const source = fs.readFileSync(path.join(dir, file), "utf8");
      for (const m of source.matchAll(/rule: "([a-z_]+)",\s*level: "(warn|fail)"/g)) written.set(m[1], m[2]);
      for (const m of source.matchAll(/finding\(\s*"([a-z_]+)",\s*"(warn|fail)"/g)) written.set(m[1], m[2]);
      // Grounding reports every finding through one helper, always as a failure.
      for (const m of source.matchAll(/report\(\s*"([a-z_]+)"/g)) written.set(m[1], "fail");
    }
    // Checkers kept in lint.ts that the runner does not call: nothing writes their findings.
    for (const unused of ["push_title_max", "push_body_max", "mini_body_max"]) written.delete(unused);

    expect([...written.keys()].sort()).toEqual([...GUARDRAIL_RULE_IDS].sort());
    for (const [id, level] of written) expect(GUARDRAIL_RULES[id as keyof typeof GUARDRAIL_RULES].defaultState, id).toBe(level === "fail" ? "block" : "advise");
  });

  it("cover every finding the runner gives", () => {
    const found = new Set(CASES.flatMap(([, payload, ctx, config]) => runGuardrails(payload, heypoloFacts, ctx, config).map((x) => x.rule)));
    expect([...found].filter((r) => !(GUARDRAIL_RULE_IDS as string[]).includes(r))).toEqual([]);
    // The sweep is wide enough to mean something.
    expect(found.size).toBeGreaterThan(20);
  });
});

describe("the runner with rule states", () => {
  it.each(CASES)("gives exactly today's findings for %s when no state is set", (_name, payload, ctx, config) => {
    const today = runGuardrails(payload, heypoloFacts, ctx, config);
    expect(JSON.stringify(runGuardrails(payload, heypoloFacts, ctx, { ...config, ruleStates: {} }))).toBe(JSON.stringify(today));
  });

  it.each(CASES)("gives exactly today's findings for %s with every rule set to its default", (_name, payload, ctx, config) => {
    const today = runGuardrails(payload, heypoloFacts, ctx, config);
    expect(JSON.stringify(runGuardrails(payload, heypoloFacts, ctx, { ...config, ruleStates: DEFAULTS }))).toBe(JSON.stringify(today));
  });

  it("drops an off rule's findings and leaves the rest alone", () => {
    const [, payload, ctx, config] = CASES[1];
    const today = runGuardrails(payload, heypoloFacts, ctx, config);
    const off = runGuardrails(payload, heypoloFacts, ctx, { ...config, ruleStates: { numeric_grounding: "off" } });
    expect(today.some((x) => x.rule === "numeric_grounding")).toBe(true);
    expect(off).toEqual(today.filter((x) => x.rule !== "numeric_grounding"));
  });

  it("turns an advise rule's failures into warnings, and a block rule's warnings into failures", () => {
    const [, payload, ctx, config] = CASES[1];
    const today = runGuardrails(payload, heypoloFacts, ctx, config);
    const set = runGuardrails(payload, heypoloFacts, ctx, { ...config, ruleStates: { banned_phrase: "advise", spam_lexicon: "block" } });
    expect(set).toHaveLength(today.length);
    for (const [i, x] of set.entries()) {
      const was = today[i];
      expect({ ...x, level: was.level }).toEqual(was);
      expect(x.level).toBe(x.rule === "banned_phrase" ? "warn" : x.rule === "spam_lexicon" ? "fail" : was.level);
    }
    expect(set.some((x) => x.rule === "banned_phrase")).toBe(true);
    expect(set.some((x) => x.rule === "spam_lexicon")).toBe(true);
  });

  it("lets every fact check be set to any state", () => {
    const [, payload, ctx, config] = CASES[1];
    for (const rule of ["numeric_grounding", "coupon_grounding", "offer_completeness", "url_allowlist", "disclaimer_unknown"])
      for (const state of ["off", "advise", "block"] as const) {
        const found = runGuardrails(payload, heypoloFacts, ctx, { ...config, ruleStates: { [rule]: state } }).filter((x) => x.rule === rule);
        if (state === "off") {
          expect(found, rule).toEqual([]);
        } else {
          expect(found.length, rule).toBeGreaterThan(0);
          expect(found.every((x) => x.level === (state === "block" ? "fail" : "warn")), rule).toBe(true);
        }
      }
  });
});

describe("rule states kept with the team rules", () => {
  const products = [{ id: "p-vpn", name: "NordVPN", slug: "nordvpn" }];

  it("read a save from before states as none set", () => {
    const old = { all: { naming: null, footerBlocks: ["footer_a"], buttonColours: null }, products: {}, sources: [] };
    const parsed = parseTeamRules(old, products);
    expect(parsed?.ruleStates).toEqual({ all: {}, products: {} });
    expect(parsed?.all.footerBlocks).toEqual(["footer_a"]);
    expect(NO_RULES.ruleStates).toEqual({ all: {}, products: {} });
    // The oldest shape, one flat set, upgrades the same way.
    expect(parseTeamRules({ footerBlocks: ["footer_a"], sources: [] }, products)?.ruleStates).toEqual({ all: {}, products: {} });
  });

  it("drop a state for a rule the app no longer has, or a state it does not know, instead of failing", () => {
    const parsed = parseTeamRules(
      { all: {}, products: {}, sources: [], ruleStates: { all: { banned_phrase: "advise", retired_rule: "block", spam_lexicon: "loud" }, products: { "p-vpn": "nonsense" } } },
      products,
    );
    expect(parsed?.ruleStates).toEqual({ all: { banned_phrase: "advise" }, products: { "p-vpn": {} } });
    expect(parseTeamRules({ all: {}, products: {}, sources: [], ruleStates: "nonsense" }, products)?.ruleStates).toEqual({ all: {}, products: {} });
  });

  it("resolve a product's own state over all products, and all products over the default", () => {
    const rules = parseTeamRules(
      { all: {}, products: {}, sources: [], ruleStates: { all: { banned_phrase: "advise", spam_lexicon: "off" }, products: { "p-vpn": { banned_phrase: "block", url_insecure: "advise" } } } },
      products,
    )!;
    expect(ruleStatesFor(rules, "p-vpn")).toEqual({ banned_phrase: "block", spam_lexicon: "off", url_insecure: "advise" });
    expect(ruleStatesFor(rules, "p-pass")).toEqual({ banned_phrase: "advise", spam_lexicon: "off" });
    expect(ruleStatesFor(rules, null)).toEqual({ banned_phrase: "advise", spam_lexicon: "off" });
  });
});
