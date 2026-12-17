/**
 * Length and structure lint (DESIGN.md §6.4 rule 6) plus the spam/banned
 * lexicons (rule 7).
 *
 * The limits table and both lexicons are config-as-content: seeded here as
 * defaults, then editable in the admin UI without a deploy. Deliverability
 * words are warn-only on purpose — "Last chance:" is house style in the
 * approved HeyPolo reminders, and a blocking filter would fight the brand.
 */
import type { LintFinding } from "@/lib/schemas/copy";

export type Limits = {
  subjectTarget: number;
  subjectMax: number;
  preheaderMin: number;
  preheaderMax: number;
  pushTitleMax: number;
  pushBodyMax: number;
  miniBodyMax: number;
  ctaWordsMin: number;
  ctaWordsMax: number;
  copyOnVisualWordsMax: number;
  bodyWordsMin: number;
  bodyWordsMax: number;
  bulletsMax: number;
  bulletLeadWordsMax: number;
};

export const DEFAULT_LIMITS: Limits = {
  subjectTarget: 50,
  subjectMax: 70,
  // The approved pre-headers run 31–63 characters; 40 flagged most of them.
  preheaderMin: 25,
  preheaderMax: 90,
  pushTitleMax: 40,
  pushBodyMax: 140,
  miniBodyMax: 120,
  ctaWordsMin: 2,
  ctaWordsMax: 4,
  copyOnVisualWordsMax: 6,
  // Retention emails are 25–45 words: one sentence, one offer line, a
  // closing. 60 taught the model to pad, and warned on every approved example.
  bodyWordsMin: 20,
  bodyWordsMax: 150,
  bulletsMax: 4,
  bulletLeadWordsMax: 4,
};

export type Lexicons = {
  /** Unapprovable claims and disparagement — blocking. */
  banned: string[];
  /** Spam and deliverability triggers — advisory. */
  warn: string[];
};

export const DEFAULT_LEXICONS: Lexicons = {
  banned: [
    "100% secure",
    "completely anonymous",
    "guaranteed",
    "military-grade",
    "unhackable",
    "totally private",
    "risk-free",
    "no logs whatsoever",
  ],
  warn: [
    "$$$",
    "act now",
    "buy now",
    "click here",
    "congratulations",
    "free gift",
    "limited time only",
    "urgent",
    "winner",
  ],
};

/**
 * A character limit the brief declared, rather than one the app assumes.
 *
 * Always a warning. The source documents state "(up to 28 symbols)" for push
 * titles and then ship 43-character ones, so this is guidance the copywriter
 * weighs, not a gate. A null limit means the brief left the "(up to x
 * symbols)" blank unfilled, and nothing is checked.
 */
export function checkDeclaredLimit(
  text: string,
  limit: number | null | undefined,
  fieldPath: string,
  label: string,
): LintFinding[] {
  if (limit == null || !text.trim() || text.length <= limit) return [];
  return [
    {
      rule: "declared_limit",
      level: "warn",
      detail: `${label} is ${text.length} characters; the brief declares ${limit}.`,
      fieldPath,
    },
  ];
}

export const words = (s: string): number =>
  s.trim() ? s.trim().split(/\s+/).length : 0;

const finding = (
  rule: string,
  level: "warn" | "fail",
  detail: string,
  fieldPath: string,
  span?: string,
): LintFinding => ({ rule, level, detail, fieldPath, span });

const CHECKERS = {
  subject: (t: string, p: string, l: Limits): LintFinding[] => {
    const out: LintFinding[] = [];
    if (!t.trim())
      return [finding("required", "fail", "Subject is empty.", p)];
    if (t.length > l.subjectMax)
      out.push(
        finding(
          "subject_max_chars",
          "fail",
          `Subject is ${t.length} characters; the hard limit is ${l.subjectMax}.`,
          p,
        ),
      );
    else if (t.length > l.subjectTarget)
      out.push(
        finding(
          "subject_target_chars",
          "warn",
          `Subject is ${t.length} characters; ${l.subjectTarget} or fewer reads better on mobile.`,
          p,
        ),
      );
    return out;
  },

  preheader: (t: string, p: string, l: Limits): LintFinding[] => {
    if (!t.trim())
      return [finding("required", "fail", "Pre-header is empty.", p)];
    if (t.length < l.preheaderMin)
      return [
        finding(
          "preheader_min_chars",
          "warn",
          `Pre-header is ${t.length} characters; below ${l.preheaderMin} the inbox preview pulls in body text instead.`,
          p,
        ),
      ];
    if (t.length > l.preheaderMax)
      return [
        finding(
          "preheader_max_chars",
          "warn",
          `Pre-header is ${t.length} characters; over ${l.preheaderMax} it will be truncated.`,
          p,
        ),
      ];
    return [];
  },

  header: (t: string, p: string, _l: Limits): LintFinding[] =>
    t.trim() ? [] : [finding("required", "fail", "Header is empty.", p)],

  pushTitle: (t: string, p: string, l: Limits): LintFinding[] =>
    t.length > l.pushTitleMax
      ? [
          finding(
            "push_title_max",
            "fail",
            `Push title is ${t.length} characters; the limit is ${l.pushTitleMax}.`,
            p,
          ),
        ]
      : [],

  pushBody: (t: string, p: string, l: Limits): LintFinding[] =>
    t.length > l.pushBodyMax
      ? [
          finding(
            "push_body_max",
            "fail",
            `Push body is ${t.length} characters; the limit is ${l.pushBodyMax}.`,
            p,
          ),
        ]
      : [],

  miniBody: (t: string, p: string, l: Limits): LintFinding[] =>
    t.length > l.miniBodyMax
      ? [
          finding(
            "mini_body_max",
            "fail",
            `Mini in-app body is ${t.length} characters; the limit is ${l.miniBodyMax}.`,
            p,
          ),
        ]
      : [],

  cta: (t: string, p: string, l: Limits): LintFinding[] => {
    const n = words(t);
    if (n === 0) return [finding("required", "fail", "CTA is empty.", p)];
    if (n < l.ctaWordsMin || n > l.ctaWordsMax)
      return [
        finding(
          "cta_words",
          "warn",
          `CTA is ${n} word(s); ${l.ctaWordsMin}–${l.ctaWordsMax} reads best on a button.`,
          p,
        ),
      ];
    return [];
  },

  copyOnVisual: (t: string, p: string, l: Limits): LintFinding[] => {
    const n = words(t);
    if (n > l.copyOnVisualWordsMax)
      return [
        finding(
          "copy_on_visual_words",
          "fail",
          `Copy on the visual is ${n} words; the brand rule is ${l.copyOnVisualWordsMax} or fewer.`,
          p,
        ),
      ];
    return [];
  },

  bodyTotal: (t: string, p: string, l: Limits): LintFinding[] => {
    const n = words(t);
    if (n === 0) return [finding("required", "fail", "Body is empty.", p)];
    if (n < l.bodyWordsMin)
      return [
        finding(
          "body_words_min",
          "warn",
          `Body is ${n} words; under ${l.bodyWordsMin} usually means the value is not explained.`,
          p,
        ),
      ];
    if (n > l.bodyWordsMax)
      return [
        finding(
          "body_words_max",
          "warn",
          `Body is ${n} words; over ${l.bodyWordsMax} fights the "keep it simple" rule.`,
          p,
        ),
      ];
    return [];
  },

  bulletLead: (t: string, p: string, l: Limits): LintFinding[] =>
    words(t) > l.bulletLeadWordsMax
      ? [
          finding(
            "bullet_lead_words",
            "warn",
            `Bullet lead is ${words(t)} words; ${l.bulletLeadWordsMax} or fewer keeps the list scannable.`,
            p,
          ),
        ]
      : [],
} satisfies Record<
  string,
  (t: string, p: string, l: Limits) => LintFinding[]
>;

export function checkLexicons(
  text: string,
  fieldPath: string,
  lexicons: Lexicons = DEFAULT_LEXICONS,
): LintFinding[] {
  const out: LintFinding[] = [];
  const lower = text.toLowerCase();

  for (const phrase of lexicons.banned)
    if (lower.includes(phrase.toLowerCase()))
      out.push(
        finding(
          "banned_phrase",
          "fail",
          `"${phrase}" is an unapprovable claim and cannot ship.`,
          fieldPath,
          phrase,
        ),
      );

  for (const phrase of lexicons.warn)
    if (lower.includes(phrase.toLowerCase()))
      out.push(
        finding(
          "spam_lexicon",
          "warn",
          `"${phrase}" is a common spam-filter trigger.`,
          fieldPath,
          phrase,
        ),
      );

  const shouty = text.match(/\b[A-Z]{4,}\b/g) ?? [];
  if (shouty.length > 1)
    out.push(
      finding(
        "spam_allcaps",
        "warn",
        `${shouty.length} all-caps words (${shouty.slice(0, 3).join(", ")}…) hurt deliverability.`,
        fieldPath,
      ),
    );

  if (/!{2,}/.test(text))
    out.push(
      finding(
        "spam_exclamation",
        "warn",
        "Repeated exclamation marks hurt deliverability.",
        fieldPath,
      ),
    );

  return out;
}

export { CHECKERS };
