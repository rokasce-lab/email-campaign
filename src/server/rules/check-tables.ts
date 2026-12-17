import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import {
  CHECK_EXAMPLE_MAX,
  CHECK_FIELD_NAMES,
  CHECK_FIELDS,
  CHECK_KIND_NAMES,
  CHECK_KINDS,
  CHECK_LIMIT_RANGE,
  CHECK_NAME_MAX,
  CHECK_VALUE_MAX,
  CHECK_VALUES_MAX,
  CHECKS_MAX,
  checkExampleProblems,
  LIMIT_PAIRS,
  LIST_ENTRY_MAX,
  LIST_MAX,
  PAGE_LIMIT_KEYS,
  PAGE_LIMITS,
  teamCheck,
  teamRuleId,
  type CheckField,
  type CheckKind,
  type CheckWhen,
  type PageLimitKey,
  type PageLimits,
  type TeamCheck,
} from "@/lib/rules/team-checks";
import { TEAM_RULE_PREFIX } from "@/lib/rules/rule-states";
import type { RulesProposal } from "@/lib/rules/team-rules";
import { NEVER_ALLOWED_HOSTS } from "@/server/guardrails/urls";
import { headingsAbove } from "./guidance";
import { pageLines } from "./outline";

/**
 * The phrase lists, the allowed links, the checks and the limits, read from
 * the tables on a page as Confluence stores it, without the AI. The guardrails
 * run them as written, so reading the same page always gives the same rules.
 * A table is known by its first row: a column named for a list, a Check
 * column, or Limit and Value. Anything the page gets wrong is a problem that
 * quotes the page's own words, so whoever edits the page can fix it there.
 * A list or checks table left with only its first row reads as an empty list:
 * the page clears that section, where a page without the table leaves it be.
 */
const LIST_SECTIONS = ["bannedPhrases", "warningPhrases", "allowedLinks", "disclaimerWording"] as const;
type ListSection = (typeof LIST_SECTIONS)[number];
export type TableSection = ListSection | "checks" | "limits";
export type TableReading = { found: Pick<RulesProposal, TableSection>; problems: { section: TableSection; text: string }[] };

/** A PDF gives none of these: its tables are not kept. */
export const NO_TABLES: TableReading = {
  found: { bannedPhrases: null, warningPhrases: null, allowedLinks: null, disclaimerWording: null, checks: null, limits: null },
  problems: [],
};

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The column a list is read from, by what the page may call it; the first is the name the guide gives. */
export const LIST_COLUMNS: Record<ListSection, readonly string[]> = {
  bannedPhrases: ["Banned phrases", "Banned words", "Banned claims"],
  warningPhrases: ["Warning phrases", "Warning words", "Spam words", "Spam phrases"],
  allowedLinks: ["Allowed links", "Allowed sites", "Allowed URLs"],
  disclaimerWording: ["Disclaimer wording", "Disclaimer texts", "Disclaimer text", "Disclaimer phrases"],
};

const CHECK_COLUMNS = {
  rule: ["rule", "rulename", "name"],
  check: ["check", "checkkind"],
  field: ["field", "where"],
  when: ["when", "condition", "appliesto"],
  values: ["values", "value", "words", "phrases", "limit", "number"],
  good: ["good", "goodexample"],
  notThis: ["notthis", "notthisexample", "bad", "badexample"],
  why: ["why", "reason"],
} as const;
const CHECK_COLUMN_NAMES: Record<keyof typeof CHECK_COLUMNS, string> = {
  rule: "Rule",
  check: "Check",
  field: "Field",
  when: "When",
  values: "Values",
  good: "Good",
  notThis: "Not this",
  why: "Why",
};
const REQUIRED_CHECK_COLUMNS = ["rule", "check", "field", "values", "good", "notThis"] as const;

/** A table whose first row has a Check column holds the team's checks, not examples. */
export const isCheckTable = (head: string[]): boolean => head.some((h) => (CHECK_COLUMNS.check as readonly string[]).includes(key(h)));

const byName = <T extends string>(names: Record<T, readonly string[]>): Map<string, T> =>
  new Map((Object.entries(names) as [T, readonly string[]][]).flatMap(([id, words]) => words.map((w) => [key(w), id] as const)));
const KIND_BY_NAME = byName<CheckKind>(CHECK_KIND_NAMES);
const FIELD_BY_NAME = byName<CheckField>(CHECK_FIELD_NAMES);
const LIMIT_BY_NAME = new Map(PAGE_LIMIT_KEYS.map((k) => [key(PAGE_LIMITS[k].label), k]));

const KIND_LIST = CHECK_KINDS.map((k) => CHECK_KIND_NAMES[k][0]).join(", ");
const FIELD_LIST = CHECK_FIELDS.map((f) => CHECK_FIELD_NAMES[f][0]).join(", ");
const LIMIT_LIST = PAGE_LIMIT_KEYS.map((k) => `"${PAGE_LIMITS[k].label}"`).join(", ");

/* -------------------------------------------------------------- conditions */

/** The words a When cell may use. A word not here is a problem, never a guess. */
const WHEN_WORDS: Record<string, { facet: keyof CheckWhen; value: string }> = {
  transactional: { facet: "messageTypes", value: "transactional" },
  marketing: { facet: "messageTypes", value: "marketing" },
  email: { facet: "channels", value: "email" },
  push: { facet: "channels", value: "push" },
  inapp: { facet: "channels", value: "inapp" },
  modal: { facet: "channels", value: "inapp" },
  slideup: { facet: "channels", value: "inapp" },
  contentcard: { facet: "channels", value: "content_card" },
  banner: { facet: "channels", value: "banner" },
  main: { facet: "sends", value: "main" },
  reminder: { facet: "sends", value: "reminder" },
};
/** Words that say nothing about when: "Marketing emails only", "Every send". */
const WHEN_FILLERS = new Set(["only", "in", "for", "the", "all", "any", "every", "always", "and", "or", "send", "message", "notification", "copy"]);

/**
 * "Marketing emails, Reminders" applies to marketing emails that are reminders.
 * Each condition narrows: a message type, a channel and a send; listing two of
 * one kind applies to either.
 */
export function parseWhen(text: string): { when: CheckWhen; unknown: string[] } {
  const when: CheckWhen = { messageTypes: [], channels: [], sends: [] };
  const unknown: string[] = [];
  for (const term of text.split(/[,;/\n]+/).map((t) => t.trim()).filter(Boolean)) {
    const words = term
      .toLowerCase()
      .replace(/\bin[\s-]?app(?:\s+messages?)?\b/g, " inapp ")
      .replace(/\bapp\s+messages?\b/g, " inapp ")
      .replace(/\bslide[\s-]?ups?\b/g, " slideup ")
      .replace(/\bcontent\s+cards?\b/g, " contentcard ")
      .replace(/\bucp\s+banners?\b/g, " banner ")
      .replace(/\breminder[\s-]*\d+\b/g, " reminder ")
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((w) => (!WHEN_WORDS[w] && !WHEN_FILLERS.has(w) && w.endsWith("s") ? w.slice(0, -1) : w));
    if (words.some((w) => !WHEN_WORDS[w] && !WHEN_FILLERS.has(w))) {
      unknown.push(term);
      continue;
    }
    for (const w of words.filter((x) => WHEN_WORDS[x])) {
      const { facet, value } = WHEN_WORDS[w];
      if (!(when[facet] as string[]).includes(value)) (when[facet] as string[]).push(value);
    }
  }
  return { when, unknown };
}

/* ------------------------------------------------------------------ cells */

type Cell = { text: string; lines: string[] };

function cellsOf($: cheerio.CheerioAPI, row: AnyNode[]): Cell[] {
  return row.map((cell) => {
    const copy = $(cell).clone();
    copy.find("br").replaceWith("\n");
    copy.find("p,li,div").each((_, el) => {
      $(el).append("\n");
    });
    return {
      text: $(cell).text().replace(/\s+/g, " ").trim(),
      lines: copy
        .text()
        .split("\n")
        .map((t) => t.replace(/\s+/g, " ").trim())
        .filter(Boolean),
    };
  });
}

const NONE: Cell = { text: "", lines: [] };

/* ------------------------------------------------------------------ links */

/** An allowed link as the guardrails compare it: an https address; a bare site such as nordvpn.com is the whole site. */
export function allowedLink(entry: string): { url: string } | { problem: string } {
  const written = /^[a-z][a-z0-9+.-]*:\/\//i.test(entry) ? entry : `https://${entry}`;
  let url: URL;
  try {
    url = new URL(written);
  } catch {
    return { problem: `"${entry}" is not a link or a site.` };
  }
  if (url.protocol !== "https:") return { problem: `"${entry}" is not an https link; only https links can be allowed.` };
  if (!url.hostname.includes(".") || url.username || url.password) return { problem: `"${entry}" is not a link or a site.` };
  if (NEVER_ALLOWED_HOSTS.some((bad) => url.hostname.toLowerCase().includes(bad)))
    return { problem: `"${entry}" is an internal or working site, which customer copy may never link to.` };
  return { url: written };
}

/* ----------------------------------------------------------------- reader */

export function readCheckTables(html: string): TableReading {
  const $ = cheerio.load(html, { xml: { decodeEntities: true, recognizeCDATA: true } });
  const above = headingsAbove(pageLines(html));
  const problems: TableReading["problems"] = [];
  const problem = (section: TableSection, text: string) => problems.push({ section, text });
  const lists: Record<ListSection, string[]> = { bannedPhrases: [], warningPhrases: [], allowedLinks: [], disclaimerWording: [] };
  const checks: TeamCheck[] = [];
  const limits: PageLimits = {};
  const limitLabels: Partial<Record<PageLimitKey, string>> = {};
  // Which sections have a table on the page, and how many entries or rows the page wrote in them, kept or not.
  const tabled = new Set<ListSection | "checks">();
  const written: Record<ListSection | "checks", number> = { bannedPhrases: 0, warningPhrases: 0, allowedLinks: 0, disclaimerWording: 0, checks: 0 };

  $("table").each((index, table) => {
    const rows = $(table)
      .find("tr")
      .toArray()
      .map((tr) => cellsOf($, $(tr).children("th,td").toArray()));
    const [head, ...body] = rows;
    if (!head) return;
    const names = head.map((c) => key(c.text));
    const headings = above.get(index) ?? [];
    const under = headings.length ? `under "${headings[headings.length - 1]}"` : "at the top of the page";

    if (isCheckTable(head.map((c) => c.text))) {
      const at = Object.fromEntries(
        (Object.keys(CHECK_COLUMNS) as (keyof typeof CHECK_COLUMNS)[]).map((c) => [c, names.findIndex((n) => (CHECK_COLUMNS[c] as readonly string[]).includes(n))]),
      ) as Record<keyof typeof CHECK_COLUMNS, number>;
      const missing = REQUIRED_CHECK_COLUMNS.filter((c) => at[c] < 0).map((c) => CHECK_COLUMN_NAMES[c]);
      if (missing.length) {
        problem(
          "checks",
          `The checks table ${under} has no ${missing.join(" or ")} column. Name its columns Rule, Check, Field, When, Values, Good, Not this and Why; When and Why can be left empty.`,
        );
        return;
      }
      tabled.add("checks");
      for (const row of body) {
        const cell = (c: keyof typeof CHECK_COLUMNS) => (at[c] < 0 ? NONE : (row[at[c]] ?? NONE));
        if (row.every((c) => !c.text)) continue;
        written.checks++;
        const found = checkRow(cell, (text) => problem("checks", `In the checks table ${under}, ${text}`));
        if (!found) continue;
        if (checks.some((c) => c.id === found.id)) {
          problem("checks", `In the checks table ${under}, "${found.name}" is a second rule with that name. Give each rule its own name.`);
          continue;
        }
        checks.push(found);
      }
      return;
    }

    const limitAt = names.indexOf("limit");
    const valueAt = names.indexOf("value");
    if (limitAt >= 0 && valueAt >= 0) {
      for (const row of body) {
        const label = row[limitAt]?.text ?? "";
        const value = row[valueAt]?.text ?? "";
        if (!label && !value) continue;
        const say = (text: string) => problem("limits", `In the limits table ${under}, ${text}`);
        const k = LIMIT_BY_NAME.get(key(label));
        if (!k) {
          say(`"${label}" is not a limit the app has. Use one of: ${LIMIT_LIST}.`);
          continue;
        }
        if (!/^\d+$/.test(value)) {
          say(`"${label}" is "${value}"; write a whole number.`);
          continue;
        }
        const n = Number(value);
        const { min, max } = PAGE_LIMITS[k];
        if (n < min || n > max) {
          say(`"${label}" is ${n}; the app allows ${min} to ${max}.`);
          continue;
        }
        if (k in limits) {
          say(`"${label}" is set twice.`);
          continue;
        }
        limits[k] = n;
        limitLabels[k] = label;
      }
      for (const [low, high] of LIMIT_PAIRS)
        if (limits[low] !== undefined && limits[high] !== undefined && limits[low]! > limits[high]!)
          problem("limits", `"${limitLabels[low]}" (${limits[low]}) is above "${limitLabels[high]}" (${limits[high]}).`);
      return;
    }

    for (const section of LIST_SECTIONS) {
      const i = names.findIndex((n) => LIST_COLUMNS[section].some((c) => key(c) === n));
      if (i < 0) continue;
      const column = head[i].text;
      tabled.add(section);
      for (const entry of body.flatMap((row) => row[i]?.lines ?? [])) {
        written[section]++;
        if (entry.length > LIST_ENTRY_MAX) {
          problem(section, `In the "${column}" column ${under}, "${entry.slice(0, 60)}…" is ${entry.length} characters; keep each under ${LIST_ENTRY_MAX}.`);
          continue;
        }
        if (section === "allowedLinks") {
          const link = allowedLink(entry);
          if ("problem" in link) problem(section, `In the "${column}" column ${under}, ${link.problem}`);
          else if (!lists.allowedLinks.includes(link.url)) lists.allowedLinks.push(link.url);
          continue;
        }
        if (!lists[section].some((e) => e.toLowerCase() === entry.toLowerCase())) lists[section].push(entry);
      }
    }
  });

  for (const section of LIST_SECTIONS)
    if (lists[section].length > LIST_MAX)
      problem(section, `The page lists ${lists[section].length} entries under "${LIST_COLUMNS[section][0]}"; the app reads up to ${LIST_MAX}.`);
  if (checks.length > CHECKS_MAX) problem("checks", `The page has ${checks.length} checks; the app reads up to ${CHECKS_MAX}. Keep the ones that matter most.`);

  // Empty only when the page wrote nothing there: entries it got wrong are problems to fix, not a clearing.
  const read = <T>(section: ListSection | "checks", entries: T[]): T[] | null =>
    entries.length ? entries : tabled.has(section) && written[section] === 0 ? [] : null;
  return {
    found: {
      bannedPhrases: read("bannedPhrases", lists.bannedPhrases),
      warningPhrases: read("warningPhrases", lists.warningPhrases),
      allowedLinks: read("allowedLinks", lists.allowedLinks),
      disclaimerWording: read("disclaimerWording", lists.disclaimerWording),
      checks: read("checks", checks),
      limits: Object.keys(limits).length ? limits : null,
    },
    problems,
  };
}

/** One row of a checks table as a check, or null with the reason said; a check that fails its own examples is not kept. */
function checkRow(cell: (c: keyof typeof CHECK_COLUMNS) => Cell, problem: (text: string) => void): TeamCheck | null {
  const name = cell("rule").text;
  if (!name) {
    problem(`a row has no rule name: "${cell("check").text || cell("good").text}".`);
    return null;
  }
  const id = teamRuleId(name);
  if (id.length <= TEAM_RULE_PREFIX.length || name.length > CHECK_NAME_MAX) {
    problem(`"${name}" needs a name of letters or numbers, up to ${CHECK_NAME_MAX} characters.`);
    return null;
  }
  const kindText = cell("check").text;
  const kind = KIND_BY_NAME.get(key(kindText));
  if (!kind) {
    problem(`"${name}" has the check "${kindText}", which the app does not know. Use one of: ${KIND_LIST}.`);
    return null;
  }
  const fieldText = cell("field").text;
  const field = FIELD_BY_NAME.get(key(fieldText));
  if (!field) {
    problem(`"${name}" is for "${fieldText}", which the app does not know. Use one of: ${FIELD_LIST}.`);
    return null;
  }
  const { when, unknown } = parseWhen(cell("when").lines.join("\n"));
  if (unknown.length) {
    problem(
      `"${name}" applies when "${unknown.join(", ")}", which the app does not know. Use message types (Transactional, Marketing), channels (Email, Push, In-app, Content card, Banner) or sends (Main, Reminder).`,
    );
    return null;
  }

  const words = cell("values").lines.flatMap((l) => l.split(";")).map((v) => v.trim()).filter(Boolean);
  let values: string[] = [];
  let limit: number | null = null;
  if (kind === "maxLength" || kind === "maxWords") {
    const range = CHECK_LIMIT_RANGE[kind];
    if (words.length !== 1 || !/^\d+$/.test(words[0])) {
      problem(`"${name}" needs one whole number in its Values column, such as 40.`);
      return null;
    }
    limit = Number(words[0]);
    if (limit < range.min || limit > range.max) {
      problem(`"${name}" sets ${limit} ${range.unit}; the app allows ${range.min} to ${range.max}.`);
      return null;
    }
  } else {
    if (words.length === 0) {
      problem(`"${name}" lists no words to look for in its Values column.`);
      return null;
    }
    const long = words.find((w) => w.length > CHECK_VALUE_MAX);
    if (long || words.length > CHECK_VALUES_MAX) {
      problem(long ? `"${name}" looks for "${long.slice(0, 60)}…", which is longer than ${CHECK_VALUE_MAX} characters.` : `"${name}" lists ${words.length} values; the app reads up to ${CHECK_VALUES_MAX}.`);
      return null;
    }
    values = [...new Map(words.map((w) => [w.toLowerCase(), w])).values()];
  }

  const good = cell("good").text;
  const notThis = cell("notThis").text;
  const why = cell("why").text;
  if (!good || !notThis) {
    problem(`"${name}" has no ${good ? "not-this" : "good"} example. Each check needs both, so the app can test it.`);
    return null;
  }
  const long = [good, notThis, why].find((t) => t.length > CHECK_EXAMPLE_MAX);
  if (long) {
    problem(`"${name}" has a cell of ${long.length} characters; keep each under ${CHECK_EXAMPLE_MAX}.`);
    return null;
  }

  const check = teamCheck.parse({ id, name, kind, field, when, values, limit, good, notThis, why });
  const refused = checkExampleProblems(check);
  if (refused.length) {
    for (const r of refused) problem(r);
    return null;
  }
  return check;
}
