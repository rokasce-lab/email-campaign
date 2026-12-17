import { describe, expect, it } from "vitest";
import { isReadHeading, NOT_READ, RULE_GUIDES } from "@/lib/rules/page-guide";
import { CLEARABLE_SECTIONS, namingProblems, RULE_SECTIONS, rulesProposal, teamRules, type RulesProposal } from "@/lib/rules/team-rules";
import { pageGaps, pageSections } from "@/server/rules/outline";
import { pageReport } from "@/server/rules/page-check";
import { readGuidance } from "@/server/rules/guidance";
import { readCheckTables } from "@/server/rules/check-tables";
import { checkExampleProblems } from "@/lib/rules/team-checks";

const VPN = { id: "vpn", name: "NordVPN", slug: "nordvpn" };
const PASS = { id: "pass", name: "NordPass", slug: "nordpass" };
const NONE: RulesProposal = {
  naming: null,
  footerBlocks: null,
  buttonColours: null,
  voice: null,
  visualGuidance: null,
  examples: null,
  templateSlots: null,
  bannedPhrases: null,
  warningPhrases: null,
  allowedLinks: null,
  disclaimerWording: null,
  checks: null,
  limits: null,
};
const origin = { kind: "confluence" as const, pageId: "1", version: 2 };
const read = (p: Partial<RulesProposal>, problems: string[] = []) => ({ proposal: { ...NONE, ...p }, problems });

describe("the guide's examples", () => {
  it.each(RULE_SECTIONS)("%s: holds rules the app accepts, written in the example itself", (section) => {
    const { reads, example } = RULE_GUIDES[section];
    const rules = rulesProposal.parse(reads);
    expect(rules[section]).not.toBeNull();
    const text = example.join("\n");
    if (rules.naming) {
      expect(namingProblems(rules.naming)).toEqual([]);
      for (const name of rules.naming.examples) expect(text).toContain(name);
    }
    for (const block of rules.footerBlocks ?? []) expect(text).toContain(block);
    for (const colour of Object.values(rules.buttonColours ?? {})) expect(text).toContain(colour);
    for (const check of rules.checks ?? []) {
      expect(checkExampleProblems(check)).toEqual([]);
      for (const words of [check.name, check.good, check.notThis]) expect(text).toContain(words);
    }
  });

  /** The example as a page: a heading the app reads, a list item, a table row, or a paragraph. */
  const asPage = (lines: string[]) =>
    lines
      .map((line) => {
        if (isReadHeading(line)) return `<h2>${line}</h2>`;
        if (line.startsWith("- ")) return `<ul><li><p>${line.slice(2)}</p></li></ul>`;
        if (line.includes(" | ")) return `<tr>${line.split(/\s*\|\s*/).map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`;
        return `<p>${line}</p>`;
      })
      .join("")
      .replace(/(<tr>.*?<\/tr>)(?!<tr>)/g, "$1</tbody></table>")
      .replace(/(?<!<\/tr>)<tr>/g, "<table><tbody><tr>");

  it.each(["voice", "visualGuidance", "examples"] as const)("%s: reads from the page exactly as the guide says", (section) => {
    const { reads, example } = RULE_GUIDES[section];
    const { found, problems } = readGuidance(asPage(example));
    expect(problems).toEqual([]);
    expect(found[section]).toEqual(reads[section]);
  });

  it.each(["bannedPhrases", "warningPhrases", "allowedLinks", "disclaimerWording", "checks", "limits"] as const)(
    "%s: reads from the page's table exactly as the guide says, and is not taken for examples",
    (section) => {
      const { reads, example } = RULE_GUIDES[section];
      const page = asPage(example);
      const { found, problems } = readCheckTables(page);
      expect(problems).toEqual([]);
      expect(found[section]).toEqual(reads[section]);
      expect(readGuidance(page)).toEqual({ found: { voice: null, visualGuidance: null, examples: null }, problems: [] });
    },
  );

  it.each(CLEARABLE_SECTIONS)("%s: says how to clear it, and the table's heading row alone does", (section) => {
    expect(RULE_GUIDES[section].how).toContain("keep the table with only its heading row");
    const [head] = RULE_GUIDES[section].example.filter((line) => line.includes(" | "));
    expect(readCheckTables(asPage([head])).found[section]).toEqual([]);
  });
});

describe("gaps on a page", () => {
  const gaps = (html: string) => pageGaps(pageSections(html)).map((g) => `${g.heading}: ${g.kind}`);

  it("finds headings with nothing, only a link, or only pictures under them", () => {
    expect(
      gaps(`<h2>Validation</h2><h2>Claims</h2><p>Use only wording that the legal team has approved for this product.</p>
        <p><strong>COPY</strong><br/>Copy rules - <a href="https://docs.example.com/1">https://docs.example.com/1</a></p>
        <p><strong>APP MESSAGES:</strong></p><p>Modal:</p><ac:image><ri:attachment ri:filename="a.png"/></ac:image>
        <h2>Examples</h2>`),
    ).toEqual(["Validation: empty", "COPY: link", "APP MESSAGES: picture", "Examples: empty"]);
  });

  it("does not call a heading empty when its subheadings have the content", () => {
    expect(gaps(`<p><strong>NOTES:</strong></p><p>CURRENCY NOTE:</p><p>Prices may appear in a different currency at checkout.</p>`)).toEqual([]);
    expect(gaps(`<h2>Notes</h2><h3>Currency</h3><p>Prices may appear in a different currency at checkout.</p>`)).toEqual([]);
  });

  it("counts panels, bold or capital bullets, and a rule's value however short", () => {
    expect(
      gaps(`<h2>Footers</h2><ac:structured-macro ac:name="info"><ac:rich-text-body><p>V-footer-a_LOC</p></ac:rich-text-body></ac:structured-macro>
        <h2>Tips</h2><ul><li><strong>Use sentence case</strong></li><li>NORDVPN</li></ul>
        <p><strong>Button:</strong></p><p><strong>Blue (#3E5FFF) in transactional</strong></p><p><a href="https://x.test">Figma</a></p>`),
    ).toEqual([]);
  });

  it("finds an empty heading at the end of a part titled in bold capitals", () => {
    expect(gaps(`<p><strong>COPY:</strong></p><h2>Validation</h2><p><strong>DESIGN</strong></p><p>Pictures show the app in use and never a stock photo of a person.</p>`)).toEqual(["Validation: empty"]);
  });

  it("counts a code block as content, and leaves out the table of contents and its settings", () => {
    expect(
      gaps(`<h2>Footers</h2><ac:structured-macro ac:name="code"><ac:parameter ac:name="wrap">true</ac:parameter><ac:plain-text-body><![CDATA[{{content_blocks.\${V-footer_LOC}}}]]></ac:plain-text-body></ac:structured-macro>
        <h2>Contents</h2><ac:structured-macro ac:name="toc"><ac:parameter ac:name="style">none</ac:parameter></ac:structured-macro>`),
    ).toEqual(["Contents: empty"]);
  });
});

describe("a page's report", () => {
  const footers = { footerBlocks: ["V-footer-a_LOC"] };
  const current = teamRules.parse({
    all: footers,
    sources: [{ section: "footerBlocks", scope: "all", title: "Knowledge base (General)", origin: { kind: "confluence", pageId: "1", version: 1 }, importedAt: "2026-12-16", importedBy: "An admin" }],
  });
  const rule = (r: ReturnType<typeof pageReport>, section: string) => r.rules.find((x) => x.section === section);

  it("tells a rule in use from one that waits for an admin", () => {
    const page = { title: "Knowledge base (General)", html: "", origin };
    expect(rule(pageReport(page, read(footers), current, [VPN, PASS]), "footerBlocks")).toMatchObject({ state: "inUse" });
    expect(rule(pageReport(page, read({ footerBlocks: ["V-footer-b_LOC"] }), current, [VPN, PASS]), "footerBlocks")).toMatchObject({ state: "waiting" });
  });

  it("says whose rules a product uses when its own page has none, and which colour is missing", () => {
    const report = pageReport({ title: "Knowledge base (Pass)", html: "", origin }, read({ buttonColours: { transactional: null, marketing: "#00CFB6" } }), current, [VPN, PASS]);
    expect(report.appliesTo).toBe("NordPass");
    expect(rule(report, "footerBlocks")).toEqual({ section: "footerBlocks", state: "absent", instead: 'NordPass campaigns use the ones saved from "Knowledge base (General)".' });
    expect(rule(report, "naming")).toMatchObject({ state: "absent", instead: "NordPass campaigns have no saved rule for this, from any page." });
    expect(rule(report, "buttonColours")).toMatchObject({ missing: "The page gives no button colour for transactional emails." });
  });

  it("keeps rules saved from this version of the page in use when the AI words them differently, and shows the saved ones", () => {
    const naming = RULE_GUIDES.naming.reads.naming!;
    const saved = { ...naming, parts: naming.parts.map((p) => ({ ...p, optional: false })) };
    const reworded = { ...naming, parts: naming.parts.map((p) => ({ ...p, note: "Reworded" })) };
    const rules = (version: number) =>
      teamRules.parse({ all: { naming: saved }, sources: [{ section: "naming", scope: "all", title: "General", origin: { ...origin, version }, importedAt: "2026-12-16", importedBy: "An admin" }] });
    const report = pageReport({ title: "General", html: "", origin }, read({ naming: reworded }), rules(2), []);
    expect(rule(report, "naming")).toMatchObject({ state: "inUse" });
    expect(report.shown.naming).toEqual(saved);
    expect(rule(pageReport({ title: "General", html: "", origin }, read({ naming: reworded }), rules(1), []), "naming")).toMatchObject({ state: "waiting" });
  });

  it("does not ask for a colour the rules for all products give", () => {
    const all = teamRules.parse({ all: { buttonColours: { transactional: "#3E5FFF", marketing: null } } });
    const report = pageReport({ title: "Knowledge base (VPN)", html: "", origin }, read({ buttonColours: { transactional: null, marketing: "#E02F1F" } }), all, [VPN]);
    expect(rule(report, "buttonColours")).toMatchObject({ missing: null });
  });

  it("reports naming rules that can't be saved, and a product the app does not have", () => {
    const naming = { ...RULE_GUIDES.naming.reads.naming!, examples: [] };
    const report = pageReport({ title: "Knowledge base (Locker)", html: "", origin }, read({ naming }, namingProblems(naming)), current, [VPN, PASS]);
    expect(report.appliesTo).toBeNull();
    expect(rule(report, "naming")).toMatchObject({ state: "blocked", problems: ["The page gives no example name to check these rules against."] });
  });

  it("tells the page's writer what is wrong with its examples, and where the AI's voice comes from without one", () => {
    const html = `<h2>Copy examples</h2><table><tbody><tr><th>Topic</th><th>Good</th></tr><tr><td>Subject</td><td></td></tr></tbody></table>`;
    const naming = RULE_GUIDES.naming.reads.naming!;
    const report = pageReport({ title: "Knowledge base (VPN)", html, origin }, read({ naming }, ['In the examples table under "Copy examples", "Subject" has no good example.']), current, [VPN]);
    expect(rule(report, "examples")).toEqual({ section: "examples", state: "blocked", problems: ['In the examples table under "Copy examples", "Subject" has no good example.'] });
    expect(rule(report, "naming"), "a problem with the examples is not the naming rules'").toMatchObject({ state: "waiting" });
    expect(rule(report, "voice")).toMatchObject({ state: "absent", instead: "NordVPN campaigns use the voice charter in Settings, as no page gives one." });
    expect(rule(report, "visualGuidance")).toMatchObject({ state: "absent", instead: "NordVPN campaigns use the visual rules in Settings, as no page gives one." });
  });

  it("tells a cleared list that still has saved entries, waiting, from one nothing is saved for, in use", () => {
    const links = teamRules.parse({ products: { vpn: { allowedLinks: ["https://nordvpn.com"] } } });
    const page = { title: "Knowledge base (VPN)", html: "", origin };
    expect(rule(pageReport(page, read({ allowedLinks: [] }), links, [VPN]), "allowedLinks")).toMatchObject({ state: "waiting" });
    expect(rule(pageReport(page, read({ allowedLinks: [] }), current, [VPN]), "allowedLinks")).toMatchObject({ state: "inUse" });
    expect(rule(pageReport(page, read({}), links, [VPN]), "allowedLinks"), "a page without the table leaves the saved ones be").toMatchObject({ state: "absent" });
  });

  it("lists the headings the app does not read, but not the ones it does", () => {
    const html = "<h2>Copy rules</h2><p>Short sentences.</p><h2>Footers</h2><p>V-footer-a_LOC</p><h2>Colors</h2><p>Blue</p><h2>Spacing</h2><p>32px</p><h2>Invoice emails</h2><p>Monthly.</p><h2>Notes / disclaimers</h2><p>Terms apply.</p>";
    expect(pageReport({ title: "General", html, origin }, read(footers), current, []).notRead).toEqual([
      { id: "copy", headings: ["Copy rules"] },
      { id: "notes", headings: ["Notes / disclaimers"] },
      { id: "layout", headings: ["Spacing"] },
    ]);
  });

  it("lists copy and design headings other than the read ones as not read, naming the ones that are", () => {
    const html =
      "<h2>Voice</h2><p>Calm.</p><h2>Copy guidelines</h2><p>Short sentences.</p><h2>Visual guidance</h2><p>One benefit.</p><h2>Design rules</h2><p>No gradients.</p>";
    const { notRead } = pageReport({ title: "General", html, origin }, read(footers), current, []);
    expect(notRead).toEqual([
      { id: "copy", headings: ["Copy guidelines"] },
      { id: "visuals", headings: ["Design rules"] },
    ]);
    const say = (id: string) => NOT_READ.find((t) => t.id === id)!.instead;
    expect(say("copy")).toMatch(/“Voice”.*“Tone of voice”/);
    expect(say("visuals")).toMatch(/“Visual guidance” or “Visual guidelines”/);
  });
});
