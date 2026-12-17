import { describe, expect, it } from "vitest";
import { runGuardrails } from "@/server/guardrails";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { checkTeamRules, guardrailsFor, sendOf } from "@/server/guardrails/team";
import { readCheckTables } from "@/server/rules/check-tables";
import { readGuidance } from "@/server/rules/guidance";
import {
  checkExampleProblems,
  describeCheck,
  findPhrase,
  PAGE_LIMIT_KEYS,
  PAGE_LIMITS,
  teamCheck,
  teamRuleId,
  type TeamCheck,
} from "@/lib/rules/team-checks";
import { ruleLabel } from "@/lib/rules/rule-states";
import { limitConflicts, limitNotices, NO_RULES, parseTeamRules, rulesFor, ruleStatesFor, sectionCleared, teamRules } from "@/lib/rules/team-rules";
import { copyPayload, type CopyPayload, type EmailCopy } from "@/lib/schemas/copy";
import { heypoloEmail, heypoloFacts } from "./fixtures";

const table = (head: string[], ...rows: string[][]) =>
  `<table><tbody><tr>${head.map((h) => `<th><p>${h}</p></th>`).join("")}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c.includes("<") ? c : `<p>${c}</p>`}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

const CHECK_HEAD = ["Rule", "Check", "Field", "When", "Values", "Good", "Not this", "Why"];

const check = (over: Partial<TeamCheck> = {}): TeamCheck =>
  teamCheck.parse({
    id: teamRuleId(over.name ?? "No lifetime promises"),
    name: "No lifetime promises",
    kind: "mustNotContain",
    field: "subject",
    values: ["lifetime"],
    good: "Your VPN ends in 3 days",
    notThis: "Lifetime protection",
    ...over,
  });

const f = (text: string) => ({ text, source: "human" as const, status: "draft" as const, locked: false, lastEditedBy: null });
const emailBody = () => (heypoloEmail() as EmailCopy).body;

describe("reading phrase lists and allowed links from a page's tables", () => {
  it("reads each list from the column named for it, one entry per line, without repeats", () => {
    const html = `<h2>Claims</h2>${table(["Banned phrases", "Why"], ["100% secure", "Nobody can promise it."], ["<p>unhackable</p><p>Unhackable</p>", ""], ["risk-free<br/>no logs whatsoever", ""])}
      <h2>Deliverability</h2>${table(["Spam words", "Disclaimer wording"], ["act now", "automatically renews"], ["", "Prices may appear in a different currency"])}
      ${table(["Allowed links"], ["nordvpn.com"], ["https://support.nordvpn.com/billing"], ["<p><a href=\"https://nordvpn.com/pricing\">https://nordvpn.com/pricing</a></p>"])}`;
    const { found, problems } = readCheckTables(html);
    expect(problems).toEqual([]);
    expect(found).toEqual({
      bannedPhrases: ["100% secure", "unhackable", "risk-free", "no logs whatsoever"],
      warningPhrases: ["act now"],
      disclaimerWording: ["automatically renews", "Prices may appear in a different currency"],
      allowedLinks: ["https://nordvpn.com", "https://support.nordvpn.com/billing", "https://nordvpn.com/pricing"],
      checks: null,
      limits: null,
    });
  });

  it("refuses a link that is not https, not a link, or a working site, quoting the page", () => {
    const html = `<h2>Links</h2>${table(["Allowed links"], ["http://nordvpn.com"], ["see the brand book"], ["https://docs.google.com/document/d/1"], ["nordpass.com"])}`;
    const { found, problems } = readCheckTables(html);
    expect(problems.map((p) => [p.section, p.text])).toEqual([
      ["allowedLinks", 'In the "Allowed links" column under "Links", "http://nordvpn.com" is not an https link; only https links can be allowed.'],
      ["allowedLinks", 'In the "Allowed links" column under "Links", "see the brand book" is not a link or a site.'],
      ["allowedLinks", 'In the "Allowed links" column under "Links", "https://docs.google.com/document/d/1" is an internal or working site, which customer copy may never link to.'],
    ]);
    expect(found.allowedLinks).toEqual(["https://nordpass.com"]);
  });

  it("refuses an entry too long to be a phrase, and too many entries", () => {
    const long = "x".repeat(201);
    expect(readCheckTables(table(["Banned phrases"], [long])).problems.map((p) => p.text)).toEqual([
      `In the "Banned phrases" column at the top of the page, "${"x".repeat(60)}…" is 201 characters; keep each under 200.`,
    ]);
    const many = Array.from({ length: 201 }, (_, i) => [`phrase ${i}`]);
    expect(readCheckTables(table(["Warning phrases"], ...many)).problems.map((p) => p.text)).toEqual([
      'The page lists 201 entries under "Warning phrases"; the app reads up to 200.',
    ]);
  });

  it("reads a list or checks table left with only its first row as clearing it, and leaves a missing one be", () => {
    const { found, problems } = readCheckTables(`<h2>Links</h2>${table(["Allowed links", "What it is"])}<h2>Checks</h2>${table(CHECK_HEAD)}${table(["Banned phrases"], ["", ""])}`);
    expect(problems).toEqual([]);
    expect(found).toEqual({ bannedPhrases: [], warningPhrases: null, allowedLinks: [], disclaimerWording: null, checks: [], limits: null });
    expect(sectionCleared({ ...NO_RULES.all, ...found }, "allowedLinks")).toBe(true);
    expect(sectionCleared({ ...NO_RULES.all, ...found }, "warningPhrases")).toBe(false);
  });

  it("does not read a table whose every entry is refused as clearing it: the page has something to fix", () => {
    const { found, problems } = readCheckTables(table(["Allowed links"], ["http://nordvpn.com"]));
    expect(found.allowedLinks).toBeNull();
    expect(problems).toHaveLength(1);
    const refused = readCheckTables(table(CHECK_HEAD, ["", "Must rhyme", "Subject", "", "x", "a", "b", ""]));
    expect(refused.found.checks).toBeNull();
    expect(refused.problems).toHaveLength(1);
  });

  it("reads nothing from a page without such tables", () => {
    expect(readCheckTables(`<h2>Voice</h2><p>Calm.</p>${table(["Topic", "Good"], ["Subject", "Calm"])}`)).toEqual({
      found: { bannedPhrases: null, warningPhrases: null, allowedLinks: null, disclaimerWording: null, checks: null, limits: null },
      problems: [],
    });
  });
});

describe("reading the team's checks from a page", () => {
  it("reads each row as a check of a fixed kind, with its own id, condition and examples", () => {
    const html = `<h2>Checks</h2>${table(
      CHECK_HEAD,
      ["No lifetime promises", "Must not contain", "Subject line", "Marketing emails", "lifetime; forever", "Your VPN ends in 3 days", "Lifetime protection, today only", "We can't promise it."],
      ["Offer names the plan", "Must include", "Offer", "Email, Reminder 1", "<p>plan</p><p>subscription</p>", "Get the 2-year plan for $3.39/month", "Only $3.39/month", ""],
      ["Short push title", "Max characters", "Title", "Push notifications", "30", "Your VPN ends today", "Your NordVPN subscription ends today, renew now", ""],
      ["Short body", "Maximum words", "Body", "", "60", "Keep your plan.", `${"word ".repeat(61).trim()}`, ""],
    )}`;
    const { found, problems } = readCheckTables(html);
    expect(problems).toEqual([]);
    expect(found.checks!.map((c) => [c.id, c.kind, c.field, c.when, c.values, c.limit])).toEqual([
      ["team:no-lifetime-promises", "mustNotContain", "subject", { messageTypes: ["marketing"], channels: ["email"], sends: [] }, ["lifetime", "forever"], null],
      ["team:offer-names-the-plan", "mustContain", "offerLine", { messageTypes: [], channels: ["email"], sends: ["reminder"] }, ["plan", "subscription"], null],
      ["team:short-push-title", "maxLength", "header", { messageTypes: [], channels: ["push"], sends: [] }, [], 30],
      ["team:short-body", "maxWords", "body", { messageTypes: [], channels: [], sends: [] }, [], 60],
    ]);
    expect(found.checks![0]).toMatchObject({ name: "No lifetime promises", good: "Your VPN ends in 3 days", notThis: "Lifetime protection, today only", why: "We can't promise it." });
    expect(readGuidance(html).found.examples, "a checks table is not an examples table").toBeNull();
  });

  it("refuses a check that flags its own good example or lets its not-this example through, in the page's words", () => {
    const html = `<h2>Copy checks</h2>${table(
      CHECK_HEAD,
      ["No free", "Must not contain", "Body", "", "free", "Free VPN for a year", "Freedom online", ""],
      ["Sign-off", "Must contain", "Any text", "", "Stay safe", "Stay safe!", "Stay safe!", ""],
      ["Fine", "Must not contain", "CTA", "", "click", "Renew now", "Click here", ""],
    )}`;
    const { found, problems } = readCheckTables(html);
    expect(problems.map((p) => p.text)).toEqual([
      'In the checks table under "Copy checks", "No free" flags its own good example: "Free VPN for a year".',
      'In the checks table under "Copy checks", "No free" does not catch its own not-this example: "Freedom online".',
      'In the checks table under "Copy checks", "Sign-off" does not catch its own not-this example: "Stay safe!".',
    ]);
    expect(found.checks!.map((c) => c.name)).toEqual(["Fine"]);
  });

  it("refuses rows the app cannot run, saying what to write instead", () => {
    const html = `<h2>Checks</h2>${table(
      CHECK_HEAD,
      ["", "Must contain", "Body", "", "plan", "a plan", "none", ""],
      ["Be nice", "Must be polite", "Body", "", "", "Hello", "Oi", ""],
      ["Footer words", "Must not contain", "Footer", "", "x", "a", "x", ""],
      ["Fridays", "Must not contain", "Body", "Fridays", "x", "a", "x", ""],
      ["Empty", "Must not contain", "Body", "", "", "a", "x", ""],
      ["Count", "Maximum words", "Body", "", "forty", "a", "b c", ""],
      ["Huge", "Maximum characters", "Body", "", "5000", "a", "b", ""],
      ["No bad", "Must not contain", "Body", "", "x", "a", "", ""],
      ["Twice", "Must not contain", "Body", "", "x", "a", "x", ""],
      ["twice!", "Must not contain", "Subject", "", "y", "a", "y", ""],
    )}`;
    const { found, problems } = readCheckTables(html);
    const where = 'In the checks table under "Checks", ';
    expect(problems.map((p) => p.text)).toEqual([
      `${where}a row has no rule name: "Must contain".`,
      `${where}"Be nice" has the check "Must be polite", which the app does not know. Use one of: Must not contain, Must contain, Maximum characters, Maximum words.`,
      `${where}"Footer words" is for "Footer", which the app does not know. Use one of: Subject, Pre-header, Header, Body, Offer line, CTA, Copy on the visual, Any text.`,
      `${where}"Fridays" applies when "Fridays", which the app does not know. Use message types (Transactional, Marketing), channels (Email, Push, In-app, Content card, Banner) or sends (Main, Reminder).`,
      `${where}"Empty" lists no words to look for in its Values column.`,
      `${where}"Count" needs one whole number in its Values column, such as 40.`,
      `${where}"Huge" sets 5000 characters; the app allows 1 to 1000.`,
      `${where}"No bad" has no not-this example. Each check needs both, so the app can test it.`,
      `${where}"twice!" is a second rule with that name. Give each rule its own name.`,
    ]);
    expect(problems.every((p) => p.section === "checks")).toBe(true);
    expect(found.checks!.map((c) => c.id)).toEqual(["team:twice"]);
  });

  it("names the columns a checks table is missing", () => {
    expect(readCheckTables(`<h2>Checks</h2>${table(["Rule", "Check", "Values", "Good"], ["A", "Must contain", "x", "x"])}`).problems.map((p) => p.text)).toEqual([
      'The checks table under "Checks" has no Field or Not this column. Name its columns Rule, Check, Field, When, Values, Good, Not this and Why; When and Why can be left empty.',
    ]);
  });

  it("caps how many checks a page gives", () => {
    const rows = Array.from({ length: 41 }, (_, i) => [`Check ${i}`, "Must not contain", "Body", "", "nope", "fine", "nope", ""]);
    expect(readCheckTables(table(CHECK_HEAD, ...rows)).problems.map((p) => p.text)).toEqual([
      "The page has 41 checks; the app reads up to 40. Keep the ones that matter most.",
    ]);
  });

  it("finds a phrase as whole words, in any case, and a phrase of marks anywhere", () => {
    expect(findPhrase("Get it FREE today", "free")).toBe(true);
    expect(findPhrase("Freedom online", "free")).toBe(false);
    expect(findPhrase("Price: $$$!", "$$$")).toBe(true);
    expect(findPhrase("risk-free trial", "risk-free")).toBe(true);
    expect(findPhrase("Stay safe!", "Stay safe!")).toBe(true);
  });

  it("names a check's id after its name, and labels it so", () => {
    expect(teamRuleId("No “lifetime” promises!")).toBe("team:no-lifetime-promises");
    expect(ruleLabel("team:no-lifetime-promises")).toBe("No lifetime promises");
    expect(describeCheck(check({ when: { messageTypes: ["marketing"], channels: [], sends: ["reminder"] } }))).toBe(
      "The subject must not contain “lifetime”. Only for: Marketing, Reminder.",
    );
    expect(checkExampleProblems(check())).toEqual([]);
  });
});

describe("reading limits from a page", () => {
  it("reads each limit by the name the app gives it", () => {
    const html = `<h2>Limits</h2>${table(["Limit", "Value"], ["Subject, maximum characters", "60"], ["email body maximum words", "80"], ["", ""])}`;
    expect(readCheckTables(html)).toMatchObject({ found: { limits: { subjectMax: 60, bodyWordsMax: 80 } }, problems: [] });
  });

  it("refuses a value outside the app's range, naming the range, and every other mistake in the page's words", () => {
    const html = `<h2>Limits</h2>${table(
      ["Limit", "Value"],
      ["Subject, maximum characters", "200"],
      ["Subject length", "60"],
      ["Pre-header, maximum characters", "about 90"],
      ["Bullets, maximum", "3"],
      ["Bullets, maximum", "2"],
      ["Email body, minimum words", "90"],
      ["Email body, maximum words", "40"],
    )}`;
    const { found, problems } = readCheckTables(html);
    expect(problems.map((p) => [p.section, p.text])).toEqual([
      ["limits", 'In the limits table under "Limits", "Subject, maximum characters" is 200; the app allows 30 to 100.'],
      ["limits", `In the limits table under "Limits", "Subject length" is not a limit the app has. Use one of: ${PAGE_LIMIT_KEYS.map((k) => `"${PAGE_LIMITS[k].label}"`).join(", ")}.`],
      ["limits", 'In the limits table under "Limits", "Pre-header, maximum characters" is "about 90"; write a whole number.'],
      ["limits", 'In the limits table under "Limits", "Bullets, maximum" is set twice.'],
      ["limits", '"Email body, minimum words" (90) is above "Email body, maximum words" (40).'],
    ]);
    expect(found.limits).toEqual({ bulletsMax: 3, bodyWordsMin: 90, bodyWordsMax: 40 });
  });

  it("has a range for every limit that holds the app's own default", () => {
    for (const k of PAGE_LIMIT_KEYS) {
      expect(DEFAULT_LIMITS[k], k).toBeGreaterThanOrEqual(PAGE_LIMITS[k].min);
      expect(DEFAULT_LIMITS[k], k).toBeLessThanOrEqual(PAGE_LIMITS[k].max);
    }
  });
});

describe("lists, checks and limits kept with the team rules", () => {
  const products = [{ id: "vpn", name: "NordVPN", slug: "nordvpn" }];

  it("read a save from before them as none given", () => {
    const old = { all: { naming: null, footerBlocks: ["footer_a"], buttonColours: null, voice: "Calm." }, products: {}, sources: [] };
    const parsed = parseTeamRules(old, products)!;
    expect(parsed.all).toMatchObject({ bannedPhrases: null, warningPhrases: null, allowedLinks: null, disclaimerWording: null, checks: null, limits: null });
    expect(rulesFor(parsed, "vpn")).toMatchObject({ bannedPhrases: null, checks: [], limits: null });
  });

  it("leave out a stored check or limit the app no longer runs, instead of failing every rule", () => {
    const stored = {
      all: {
        checks: [check(), { ...check({ name: "Retired" }), kind: "mustRhyme" }],
        limits: { subjectMax: 60, subjectTarget: 500, retiredLimit: 3 },
      },
      products: {},
      sources: [],
      ruleStates: { all: { "team:no-lifetime-promises": "block", "team:retired": "advise", "not a rule": "block" }, products: {} },
    };
    const parsed = parseTeamRules(stored, products)!;
    expect(parsed.all.checks!.map((c) => c.id)).toEqual(["team:no-lifetime-promises"]);
    expect(parsed.all.limits).toEqual({ subjectMax: 60 });
    expect(parsed.ruleStates.all, "a team check's state is kept while its page does not list it").toEqual({ "team:no-lifetime-promises": "block", "team:retired": "advise" });
  });

  it("give a product its own list in place of the General page's, checks by rule, and limits one by one", () => {
    const rules = teamRules.parse({
      all: {
        bannedPhrases: ["guaranteed"],
        warningPhrases: ["act now"],
        checks: [check(), check({ name: "Short subject", kind: "maxLength", values: [], limit: 60, notThis: "x".repeat(61) })],
        limits: { subjectMax: 60, bodyWordsMax: 80 },
      },
      products: {
        vpn: {
          bannedPhrases: ["unhackable"],
          checks: [check({ name: "Short subject", kind: "maxLength", values: [], limit: 40, notThis: "x".repeat(41) })],
          limits: { subjectMax: 50 },
        },
      },
    });
    const vpn = rulesFor(rules, "vpn");
    expect(vpn).toMatchObject({ bannedPhrases: ["unhackable"], warningPhrases: ["act now"], allowedLinks: null, limits: { subjectMax: 50, bodyWordsMax: 80 } });
    expect(vpn.checks.map((c) => [c.id, c.limit])).toEqual([
      ["team:short-subject", 40],
      ["team:no-lifetime-promises", null],
    ]);
    expect(rulesFor(rules, "pass")).toMatchObject({ bannedPhrases: ["guaranteed"], limits: { subjectMax: 60, bodyWordsMax: 80 } });
  });

  it("keep a lower limit from one page from landing above an upper one from another, and say so at save", () => {
    // The General page aims subjects at 70 characters; the NordVPN page caps them at 40.
    const rules = parseTeamRules({ all: { limits: { subjectTarget: 70 } }, products: { vpn: { limits: { subjectMax: 40 } } }, sources: [] }, products)!;
    expect(rulesFor(rules, "vpn").limits).toEqual({ subjectTarget: 40, subjectMax: 40 });
    expect(rulesFor(rules, "pass").limits).toEqual({ subjectTarget: 70 });
    expect(limitConflicts(rules, DEFAULT_LIMITS, products)).toEqual([
      "For NordVPN campaigns, the General page sets “Subject, target characters” to 70, and NordVPN's page sets “Subject, maximum characters” to 40. “Subject, target characters” can't be more than “Subject, maximum characters”, so nothing was saved. Change one of the two numbers, then save again.",
    ]);
    // Pages are named by their titles once saved, and the admin is told which number campaigns get instead.
    const source = (scope: string, title: string) => ({ section: "limits" as const, scope, title, origin: { kind: "confluence" as const, pageId: scope, version: 1 }, importedAt: "2026-12-17", importedBy: "An admin" });
    const titled = { ...rules, sources: [source("all", "Knowledge base (General)"), source("vpn", "Knowledge base (VPN)")] };
    expect(limitNotices(titled, DEFAULT_LIMITS, products, "vpn")).toEqual([
      "NordVPN campaigns use 40 for “Subject, target characters”, not the 70 the page \"Knowledge base (General)\" sets: the page \"Knowledge base (VPN)\" sets “Subject, maximum characters” to 40, and “Subject, target characters” can't be more than that. Change one of the two numbers so they agree.",
    ]);
    expect(limitNotices(titled, DEFAULT_LIMITS, products, "all"), "the General page's limits are in order with Settings").toEqual([]);
    // A page's maximum below the target in Settings is as far out of order.
    const low = teamRules.parse({ all: { limits: { subjectMax: 40 } } });
    expect(limitConflicts(low, DEFAULT_LIMITS, products)).toEqual([
      "For every product's campaigns, Guardrail limits in Settings sets “Subject, target characters” to 50, and the General page sets “Subject, maximum characters” to 40. “Subject, target characters” can't be more than “Subject, maximum characters”, so nothing was saved. Change one of the two numbers, then save again.",
    ]);
    expect(limitNotices(low, DEFAULT_LIMITS, products, "all")).toHaveLength(1);
    expect(limitNotices(low, DEFAULT_LIMITS, products, "vpn"), "said once, under the General page").toEqual([]);
    expect(limitConflicts(NO_RULES, { ...DEFAULT_LIMITS, subjectTarget: 90 }, products), "Settings on its own is not a page's to answer for").toEqual([]);
  });
});

describe("the guardrails with the team's lists and limits", () => {
  const settings = { limits: DEFAULT_LIMITS, lexicons: DEFAULT_LEXICONS };

  it("use the lists and limits in Settings, unchanged, when no page gives any", () => {
    const g = guardrailsFor({ ...settings, teamRules: NO_RULES }, "vpn");
    expect(g).toEqual({ limits: DEFAULT_LIMITS, lexicons: DEFAULT_LEXICONS, allowedLinks: [], disclaimerWording: null, teamChecks: [], ruleStates: {} });
    for (const payload of [heypoloEmail(), heypoloEmail({ body: { ...emailBody(), opening: f("Act now, it is guaranteed!!") } })])
      expect(JSON.stringify(runGuardrails(payload, heypoloFacts, {}, g))).toBe(JSON.stringify(runGuardrails(payload, heypoloFacts)));
  });

  it("use a product's phrase lists in place of the ones in Settings", () => {
    const rules = teamRules.parse({ products: { vpn: { bannedPhrases: ["surveillance"], warningPhrases: ["creepy"] } } });
    const findings = runGuardrails(
      heypoloEmail({ subjectOptions: [f("Guaranteed family safety")] }),
      heypoloFacts,
      {},
      guardrailsFor({ ...settings, teamRules: rules }, "vpn"),
    );
    const words = findings.filter((x) => x.rule === "banned_phrase" || x.rule === "spam_lexicon").map((x) => [x.rule, x.span]);
    expect(words).toEqual([
      ["banned_phrase", "surveillance"],
      ["spam_lexicon", "creepy"],
    ]);
    const other = runGuardrails(heypoloEmail({ subjectOptions: [f("Guaranteed family safety")] }), heypoloFacts, {}, guardrailsFor({ ...settings, teamRules: rules }, "pass"));
    expect(other.filter((x) => x.rule === "banned_phrase").map((x) => x.span), "another product keeps the list in Settings").toEqual(["guaranteed"]);
  });

  it("let a product's copy carry its allowed links without the fact sheet, and nothing else", () => {
    const rules = teamRules.parse({ products: { vpn: { allowedLinks: ["https://nordvpn.com"] } } });
    const closing = (text: string) => heypoloEmail({ body: { ...emailBody(), closing: f(text) } });
    const urlFindings = (payload: CopyPayload, product: string) =>
      runGuardrails(payload, heypoloFacts, {}, guardrailsFor({ ...settings, teamRules: rules }, product)).filter((x) => x.rule === "url_allowlist").map((x) => x.span);
    expect(urlFindings(closing("Read more on nordvpn.com or https://nordvpn.com/pricing."), "vpn")).toEqual([]);
    expect(urlFindings(closing("Read more on nordpass.com or https://nordvpn.com/pricing."), "pass")).toEqual(["nordpass.com", "https://nordvpn.com/pricing"]);
    expect(urlFindings(closing("Read more on nordpass.com."), "vpn")).toEqual(["nordpass.com"]);
  });

  it("use a page's disclaimer wording in place of the app's own", () => {
    const rules = teamRules.parse({ products: { vpn: { disclaimerWording: ["Prices may appear in a different currency"] } } });
    const closing = heypoloEmail({ body: { ...emailBody(), closing: f("Prices may appear in a different currency. Terms and conditions apply.") } });
    const legal = (product: string) =>
      runGuardrails(closing, heypoloFacts, {}, guardrailsFor({ ...settings, teamRules: rules }, product)).filter((x) => x.rule === "disclaimer_in_body").map((x) => x.span);
    expect(legal("vpn")).toEqual(["Prices may appear in a different currency"]);
    expect(legal("pass")).toEqual(["terms and conditions"]);
  });

  it("bring a page's lower limit down to an upper one from another page or Settings, and leave Settings on its own as it is", () => {
    const rules = teamRules.parse({ all: { limits: { subjectTarget: 70 } }, products: { vpn: { limits: { subjectMax: 40 } } } });
    expect(guardrailsFor({ ...settings, teamRules: rules }, "vpn").limits).toEqual({ ...DEFAULT_LIMITS, subjectTarget: 40, subjectMax: 40 });
    expect(guardrailsFor({ ...settings, teamRules: rules }, "pass").limits).toEqual({ ...DEFAULT_LIMITS, subjectTarget: 70 });
    const below = teamRules.parse({ products: { vpn: { limits: { subjectMax: 40 } } } });
    expect(guardrailsFor({ ...settings, teamRules: below }, "vpn").limits).toMatchObject({ subjectTarget: 40, subjectMax: 40 });
    const own = { ...DEFAULT_LIMITS, subjectTarget: 90 };
    expect(guardrailsFor({ ...settings, limits: own, teamRules: NO_RULES }, "vpn").limits).toEqual(own);
  });

  it("use a product's limits in place of the ones in Settings", () => {
    const rules = teamRules.parse({ products: { vpn: { limits: { subjectMax: 30 } } } });
    const subject = heypoloEmail({ subjectOptions: [f("Family safety with more transparency today")] });
    const rule = (product: string) => runGuardrails(subject, heypoloFacts, {}, guardrailsFor({ ...settings, teamRules: rules }, product)).find((x) => x.rule.startsWith("subject_"));
    expect(rule("vpn")).toMatchObject({ rule: "subject_max_chars", level: "fail", detail: "Subject is 42 characters; the hard limit is 30." });
    expect(rule("pass")).toBeUndefined();
  });
});

describe("the runner with the team's checks", () => {
  const lifetime = check({ name: "No lifetime promises", values: ["lifetime", "forever"] });
  const email = heypoloEmail({ subjectOptions: [f("Lifetime family safety")] });
  const run = (payload: CopyPayload, checks: TeamCheck[], states: Record<string, "off" | "advise" | "block"> = {}, ctx = {}) =>
    runGuardrails(payload, heypoloFacts, ctx, { teamChecks: checks, ruleStates: states }).filter((x) => x.rule.startsWith("team:"));

  it("advise by default, with the good example beside the finding", () => {
    expect(run(email, [lifetime])).toEqual([
      {
        rule: "team:no-lifetime-promises",
        level: "warn",
        detail: "No lifetime promises: the subject has “lifetime”.",
        fieldPath: "subjectOptions.0",
        span: "lifetime",
        example: "Your VPN ends in 3 days",
      },
    ]);
  });

  it.each([
    ["advise", "warn"],
    ["block", "fail"],
  ] as const)("take the level an admin's %s state gives them", (state, level) => {
    expect(run(email, [lifetime], { [lifetime.id]: state }).map((x) => x.level)).toEqual([level]);
  });

  it("report nothing when an admin turns one off, and leave the others alone", () => {
    const sale = check({ name: "No sale", values: ["safety"], good: "Plan", notThis: "Safety" });
    expect(run(email, [lifetime, sale], { [lifetime.id]: "off" }).map((x) => x.rule)).toEqual(["team:no-sale"]);
  });

  it("read the field each check names, in each channel that has it", () => {
    const body = check({ name: "No surveillance", field: "body", values: ["surveillance"] });
    const any = check({ name: "No creepy", field: "any", values: ["creepy"] });
    const offer = check({ name: "Plan named", kind: "mustContain", field: "offerLine", values: ["plan"], good: "the plan", notThis: "the price" });
    const words = check({ name: "Short title", kind: "maxWords", field: "header", values: [], limit: 3, good: "One two three", notThis: "One two three four" });
    expect(run(email, [body, any, offer, words]).map((x) => [x.rule, x.fieldPath, x.span])).toEqual([
      ["team:no-surveillance", "body", "surveillance"],
      ["team:no-creepy", "body.paragraphs.1", "creepy"],
      ["team:plan-named", "body.offerLine", undefined],
      ["team:short-title", "header", undefined],
    ]);
    const push = copyPayload.parse({ channel: "push", title: f("Your family safety app is ready"), body: f("No creepy tracking.") });
    expect(run(push, [body, any, offer, words]).map((x) => [x.rule, x.fieldPath])).toEqual([
      ["team:no-creepy", "body"],
      ["team:short-title", "title"],
    ]);
  });

  it("read any text as the lines that are sent and can be changed: the chosen subject only, and no library line", () => {
    const team = check({ name: "No team", field: "any", values: ["team"], good: "Stay safe!", notThis: "The team" });
    const lib = { ...f("Stay safe!\nThe NordVPN team"), source: "library" as const, locked: true };
    const signed = heypoloEmail({ body: { ...emailBody(), signature: lib } });
    expect(run(signed, [team])).toEqual([]);
    const bySomeone = heypoloEmail({ body: { ...emailBody(), signature: f("Stay safe!\nThe NordVPN team") } });
    expect(run(bySomeone, [team]).map((x) => x.fieldPath)).toEqual(["body.signature"]);

    const plan = check({ name: "Plan named", kind: "mustContain", field: "any", values: ["2-year plan"], good: "The 2-year plan", notThis: "The plan" });
    const options = heypoloEmail({ subjectOptions: [f("Family safety today"), f("Your 2-year plan")], subjectChosen: 0 });
    expect(run(options, [plan]).map((x) => x.rule), "an option left aside is not sent").toEqual(["team:plan-named"]);
    expect(run({ ...options, subjectChosen: 1 } as CopyPayload, [plan])).toEqual([]);
    const lifetimeAside = heypoloEmail({ subjectOptions: [f("Family safety today"), f("Lifetime family safety")], subjectChosen: 0 });
    expect(run(lifetimeAside, [check({ field: "any", values: ["lifetime"] })])).toEqual([]);
  });

  it("ask for words that must be somewhere in all the copy once, not in every line", () => {
    const signOff = check({ name: "Sign-off", kind: "mustContain", field: "any", values: ["Stay safe"], good: "Stay safe!", notThis: "Bye" });
    expect(run(email, [signOff])).toEqual([]);
    const bare = heypoloEmail({ body: { ...emailBody(), signature: f("The NordVPN team") } });
    expect(run(bare, [signOff]).map((x) => [x.rule, x.fieldPath, x.detail])).toEqual([["team:sign-off", undefined, "Sign-off: the copy has none of “Stay safe”."]]);
  });

  it("apply only where their condition says: message type, channel and send", () => {
    const marketingReminders = check({ when: { messageTypes: ["marketing"], channels: ["email"], sends: ["reminder"] }, values: ["lifetime"] });
    const fired = (ctx: object) => run(email, [marketingReminders], {}, ctx).length;
    expect(fired({ messageType: "marketing", send: "reminder" })).toBe(1);
    expect(fired({ messageType: "transactional", send: "reminder" })).toBe(0);
    expect(fired({ messageType: "marketing", send: "main" })).toBe(0);
    expect(fired({}), "a condition the cell cannot answer does not apply").toBe(0);
    const pushOnly = check({ when: { messageTypes: [], channels: ["push"], sends: [] }, field: "any", values: ["lifetime"] });
    expect(run(email, [pushOnly])).toEqual([]);
  });

  it("know a send by its touchpoint", () => {
    expect([{ key: "main" }, { key: "reminder_1" }, { key: "reminder" }, { key: "tp_2", name: "Reminder 2" }, { key: "tp_1", name: "Email" }].map(sendOf)).toEqual([
      "main",
      "reminder",
      "reminder",
      "reminder",
      null,
    ]);
  });

  it("read the words a customer sees, not a link's address", () => {
    const linked = heypoloEmail({ body: { ...emailBody(), closing: f("See [our plans](lifetime_url).") } });
    expect(checkTeamRules(linked, [check({ field: "body", values: ["lifetime"] })], {})).toEqual([]);
  });

  it("resolve a product's check states over all products", () => {
    const rules = parseTeamRules({ all: {}, products: {}, sources: [], ruleStates: { all: { [lifetime.id]: "block" }, products: { vpn: { [lifetime.id]: "off" } } } }, [])!;
    expect(ruleStatesFor(rules, "vpn")).toEqual({ [lifetime.id]: "off" });
    expect(ruleStatesFor(rules, "pass")).toEqual({ [lifetime.id]: "block" });
  });
});
