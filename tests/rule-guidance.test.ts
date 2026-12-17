import { describe, expect, it } from "vitest";
import { GUIDANCE_MAX, NO_RULES, rulesFor, teamRules, type RuleExample } from "@/lib/rules/team-rules";
import { readGuidance } from "@/server/rules/guidance";
import { exampleLines, guidanceFor } from "@/server/ai/guidance";
import { buildSystemPrompt } from "@/server/ai/prompt";
import { systemPrompt } from "@/server/ai/visuals/describe-references";
import { DEFAULT_LIMITS } from "@/server/guardrails/lint";

const table = (head: string[], ...rows: string[][]) =>
  `<table><tbody><tr>${head.map((h) => `<th><p>${h}</p></th>`).join("")}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

describe("reading the voice and the visual guidance from a page", () => {
  it("takes everything under the marked heading, word for word, down to the next heading as large", () => {
    const html = `<h2>Footers</h2><p>V-footer-a_LOC</p>
      <h2>Voice</h2><p>Start with the most important words.</p>
      <h3>Subjects</h3><ul><li><p>No exclamation marks.</p></li><li>Say what the reader keeps.</li></ul>
      <p>See the <a href="https://x.test">brand book</a> for the full list of words we avoid in subjects.</p>
      <p>Copy rules - <a href="https://docs.example.com/1">https://docs.example.com/1</a></p>
      ${table(["Topic", "Good"], ["Subject", "Your VPN ends soon"])}
      <ac:image><ri:attachment ri:filename="a.png"/></ac:image>
      <h2>Visual guidance</h2><p>One benefit per visual.</p><h2>Claims</h2><p>Only approved claims.</p>`;
    const { found, problems } = readGuidance(html);
    expect(problems).toEqual([]);
    expect(found.voice).toBe(
      [
        "Start with the most important words.",
        "Subjects",
        "- No exclamation marks.",
        "- Say what the reader keeps.",
        "See the brand book for the full list of words we avoid in subjects.",
      ].join("\n"),
    );
    expect(found.visualGuidance).toBe("One benefit per visual.");
  });

  it("reads a heading in bold capitals or with a colon, and joins two sections of the same kind", () => {
    const html = `<p><strong>TONE OF VOICE:</strong></p><p>Calm and plain.</p><p><strong>DESIGN</strong></p><p>Pictures show the app in use.</p>
      <h3>Voice and tone</h3><p>Never shout.</p>`;
    expect(readGuidance(html).found.voice).toBe("Calm and plain.\n\nNever shout.");
  });

  it("reads only the marked headings, so other copy and design notes stay on the page", () => {
    const html = `<h2>Copy rules</h2><p>Short sentences.</p><h2>Visual rules</h2><p>Brand blues only.</p><h2>Voice</h2><p><a href="https://x.test">https://x.test</a></p>`;
    expect(readGuidance(html)).toEqual({ found: { voice: null, visualGuidance: null, examples: null }, problems: [] });
  });

  it("says which section is too long to read, in the page's words", () => {
    const html = `<h2>Visual guidance:</h2><p>${"Keep it simple. ".repeat(300)}</p>`;
    const { found, problems } = readGuidance(html);
    expect(found.visualGuidance!.length).toBeGreaterThan(GUIDANCE_MAX);
    expect(problems).toEqual([
      { section: "visualGuidance", text: `The "Visual guidance" section is 4,799 characters long; the app reads up to 4,000. Shorten it on the page.` },
    ]);
  });
});

describe("reading the examples tables on a page", () => {
  it("reads copy and visual examples, by the heading above each table, in page order", () => {
    const html = `<h2>Copy examples</h2>${table(["Topic", "Good", "Not this", "Why"], ["Subject", "Your VPN ends in 3 days", "LAST CHANCE!!!", "Calm."], ["", "", "", ""], ["CTA", "Keep me protected", "", ""])}
      <h2>Visual guidance</h2><p>One benefit.</p><h3>Examples</h3>${table(["Rule", "Reason", "Good"], ["Hero", "Show the benefit.", "A calm shield over a phone"])}
      <h2>Deals</h2>${table(["Name", "Plan name"], ["2y", "Two years"])}`;
    const { found, problems } = readGuidance(html);
    expect(problems).toEqual([]);
    expect(found.examples).toEqual([
      { kind: "copy", topic: "Subject", good: "Your VPN ends in 3 days", notThis: "LAST CHANCE!!!", why: "Calm." },
      { kind: "copy", topic: "CTA", good: "Keep me protected", notThis: "", why: "" },
      { kind: "visual", topic: "Hero", good: "A calm shield over a phone", notThis: "", why: "Show the benefit." },
    ]);
    expect(found.visualGuidance, "a table under the guidance is read as examples, not as its words").toBe("One benefit.");
  });

  it("refuses rows that lack a topic or a good example, quoting the page, and keeps the rest", () => {
    const html = `<h2>Copy examples</h2>${table(["Topic", "Good", "Not this"], ["Subject", "", "BUY NOW"], ["", "Keep me protected", ""], ["CTA", "Renew", ""])}
      ${table(["Good", "Not this"], ["Fine", "Not fine"])}
      <h2>Visual examples</h2>${table(["Topic", "Good"], ["Hero", "x".repeat(601)])}`;
    const { found, problems } = readGuidance(html);
    expect(problems.every((p) => p.section === "examples")).toBe(true);
    expect(problems.map((p) => p.text)).toEqual([
      'In the examples table under "Copy examples", "Subject" has no good example.',
      'In the examples table under "Copy examples", a row has no topic: "Keep me protected".',
      'The examples table under "Copy examples" has no Topic column. Name its columns Topic, Good, Not this and Why.',
      'In the examples table under "Visual examples", "Hero" has a cell of 601 characters; keep each under 600.',
    ]);
    expect(found.examples).toEqual([{ kind: "copy", topic: "CTA", good: "Renew", notThis: "", why: "" }]);
  });

  it("caps how many examples a page gives", () => {
    const rows = Array.from({ length: 41 }, (_, i) => [`Topic ${i}`, `Good ${i}`]);
    expect(readGuidance(table(["Topic", "Good"], ...rows)).problems.map((p) => p.text)).toEqual([
      "The page has 41 examples; the app reads up to 40. Keep the ones that teach the most.",
    ]);
  });
});

const copy = (topic: string): RuleExample => ({ kind: "copy", topic, good: `${topic} good`, notThis: "", why: "" });
const visual = (topic: string): RuleExample => ({ kind: "visual", topic, good: `${topic} good`, notThis: "", why: "" });

describe("a product's guidance", () => {
  const rules = teamRules.parse({
    all: { voice: "General voice.", visualGuidance: "General visuals.", examples: [copy("General subject"), visual("General hero")] },
    products: { vpn: { voice: "VPN voice.", examples: [copy("VPN subject")] } },
  });
  const settings = { voiceCharter: "Settings charter.", visualRules: "Settings visual rules." };

  it("is the product's own, with the rules for all products filling what it leaves out, examples by kind", () => {
    expect(rulesFor(rules, "vpn")).toMatchObject({ voice: "VPN voice.", visualGuidance: "General visuals.", examples: [copy("VPN subject"), visual("General hero")] });
    expect(rulesFor(rules, "pass")).toMatchObject({ voice: "General voice.", examples: [copy("General subject"), visual("General hero")] });
  });

  it("falls back to the texts in Settings, unchanged, when no page gives any", () => {
    expect(guidanceFor({ ...settings, teamRules: rules }, "vpn")).toEqual({
      voiceCharter: "VPN voice.",
      visualRules: "General visuals.",
      copyExamples: [copy("VPN subject")],
      visualExamples: [visual("General hero")],
    });
    expect(guidanceFor({ ...settings, teamRules: NO_RULES }, "vpn")).toEqual({
      voiceCharter: "Settings charter.",
      visualRules: "Settings visual rules.",
      copyExamples: [],
      visualExamples: [],
    });
  });
});

describe("the examples in the prompts", () => {
  const examples: RuleExample[] = [
    { kind: "copy", topic: "Subject", good: "Your VPN ends in 3 days", notThis: "LAST CHANCE!!!", why: "Calm." },
    { kind: "copy", topic: "CTA", good: "Keep me protected", notThis: "", why: "" },
  ];
  const request = { voiceCharter: "Plain words.", limits: DEFAULT_LIMITS, bannedClaims: [] };

  it("sit beside the voice in the copy prompt, the same every time, and leave a prompt without them as it was", () => {
    const withExamples = buildSystemPrompt({ ...request, copyExamples: examples });
    expect(withExamples).toBe(buildSystemPrompt({ ...request, copyExamples: structuredClone(examples) }));
    expect(withExamples).toContain(
      [
        "## Voice charter",
        "Plain words.",
        "",
        "## Examples from the team's pages",
        "What the team wants (Good) and does not want (Not this) in this product's copy. Follow the pattern, never copy the wording, and never take a number, price or code from an example.",
        "- Subject",
        "  Good: Your VPN ends in 3 days",
        "  Not this: LAST CHANCE!!!",
        "  Why: Calm.",
        "- CTA",
        "  Good: Keep me protected",
        "",
        "## What the copywriters actually produce",
      ].join("\n"),
    );
    expect(buildSystemPrompt({ ...request, copyExamples: [] })).toBe(buildSystemPrompt(request));
  });

  it("follow the visual rules in the image describer's instructions", () => {
    const hero: RuleExample[] = [{ kind: "visual", topic: "Hero", good: "A calm shield over a phone", notThis: "A hacker in a hoodie", why: "" }];
    const system = systemPrompt("One benefit per visual.", hero);
    expect(system).toContain(`One benefit per visual.\n\nThe team's examples of visuals it wants (Good) and does not want (Not this), described in words. Follow the pattern, never copy a scene literally:\n${exampleLines(hero).join("\n")}\n\nYou write prompts`);
    expect(systemPrompt("One benefit per visual.")).toBe(systemPrompt("One benefit per visual.", []));
    expect(systemPrompt("One benefit per visual.")).not.toContain("examples of visuals");
  });
});
