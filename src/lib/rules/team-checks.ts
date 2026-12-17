import { z } from "zod";
import type { Limits } from "@/server/guardrails/lint";
import { TEAM_RULE_PREFIX } from "./rule-states";

/**
 * The checks and lists the retention team writes on its pages, as data the
 * guardrails run. A check has a kind from a fixed list, as a naming part does:
 * the page says what to look for ("Must not contain: lifetime"), the app owns
 * how it is looked for, so no page ever supplies a pattern.
 *
 * Every check carries a good example and a not-this example. The app runs the
 * check on both when the page is read and refuses a check that flags its own
 * good example or lets its own not-this example through, so a check that
 * would misfire on real copy is caught on the page, not on a campaign.
 */

export const CHECK_KINDS = ["mustNotContain", "mustContain", "maxLength", "maxWords"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/** What each kind is called on a page; the first is how the app writes it. */
export const CHECK_KIND_NAMES: Record<CheckKind, readonly string[]> = {
  mustNotContain: ["Must not contain", "Must not include", "Must not say"],
  mustContain: ["Must contain", "Must include"],
  maxLength: ["Maximum characters", "Max characters", "Maximum length"],
  maxWords: ["Maximum words", "Max words"],
};

/** The parts of a message a check can read. "any" is every line of the copy. */
export const CHECK_FIELDS = ["subject", "preheader", "header", "body", "offerLine", "cta", "copyOnVisual", "any"] as const;
export type CheckField = (typeof CHECK_FIELDS)[number];

export const CHECK_FIELD_NAMES: Record<CheckField, readonly string[]> = {
  subject: ["Subject", "Subject line"],
  preheader: ["Pre-header", "Preheader"],
  header: ["Header", "Title", "Headline"],
  body: ["Body", "Body text"],
  offerLine: ["Offer line", "Offer"],
  cta: ["CTA", "Button", "Call to action"],
  copyOnVisual: ["Copy on the visual", "Copy on visual", "Text on the visual"],
  any: ["Any text", "All copy", "Any"],
};

/** How a finding names the field: "the subject", "the copy". */
export const CHECK_FIELD_LABELS: Record<CheckField, string> = {
  subject: "subject",
  preheader: "pre-header",
  header: "header",
  body: "body",
  offerLine: "offer line",
  cta: "call to action",
  copyOnVisual: "copy on the visual",
  any: "copy",
};

/**
 * When a check applies, from a fixed set: the campaign's message type, the
 * channel of the message and its send. Each is a list of what it applies to;
 * an empty list is every one.
 */
export const CHECK_MESSAGE_TYPES = ["transactional", "marketing"] as const;
export const CHECK_CHANNELS = ["email", "push", "inapp", "content_card", "banner"] as const;
export const CHECK_SENDS = ["main", "reminder"] as const;
export type CheckChannel = (typeof CHECK_CHANNELS)[number];

export const CHECK_CONDITION_LABELS: Record<
  (typeof CHECK_MESSAGE_TYPES)[number] | CheckChannel | (typeof CHECK_SENDS)[number],
  string
> = {
  transactional: "Transactional",
  marketing: "Marketing",
  email: "Email",
  push: "Push",
  inapp: "In-app",
  content_card: "Content card",
  banner: "Banner",
  main: "Main",
  reminder: "Reminder",
};

/** The app's message blocks, by the channel a check names. */
export const CHANNEL_OF: Record<string, CheckChannel> = {
  email: "email",
  push: "push",
  modal: "inapp",
  slide_up: "inapp",
  mini_inapp: "inapp",
  maxi_inapp: "inapp",
  content_card: "content_card",
  ucp_banner: "banner",
};

export const checkWhen = z.object({
  messageTypes: z.array(z.enum(CHECK_MESSAGE_TYPES)).default([]),
  channels: z.array(z.enum(CHECK_CHANNELS)).default([]),
  sends: z.array(z.enum(CHECK_SENDS)).default([]),
});
export type CheckWhen = z.infer<typeof checkWhen>;

/** A check's own numbers: wide, so the team decides, but never a value no message could meet or break. */
export const CHECK_LIMIT_RANGE: Record<"maxLength" | "maxWords", { min: number; max: number; unit: string }> = {
  maxLength: { min: 1, max: 1000, unit: "characters" },
  maxWords: { min: 1, max: 300, unit: "words" },
};

export const CHECK_NAME_MAX = 80;
export const CHECK_VALUE_MAX = 200;
export const CHECK_VALUES_MAX = 50;
export const CHECKS_MAX = 40;
export const CHECK_EXAMPLE_MAX = 600;

const exampleText = z.string().trim().max(CHECK_EXAMPLE_MAX);

export const teamCheck = z
  .object({
    /** "team:" and the name in lower case, so the same row read again is the same rule. */
    id: z.string().startsWith(TEAM_RULE_PREFIX),
    name: z.string().trim().min(1).max(CHECK_NAME_MAX),
    kind: z.enum(CHECK_KINDS),
    field: z.enum(CHECK_FIELDS),
    when: checkWhen.prefault({}),
    /** The words to look for, for `mustNotContain` and `mustContain`. */
    values: z.array(z.string().trim().min(1).max(CHECK_VALUE_MAX)).max(CHECK_VALUES_MAX).default([]),
    /** The number, for `maxLength` and `maxWords`. */
    limit: z.number().int().nullable().default(null),
    good: exampleText.min(1),
    notThis: exampleText.min(1),
    why: exampleText.default(""),
  })
  .refine((c) => (c.kind === "maxLength" || c.kind === "maxWords" ? c.limit !== null && c.limit >= CHECK_LIMIT_RANGE[c.kind].min && c.limit <= CHECK_LIMIT_RANGE[c.kind].max : c.values.length > 0), "A check needs something to look for.");
export type TeamCheck = z.infer<typeof teamCheck>;

/**
 * A page's checks as stored. One that no longer fits (a kind the app has
 * since dropped) is left out rather than failing every rule saved with it.
 */
export const teamChecks = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((c) => teamCheck.safeParse(c).success) : v),
  z.array(teamCheck).max(CHECKS_MAX),
);

/** The id a check's name gives it. */
export const teamRuleId = (name: string): string =>
  `${TEAM_RULE_PREFIX}${name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "")}`;

/* ------------------------------------------------------------------ lists */

/** Phrase lists and links a page gives, one per table column. */
export const LIST_ENTRY_MAX = 200;
export const LIST_MAX = 200;
export const listEntries = z.array(z.string().trim().min(1).max(LIST_ENTRY_MAX)).max(LIST_MAX);

/* ----------------------------------------------------------------- limits */

/**
 * The limits a page may set, each only inside a range the app owns. The
 * ranges keep a page from turning a check off by setting it out of reach, or
 * from setting one no approved email could meet.
 */
export const PAGE_LIMITS = {
  subjectTarget: { label: "Subject, target characters", min: 20, max: 80 },
  subjectMax: { label: "Subject, maximum characters", min: 30, max: 100 },
  preheaderMin: { label: "Pre-header, minimum characters", min: 0, max: 60 },
  preheaderMax: { label: "Pre-header, maximum characters", min: 40, max: 150 },
  pushTitleMax: { label: "Push title, maximum characters", min: 20, max: 65 },
  pushBodyMax: { label: "Push body, maximum characters", min: 40, max: 240 },
  ctaWordsMin: { label: "Call to action, minimum words", min: 1, max: 4 },
  ctaWordsMax: { label: "Call to action, maximum words", min: 2, max: 8 },
  copyOnVisualWordsMax: { label: "Copy on the visual, maximum words", min: 0, max: 12 },
  bodyWordsMin: { label: "Email body, minimum words", min: 0, max: 100 },
  bodyWordsMax: { label: "Email body, maximum words", min: 30, max: 400 },
  bulletsMax: { label: "Bullets, maximum", min: 0, max: 4 },
  bulletLeadWordsMax: { label: "Bullet lead, maximum words", min: 1, max: 8 },
} as const satisfies Partial<Record<keyof Limits, { label: string; min: number; max: number }>>;
export type PageLimitKey = keyof typeof PAGE_LIMITS;
export const PAGE_LIMIT_KEYS = Object.keys(PAGE_LIMITS) as PageLimitKey[];
export type PageLimits = Partial<Pick<Limits, PageLimitKey>>;

/** Pairs a page must keep in order, lower first. */
export const LIMIT_PAIRS: [PageLimitKey, PageLimitKey][] = [
  ["subjectTarget", "subjectMax"],
  ["preheaderMin", "preheaderMax"],
  ["ctaWordsMin", "ctaWordsMax"],
  ["bodyWordsMin", "bodyWordsMax"],
];

/** The pairs these limits have out of order, among those a page sets a side of; Settings on its own is not a page's to answer for. */
export const limitsOutOfOrder = (limits: Partial<Limits>, fromPages: PageLimits): [PageLimitKey, PageLimitKey][] =>
  LIMIT_PAIRS.filter(
    ([low, high]) => (low in fromPages || high in fromPages) && limits[low] !== undefined && limits[high] !== undefined && limits[low]! > limits[high]!,
  );

/**
 * Limits put together from several places (the General page, a product's
 * page, Settings) with each pair a page sets a side of kept in order: a lower
 * limit above its upper one comes down to it. A page checks only its own
 * pairs, so this keeps one page's target from landing above another's
 * maximum, where the AI would be asked to write past a limit the guardrails
 * hold it to.
 */
export function orderedLimits<T extends Partial<Limits>>(limits: T, fromPages: PageLimits): T {
  const out: Partial<Limits> = { ...limits };
  for (const [low, high] of limitsOutOfOrder(out, fromPages)) out[low] = out[high];
  return out as T;
}

/**
 * A page's limits as stored. An entry the app no longer reads, or one outside
 * today's range, is left out: it was never applied past its range.
 */
export const pageLimits = z.preprocess(
  (v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).filter(([k, n]) => {
            const range = (PAGE_LIMITS as Record<string, { min: number; max: number }>)[k];
            return range && Number.isInteger(n) && (n as number) >= range.min && (n as number) <= range.max;
          }),
        )
      : v,
  z.partialRecord(z.enum(PAGE_LIMIT_KEYS as [PageLimitKey, ...PageLimitKey[]]), z.number().int()),
);

/* ---------------------------------------------------------------- running */

export const wordCount = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * Where a phrase is in a text, ignoring case, as a whole word or words: "free"
 * is not found in "freedom". A phrase that starts or ends with a mark ("$$$")
 * matches there whatever is beside it.
 */
export function findPhrase(text: string, phrase: string): boolean {
  const hay = text.toLowerCase();
  const needle = phrase.toLowerCase();
  if (!needle) return false;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = isWordChar(needle[0]) && isWordChar(hay[at - 1]);
    const after = isWordChar(needle[needle.length - 1]) && isWordChar(hay[at + needle.length]);
    if (!before && !after) return true;
  }
  return false;
}

const quote = (s: string) => `“${s}”`;
const either = (values: string[]) =>
  values.length <= 1 ? values.map(quote).join("") : `${values.slice(0, -1).map(quote).join(", ")} or ${quote(values[values.length - 1])}`;

/** What a check finds in one text: nothing, or each thing it flags, with the words to show. */
export function runCheck(check: TeamCheck, text: string): { detail: string; span?: string }[] {
  switch (check.kind) {
    case "mustNotContain":
      return check.values.filter((v) => findPhrase(text, v)).map((v) => ({ detail: `has ${quote(v)}`, span: v }));
    case "mustContain":
      return check.values.some((v) => findPhrase(text, v)) ? [] : [{ detail: `has none of ${either(check.values)}` }];
    case "maxLength":
      return text.length > check.limit! ? [{ detail: `is ${text.length} characters; the team's limit is ${check.limit}` }] : [];
    case "maxWords": {
      const n = wordCount(text);
      return n > check.limit! ? [{ detail: `is ${n} words; the team's limit is ${check.limit}` }] : [];
    }
  }
}

/**
 * The reasons a check cannot be saved: it flags its own good example, or
 * lets its own not-this example through. Said with the page's own words.
 */
export function checkExampleProblems(check: TeamCheck): string[] {
  return [
    ...(runCheck(check, check.good).length ? [`"${check.name}" flags its own good example: "${check.good}".`] : []),
    ...(runCheck(check, check.notThis).length ? [] : [`"${check.name}" does not catch its own not-this example: "${check.notThis}".`]),
  ];
}

/** A check as a sentence: "The subject must not contain “lifetime”. Only for: Marketing, Reminder." */
export function describeCheck(check: TeamCheck): string {
  const field = CHECK_FIELD_LABELS[check.field];
  const what =
    check.kind === "mustNotContain"
      ? `must not contain ${either(check.values)}`
      : check.kind === "mustContain"
        ? `must contain ${either(check.values)}`
        : `is at most ${check.limit} ${CHECK_LIMIT_RANGE[check.kind].unit}`;
  const when = [...check.when.messageTypes, ...check.when.channels, ...check.when.sends].map((c) => CHECK_CONDITION_LABELS[c]);
  return `The ${field} ${what}.${when.length ? ` Only for: ${when.join(", ")}.` : ""}`;
}
