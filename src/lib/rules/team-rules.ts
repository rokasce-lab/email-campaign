import { z } from "zod";
import { KIT_INFO, slotTakes, TEMPLATE_KITS, templateKitOf, type TemplateKitId } from "@/lib/template-kits";
import { teamRuleStates, type RuleStates } from "./rule-states";
import type { Limits } from "@/server/guardrails/lint";
import { limitsOutOfOrder, listEntries, orderedLimits, PAGE_LIMITS, pageLimits, teamChecks, type PageLimitKey, type PageLimits, type TeamCheck } from "./team-checks";

/**
 * The retention team's own rules, read from their pages (a PDF export today,
 * Confluence later) and kept as data the app checks against. Each section is
 * replaced as a whole when a page that covers it is imported. The voice, the
 * visual guidance and the examples are not checked: they are what the copy and
 * image AI are shown, in place of the texts in Settings. The phrase lists, the
 * links, the checks and the limits are what the guardrails check copy against
 * (lib/rules/team-checks.ts), in place of the lists and limits in Settings.
 *
 * A naming part has a kind from a fixed list rather than a free pattern: the
 * page says what a part is ("Year and Q - 25Q2"), the app owns how that is
 * matched, so a reworded page cannot slip in a pattern nobody reviewed.
 */

export const PART_KINDS = ["oneOf", "literal", "word", "words", "yearQuarter", "month", "deal", "send"] as const;

export const namingPart = z.object({
  label: z.string().min(1),
  kind: z.enum(PART_KINDS),
  /** The allowed values for `oneOf`, the value for `literal`. */
  values: z.array(z.string().min(1)).default([]),
  optional: z.boolean(),
  /** "email" parts (the send, DP) are only in template names, not in the campaign name. */
  scope: z.enum(["campaign", "email"]),
  note: z.string().default(""),
});
export type NamingPart = z.infer<typeof namingPart>;

export const namingRules = z.object({
  parts: z.array(namingPart).min(1),
  /** Full template names from the page, which the parts must accept. */
  examples: z.array(z.string().min(1)).default([]),
});
export type NamingRules = z.infer<typeof namingRules>;

const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((s) => s.toUpperCase());
export const buttonColours = z
  .object({ transactional: hex.nullable().default(null), marketing: hex.nullable().default(null) })
  .refine((c) => c.transactional !== null || c.marketing !== null, "A button colour needs at least one kind of email.");
export type ButtonColours = z.infer<typeof buttonColours>;

/**
 * How the copy or the visuals should be, in the page's own words. Read as
 * written, never summarised, and capped so one page cannot crowd out the rest
 * of a prompt.
 */
export const GUIDANCE_MAX = 4000;
export const guidanceText = z.string().trim().min(1).max(GUIDANCE_MAX);

/** One row of a page's examples table, kept as written. */
export const EXAMPLE_TEXT_MAX = 600;
export const EXAMPLES_MAX = 40;
const exampleText = z.string().trim().max(EXAMPLE_TEXT_MAX);
export const ruleExample = z.object({
  /** "copy" goes to the copy AI, "visual" (a picture described in words) to the image AI. */
  kind: z.enum(["copy", "visual"]),
  topic: exampleText.min(1),
  good: exampleText.min(1),
  notThis: exampleText.default(""),
  why: exampleText.default(""),
});
export type RuleExample = z.infer<typeof ruleExample>;

/**
 * One row of a page's "Template slots" table: a slot of the product's email
 * template and the value the page picks for it, as the template declares them
 * (KIT_INFO). A row the page words in a way no template knows keeps the page's
 * words, so the check can name them; such rules are never saved.
 */
export const templateSlotRow = z.object({ slot: z.string(), value: z.string() });
export type TemplateSlotRow = z.infer<typeof templateSlotRow>;

export const RULE_SECTIONS = [
  "naming",
  "footerBlocks",
  "buttonColours",
  "voice",
  "visualGuidance",
  "examples",
  "templateSlots",
  "bannedPhrases",
  "warningPhrases",
  "allowedLinks",
  "disclaimerWording",
  "checks",
  "limits",
] as const;
export type RuleSection = (typeof RULE_SECTIONS)[number];

export const SECTION_LABELS: Record<RuleSection, string> = {
  naming: "Braze naming rules",
  footerBlocks: "Footer content blocks",
  buttonColours: "Button colours",
  voice: "Copy voice",
  visualGuidance: "Visual guidance",
  examples: "Good and not-this examples",
  templateSlots: "Template slots",
  bannedPhrases: "Banned phrases",
  warningPhrases: "Warning phrases",
  allowedLinks: "Allowed links",
  disclaimerWording: "Disclaimer wording",
  checks: "Team checks",
  limits: "Limits",
};

/** A product as the new-campaign picker lists it: a row of the workstreams table, with its email template where known. */
export type Product = { id: string; name: string; slug: string; templateKit?: string | null };

/**
 * Who a page's rules are for: "all", or a product's id. The team names its pages
 * "Knowledge base (VPN)", "(Pass)" and "(General)": a product's rules apply to
 * its campaigns, and "all" (General, or a page naming no product) fills what a
 * product's own rules leave out.
 */
export type RuleScope = "all" | (string & {});

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The product a page's title names in brackets; "all" for General or none; null for a product not in the list. */
export function scopeFromTitle(title: string, products: Product[]): RuleScope | null {
  const named = [...title.matchAll(/\(([^)]+)\)/g)].map((m) => norm(m[1])).filter((t) => t && !["general", "all", "allproducts"].includes(t));
  if (named.length === 0) return "all";
  for (const t of named) {
    const exact = products.find((p) => [norm(p.name), norm(p.slug)].some((n) => n === t || n === `nord${t}`));
    const partial = t.length < 3 ? [] : products.filter((p) => norm(p.name).startsWith(t) || norm(p.name).endsWith(t));
    const product = exact ?? (partial.length === 1 ? partial[0] : undefined);
    if (product) return product.id;
  }
  return null;
}

/** Rules from an older save whose page named a product the list doesn't have: kept, applied to no campaign. */
const UNMATCHED = "unmatched:";

export const scopeLabel = (scope: RuleScope, products: Product[]): string =>
  scope === "all"
    ? "All products"
    : scope.startsWith(UNMATCHED)
      ? `Not matched to a product: "${scope.slice(UNMATCHED.length)}". Import the page again and choose who it is for.`
      : (products.find((p) => p.id === scope)?.name ?? "A product no longer listed");

/** Where a section came from: an uploaded export now, a Confluence page later. */
export const ruleOrigin = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pdf"), filename: z.string(), sha256: z.string() }),
  z.object({ kind: z.literal("confluence"), pageId: z.string(), version: z.number().nullable() }),
]);
export type RuleOrigin = z.infer<typeof ruleOrigin>;

export const ruleSource = z.object({
  section: z.enum(RULE_SECTIONS),
  scope: z.string().min(1),
  title: z.string(),
  origin: ruleOrigin,
  importedAt: z.string(),
  importedBy: z.string(),
});
export type RuleSource = z.infer<typeof ruleSource>;

/** What one page yields: only the sections it covers. Also what one scope holds. */
export const rulesProposal = z.object({
  naming: namingRules.nullable().default(null),
  footerBlocks: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).nullable().default(null),
  buttonColours: buttonColours.nullable().default(null),
  voice: guidanceText.nullable().default(null),
  visualGuidance: guidanceText.nullable().default(null),
  examples: z.array(ruleExample).max(EXAMPLES_MAX).nullable().default(null),
  /** Read from a table, never by the AI, so only a Confluence page gives them. */
  templateSlots: z.array(templateSlotRow).nullable().default(null),
  bannedPhrases: listEntries.nullable().default(null),
  warningPhrases: listEntries.nullable().default(null),
  /** Each an https address, or a site such as nordvpn.com, as written on the page. */
  allowedLinks: listEntries.nullable().default(null),
  disclaimerWording: listEntries.nullable().default(null),
  checks: teamChecks.nullable().default(null),
  limits: pageLimits.nullable().default(null),
});
export type RulesProposal = z.infer<typeof rulesProposal>;

/** Whether a set of rules states something for a section: a list with nothing in it states nothing. */
export const sectionHeld = (set: RulesProposal, section: RuleSection): boolean => {
  const value = set[section];
  if (Array.isArray(value)) return value.length > 0;
  if (section === "limits") return Object.keys(value ?? {}).length > 0;
  return value !== null;
};

/** The sections a page gives in a table of their own, which it can clear by keeping the table with only its first row. */
export const CLEARABLE_SECTIONS = ["bannedPhrases", "warningPhrases", "allowedLinks", "disclaimerWording", "checks"] as const satisfies readonly RuleSection[];

/**
 * Whether a page clears a section: its table is there with only its first
 * row, read as an empty list. Saving such a page removes what that section
 * held for its products, as if no page had given it.
 */
export const sectionCleared = (set: RulesProposal, section: RuleSection): boolean => {
  const value = set[section];
  return (CLEARABLE_SECTIONS as readonly RuleSection[]).includes(section) && Array.isArray(value) && value.length === 0;
};

export const teamRules = z.object({
  all: rulesProposal.prefault({}),
  products: z.record(z.string(), rulesProposal).default({}),
  /** A source for a section the app no longer reads (email colours, until 11 Dec 2026) is dropped. */
  sources: z
    .preprocess(
      (v) => (Array.isArray(v) ? v.filter((s) => RULE_SECTIONS.includes((s as { section?: never } | null)?.section as never)) : v),
      z.array(ruleSource),
    )
    .default([]),
  /** Each guardrail rule's state, set by an admin (Admin → Guardrails); none in a save from before. */
  ruleStates: teamRuleStates,
});
export type TeamRules = z.infer<typeof teamRules>;

type Stored = Record<string, unknown> & { sources?: ({ section: RuleSection; title: string } & Record<string, unknown>)[] };

/**
 * Rules saved in an older shape: first one flat set, then one set per sender
 * (nordvpn, nordpass). Each section moves to the product its page's title
 * names, so the VPN page's colours stay with NordVPN.
 */
function upgrade(stored: unknown, products: Product[]): unknown {
  if (!stored || typeof stored !== "object" || "products" in stored) return stored;
  const old = stored as Stored;
  const scopeOf = (title: string) => scopeFromTitle(title, products) ?? `${UNMATCHED}${title}`;
  const SENDER_TITLE: Record<string, string> = { nordvpn: "(VPN)", nordpass: "(Pass)" };
  const next = { all: {} as Record<string, unknown>, products: {} as Record<string, Record<string, unknown>>, sources: [] as unknown[] };
  const put = (scope: RuleScope, section: RuleSection, value: unknown) => {
    if (value == null || (Array.isArray(value) && value.length === 0)) return;
    const set = scope === "all" ? next.all : (next.products[scope] ??= {});
    set[section] ??= value;
  };
  if ("all" in old) {
    for (const [key, set] of Object.entries(old)) {
      if (key === "sources" || !set || typeof set !== "object") continue;
      const scope = key === "all" ? "all" : scopeOf(SENDER_TITLE[key] ?? "");
      for (const section of RULE_SECTIONS) put(scope, section, (set as Record<string, unknown>)[section]);
    }
    next.sources = (old.sources ?? []).map((s) => ({ ...s, scope: s.scope === "all" ? "all" : scopeOf(SENDER_TITLE[String(s.scope)] ?? s.title) }));
    return next;
  }
  next.sources = (old.sources ?? []).map((s) => ({ ...s, scope: scopeOf(s.title) }));
  for (const section of RULE_SECTIONS) {
    const source = (next.sources as { section: RuleSection; scope: RuleScope }[]).find((s) => s.section === section);
    put(source?.scope ?? "all", section, old[section]);
  }
  return next;
}

/** The stored rules, in any shape the app has saved; null when they can't be read. */
export function parseTeamRules(stored: unknown, products: Product[]): TeamRules | null {
  if (stored === undefined) return NO_RULES;
  const parsed = teamRules.safeParse(upgrade(stored, products));
  return parsed.success ? parsed.data : null;
}

/** Slot id to value: the template slots one product's emails are built with. */
export type TemplateSlotValues = Record<string, string>;

/** The rules one campaign is checked against, and the guidance its copy and visuals are written with. */
export type ProductRules = {
  naming: NamingRules | null;
  footerBlocks: string[];
  buttonColours: ButtonColours | null;
  voice: string | null;
  visualGuidance: string | null;
  examples: RuleExample[];
  templateSlots: TemplateSlotValues;
  /** null for each list no page gives: the guardrails then use what Settings has. */
  bannedPhrases: string[] | null;
  warningPhrases: string[] | null;
  allowedLinks: string[] | null;
  disclaimerWording: string[] | null;
  checks: TeamCheck[];
  limits: PageLimits | null;
};

/**
 * A product's own rules, with the rules for all products filling each section,
 * and each button colour and template slot, it leaves out. Examples are filled
 * like the colours, by kind: a product page with only copy examples still gets
 * the visual ones the General page gives. Each list is the product's own when
 * its page gives one, or else the General page's. Checks are filled by rule, so
 * a product page can change one of the General page's checks by giving it the
 * same name, and limits one by one, with a lower limit kept from landing above
 * the upper one the other page sets.
 */
export function rulesFor(rules: TeamRules, productId: string | null | undefined): ProductRules {
  const all = rules.all;
  const own = productId ? rules.products[productId] : undefined;
  const transactional = own?.buttonColours?.transactional ?? all.buttonColours?.transactional ?? null;
  const marketing = own?.buttonColours?.marketing ?? all.buttonColours?.marketing ?? null;
  const limits: PageLimits = { ...all.limits, ...own?.limits };
  const examples = (kind: RuleExample["kind"]) => {
    const mine = (own?.examples ?? []).filter((e) => e.kind === kind);
    return mine.length ? mine : (all.examples ?? []).filter((e) => e.kind === kind);
  };
  return {
    naming: own?.naming ?? all.naming,
    footerBlocks: own?.footerBlocks?.length ? own.footerBlocks : (all.footerBlocks ?? []),
    buttonColours: transactional || marketing ? { transactional, marketing } : null,
    voice: own?.voice ?? all.voice,
    visualGuidance: own?.visualGuidance ?? all.visualGuidance,
    examples: [...examples("copy"), ...examples("visual")],
    templateSlots: Object.fromEntries([...(all.templateSlots ?? []), ...(own?.templateSlots ?? [])].map((r) => [r.slot, r.value])),
    bannedPhrases: list(own?.bannedPhrases, all.bannedPhrases),
    warningPhrases: list(own?.warningPhrases, all.warningPhrases),
    allowedLinks: list(own?.allowedLinks, all.allowedLinks),
    disclaimerWording: list(own?.disclaimerWording, all.disclaimerWording),
    checks: [...(own?.checks ?? []), ...(all.checks ?? []).filter((c) => !own?.checks?.some((o) => o.id === c.id))],
    limits: Object.keys(limits).length ? orderedLimits(limits, limits) : null,
  };
}

/** One limit where a campaign's limits are put together: its number and who set it, a page by its title or Settings. */
type LimitSide = { key: PageLimitKey; value: number; from: string };

/**
 * The pairs that would be out of order once the General page's, a product's
 * page's and Settings' limits are put together, for every product's campaigns
 * or, given `scope`, for those its rules decide. Each page checks its own
 * pairs when it is read; this checks them across pages and Settings. A
 * product's clash is its own only where its page sets one of the two:
 * otherwise it is the General page's, said once for every product.
 */
function limitClashes(rules: TeamRules, settings: Limits, products: Product[], scope?: RuleScope) {
  const ids = scope === "all" ? [null] : scope ? [scope] : [null, ...products.map((p) => p.id).filter((id) => rules.products[id]?.limits)];
  const pageTitle = (scope: RuleScope, fallback: string) => {
    const title = rules.sources.find((x) => x.section === "limits" && x.scope === scope)?.title;
    return title ? `the page "${title}"` : fallback;
  };
  return ids.flatMap((id) => {
    const own = id ? rules.products[id]?.limits : undefined;
    const pages: PageLimits = { ...rules.all.limits, ...own };
    const merged: Limits = { ...settings, ...pages };
    const side = (key: PageLimitKey): LimitSide => ({
      key,
      value: merged[key],
      from:
        id && own?.[key] !== undefined
          ? pageTitle(id, `${scopeLabel(id, products)}'s page`)
          : rules.all.limits?.[key] !== undefined
            ? pageTitle("all", "the General page")
            : "Guardrail limits in Settings",
    });
    return limitsOutOfOrder(merged, pages)
      .filter(([low, high]) => !id || own?.[low] !== undefined || own?.[high] !== undefined)
      .map(([low, high]) => ({ who: id ? `${scopeLabel(id, products)} campaigns` : "every product's campaigns", low: side(low), high: side(high) }));
  });
}

const limitName = (key: PageLimitKey) => `“${PAGE_LIMITS[key].label}”`;

/** Why a save would leave a campaign's limits out of order, said for the person saving: both numbers, where each comes from, and what to do. */
export function limitConflicts(rules: TeamRules, settings: Limits, products: Product[]): string[] {
  const problems = limitClashes(rules, settings, products).map(
    ({ who, low, high }) =>
      `For ${who}, ${low.from} sets ${limitName(low.key)} to ${low.value}, and ${high.from} sets ${limitName(high.key)} to ${high.value}. ` +
      `${limitName(low.key)} can't be more than ${limitName(high.key)}, so nothing was saved. Change one of the two numbers, then save again.`,
  );
  return [...new Set(problems)];
}

/**
 * Where the numbers campaigns are checked and written to differ from what a
 * page says, for limits saved out of order before saves were checked: the
 * lower one is brought down to the upper one, and the admin is told so.
 */
export function limitNotices(rules: TeamRules, settings: Limits, products: Product[], scope: RuleScope): string[] {
  // A page not matched to a product reaches no campaign until it is.
  if (scope !== "all" && !products.some((p) => p.id === scope)) return [];
  const problems = limitClashes(rules, settings, products, scope).map(
    ({ who, low, high }) =>
      `${who.charAt(0).toUpperCase()}${who.slice(1)} use ${high.value} for ${limitName(low.key)}, not the ${low.value} ${low.from} sets: ` +
      `${high.from} sets ${limitName(high.key)} to ${high.value}, and ${limitName(low.key)} can't be more than that. Change one of the two numbers so they agree.`,
  );
  return [...new Set(problems)];
}

const list = (own: string[] | null | undefined, all: string[] | null): string[] | null => (own?.length ? own : all?.length ? all : null);

/** The rule states one campaign is checked with: its product's own, with those for all products filling the rules it leaves unset. */
export const ruleStatesFor = (rules: TeamRules, productId: string | null | undefined): RuleStates => ({
  ...rules.ruleStates.all,
  ...(productId ? rules.ruleStates.products[productId] : undefined),
});

export const NO_RULES: TeamRules = teamRules.parse({});

/* ------------------------------------------------------------------ naming */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One free token. A token shaped like a year-quarter or a month is never free
 * text: it belongs to its own part, so "25Q5" cannot hide inside a campaign
 * type, and the pattern has far fewer ways to split a name.
 */
const TOKEN = `(?!\\d{2}Q\\d(?![A-Za-z0-9]))(?!(?:${MONTHS.join("|")})(?![A-Za-z0-9]))[A-Za-z0-9]+`;

/**
 * What goes between parts, and between the words of a `words` part: the team
 * writes both "V-Xsell-DedicatedIP-25Q2" and "V-Billings_26Q4_November". No
 * token holds a separator, so where a name splits is fixed by its separators
 * and the pattern only chooses which tokens belong to which part.
 */
const SEP = "[-_]";

const PATTERN: Record<NamingPart["kind"], (p: NamingPart) => string> = {
  oneOf: (p) => p.values.map(esc).join("|"),
  literal: (p) => esc(p.values[0] ?? ""),
  word: () => TOKEN,
  words: () => `${TOKEN}(?:${SEP}${TOKEN})*`,
  yearQuarter: () => "\\d{2}Q[1-4]",
  month: () => MONTHS.join("|"),
  deal: () => "\\d+[dwmy]\\d+(?:\\.\\d+)?",
  send: () => "Main|Reminder-\\d+",
};

/** One anchored pattern for a name made of the parts in scope, joined by hyphens or underscores. */
export function namePattern(rules: NamingRules, scope: "campaign" | "email"): RegExp {
  const parts = rules.parts.filter((p) => scope === "email" || p.scope === "campaign");
  // The separator goes on the side that is always there: after an optional
  // part before the first required one, before every part after it.
  const first = parts.findIndex((p) => !p.optional);
  if (first < 0) return /^$/;
  const body = parts
    .map((p, i) => {
      const value = `(?:${PATTERN[p.kind](p)})`;
      if (i < first) return `(?:${value}${SEP})?`;
      if (i === first) return value;
      return p.optional ? `(?:${SEP}${value})?` : `${SEP}${value}`;
    })
    .join("");
  return new RegExp(`^${body}$`);
}

/** How the rule reads, part by part: "Product name (V/P/L/NA) - …". */
export const describeName = (rules: NamingRules, scope: "campaign" | "email"): string =>
  rules.parts
    .filter((p) => scope === "email" || p.scope === "campaign")
    .map((p) => {
      const closed = p.kind === "oneOf" || p.kind === "literal";
      const values = p.values.length ? ` (${closed ? p.values.join("/") : `e.g. ${p.values.join(", ")}`})` : "";
      return `${p.label}${values}${p.optional ? ", optional" : ""}`;
    })
    .join(" - ");

/** The name a campaign's email template gets: the campaign name, the send, and DP when it is the DP version. */
export const emailName = (campaignName: string, send: string, dp: boolean): string => {
  const part = send.trim().replace(/\s+/g, "-");
  // A 3-day campaign's one reminder is "Reminder"; the page numbers every reminder.
  return [campaignName.trim(), part === "Reminder" ? "Reminder-1" : part, dp ? "DP" : ""].filter(Boolean).join("-");
};

/** Problems with a set of naming rules: a part that cannot match, or a page example the rules refuse. */
export function namingProblems(rules: NamingRules): string[] {
  const words = rules.parts.filter((p) => p.kind === "words").length;
  const problems = [
    ...rules.parts
      .filter((p) => (p.kind === "oneOf" || p.kind === "literal") && p.values.length === 0)
      .map((p) => `"${p.label}" lists no values.`),
    ...(words > 1 ? [`Only one part can be several words; this page makes ${words} of them so.`] : []),
    ...(rules.parts.some((p) => p.scope === "campaign" && !p.optional) ? [] : ["A campaign name needs at least one part that is not optional."]),
    ...(rules.examples.length ? [] : ["The page gives no example name to check these rules against."]),
  ];
  if (problems.length) return problems;
  const pattern = namePattern(rules, "email");
  return rules.examples.filter((e) => !pattern.test(e)).map((e) => `The page's own example "${e}" does not follow these parts.`);
}

/* ---------------------------------------------------------- template slots */

/** The templates a scope's slots must fit: the product's own, or every template for all products. */
export function slotKitsFor(scope: RuleScope | null, products: Product[]): TemplateKitId[] {
  const product = scope && scope !== "all" ? products.find((p) => p.id === scope) : undefined;
  return product ? [templateKitOf(product.templateKit)] : [...TEMPLATE_KITS];
}

const slotsOf = (kits: TemplateKitId[]) => [...new Map(kits.flatMap((k) => KIT_INFO[k].slots).map((s) => [s.id, s])).values()];
const kitNames = (kits: TemplateKitId[]) => kits.map((k) => KIT_INFO[k].name).join(" or ");

/** The slot's name and a value's words, as a page writes them; the stored words when no template knows them. */
export function slotWords(id: string, value?: string): { slot: string; value: string } {
  const slot = slotsOf([...TEMPLATE_KITS]).find((s) => s.id === id);
  const named = slot && slot.values !== "contentBlock" ? slot.values.find((v) => v.value === value) : undefined;
  return { slot: slot?.label ?? id, value: named?.label ?? value ?? "" };
}

/**
 * Why a page's template slots can't be saved for these templates: a slot none
 * of them has, a slot set twice, or a value the slot doesn't take. A slot only
 * some of them have (the badge, for all products) is checked against those and
 * left out of the others' emails.
 */
export function templateSlotProblems(rows: TemplateSlotRow[], kits: TemplateKitId[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.slot.trim()) {
      problems.push(`A row has the value "${row.value}" and no slot.`);
      continue;
    }
    const words = slotWords(row.slot, row.value);
    const having = kits.filter((k) => KIT_INFO[k].slots.some((s) => s.id === row.slot));
    if (having.length === 0) {
      problems.push(`The ${kitNames(kits)} email template has no slot "${words.slot}". It has: ${slotsOf(kits).map((s) => s.label).join(", ")}.`);
      continue;
    }
    if (seen.has(row.slot)) {
      problems.push(`"${words.slot}" is set more than once. Keep one row for it.`);
      continue;
    }
    seen.add(row.slot);
    const slot = slotsOf(having).find((s) => s.id === row.slot)!;
    if (!row.value.trim()) problems.push(`"${words.slot}" has no value.`);
    else if (!having.every((k) => KIT_INFO[k].slots.some((s) => s.id === row.slot && slotTakes(s, row.value))))
      problems.push(
        slot.values === "contentBlock"
          ? `"${words.slot}" is "${row.value}". It takes the name of a Braze content block, such as V-footer-general-without-socials_LOC.`
          : `"${words.slot}" is "${words.value}". It can be: ${slot.values.map((v) => v.label).join(", ")}.`,
      );
  }
  return problems;
}
