import { z } from "zod";

/**
 * Whether each guardrail rule runs, and what its finding does. `block` holds
 * the campaign until the copy is fixed or a named person overrides the
 * finding; `advise` shows it as a warning; `off` does not report it. An admin
 * sets a state per product, with "all products" filling the rules a product
 * leaves unset, and a rule set nowhere does what it always did: its
 * `defaultState` here is the level its checker gives it.
 *
 * The ids are the `rule` the checkers already put on every finding, so stored
 * states, overrides and the history of old findings all name the same thing.
 */
export const RULE_STATES = ["off", "advise", "block"] as const;
export type RuleState = (typeof RULE_STATES)[number];

export const RULE_STATE_LABELS: Record<RuleState, string> = {
  off: "Off",
  advise: "Advise",
  block: "Block",
};

export const RULE_GROUPS = ["Facts", "Links", "Disclaimer", "Words", "Length and structure"] as const;
export type RuleGroup = (typeof RULE_GROUPS)[number];

export type GuardrailRule = { label: string; group: RuleGroup; defaultState: Exclude<RuleState, "off"> };

export const GUARDRAIL_RULES = {
  numeric_grounding: { label: "Prices and numbers come from the fact sheet", group: "Facts", defaultState: "block" },
  coupon_grounding: { label: "Coupon codes come from the fact sheet", group: "Facts", defaultState: "block" },
  offer_completeness: { label: "The offer line carries the price and the code", group: "Facts", defaultState: "block" },
  urgency_consistency: { label: "Day counts belong to this send", group: "Facts", defaultState: "advise" },

  url_allowlist: { label: "Links are on the fact sheet", group: "Links", defaultState: "block" },
  url_forbidden_host: { label: "No internal or working hosts", group: "Links", defaultState: "block" },
  url_insecure: { label: "Links use HTTPS", group: "Links", defaultState: "block" },
  url_ref_unknown: { label: "The button links to one of the campaign's links", group: "Links", defaultState: "block" },
  link_key_unknown: { label: "Links in the text are the campaign's links", group: "Links", defaultState: "block" },
  link_not_allowed_here: { label: "Links only in the body text", group: "Links", defaultState: "block" },

  disclaimer_missing: { label: "The disclaimer the brief asks for is chosen", group: "Disclaimer", defaultState: "block" },
  disclaimer_mismatch: { label: "The disclaimer is the one the brief names", group: "Disclaimer", defaultState: "block" },
  disclaimer_unknown: { label: "The disclaimer is in the approved library", group: "Disclaimer", defaultState: "block" },
  disclaimer_in_body: { label: "No legal wording typed into the body", group: "Disclaimer", defaultState: "advise" },

  banned_phrase: { label: "Banned claims", group: "Words", defaultState: "block" },
  spam_lexicon: { label: "Spam-filter words", group: "Words", defaultState: "advise" },
  spam_allcaps: { label: "All-caps words", group: "Words", defaultState: "advise" },
  spam_exclamation: { label: "Repeated exclamation marks", group: "Words", defaultState: "advise" },

  required: { label: "Subject, pre-header, header, CTA and body are filled in", group: "Length and structure", defaultState: "block" },
  subject_max_chars: { label: "Subject, maximum length", group: "Length and structure", defaultState: "block" },
  subject_target_chars: { label: "Subject, target length", group: "Length and structure", defaultState: "advise" },
  preheader_min_chars: { label: "Pre-header, minimum length", group: "Length and structure", defaultState: "advise" },
  preheader_max_chars: { label: "Pre-header, maximum length", group: "Length and structure", defaultState: "advise" },
  body_words_min: { label: "Email body, minimum words", group: "Length and structure", defaultState: "advise" },
  body_words_max: { label: "Email body, maximum words", group: "Length and structure", defaultState: "advise" },
  cta_words: { label: "Call to action, word count", group: "Length and structure", defaultState: "advise" },
  copy_on_visual_words: { label: "Copy on the visual, maximum words", group: "Length and structure", defaultState: "block" },
  bullets_max: { label: "Maximum bullets", group: "Length and structure", defaultState: "block" },
  bullet_lead_words: { label: "Bullet lead, maximum words", group: "Length and structure", defaultState: "advise" },
  bullets_without_slot: { label: "Bullets only on a template with a bullet list", group: "Length and structure", defaultState: "block" },
  declared_limit: { label: "Lengths the brief declares for notifications and in-app messages", group: "Length and structure", defaultState: "advise" },
} as const satisfies Record<string, GuardrailRule>;

export type GuardrailRuleId = keyof typeof GUARDRAIL_RULES;
export const GUARDRAIL_RULE_IDS = Object.keys(GUARDRAIL_RULES) as GuardrailRuleId[];

export const isGuardrailRule = (id: string): id is GuardrailRuleId => Object.hasOwn(GUARDRAIL_RULES, id);

/**
 * A check the team defined on its pages (lib/rules/team-checks.ts) has an id
 * made from its name, "team:no-lifetime-deals", so a page read again keeps the
 * same id and the states, overrides and skips given to it still apply. The
 * prefix keeps it apart from every rule the app has built in.
 */
export const TEAM_RULE_PREFIX = "team:";
const TEAM_RULE_ID = /^team:[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isTeamRuleId = (id: string): boolean => TEAM_RULE_ID.test(id);

/** A team check reports its findings as advice until an admin sets it to block. */
export const TEAM_CHECK_DEFAULT_STATE: Exclude<RuleState, "off"> = "advise";

/** A team check's name, as near as its id keeps it: "team:no-lifetime-deals" is "No lifetime deals". */
const teamRuleLabel = (id: string): string => {
  const words = id.slice(TEAM_RULE_PREFIX.length).replace(/-/g, " ");
  return `${words[0].toUpperCase()}${words.slice(1)}`;
};

/** How a person knows a rule; a finding from a rule the app no longer has keeps its id. */
export const ruleLabel = (id: string): string =>
  isGuardrailRule(id) ? GUARDRAIL_RULES[id].label : isTeamRuleId(id) ? teamRuleLabel(id) : id;

/** The states an admin set for one scope: only the rules they set, so the rest keep their default. */
export type RuleStates = Partial<Record<string, RuleState>>;

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * One scope's stored states. An entry for a rule the app no longer has, or a
 * state it does not know, is dropped rather than failing the whole rules save.
 * A team check's state is kept while its page no longer lists it, so the check
 * comes back as it was if the page lists it again.
 */
export const ruleStates = z.preprocess(
  (v) =>
    Object.fromEntries(
      Object.entries(asObject(v)).filter(([id, s]) => (isGuardrailRule(id) || isTeamRuleId(id)) && RULE_STATES.includes(s as RuleState)),
    ),
  z.record(z.string(), z.enum(RULE_STATES)),
);

/** Every scope's states, kept with the team rules: "all" for all products, then one set per product id. */
export const teamRuleStates = z.preprocess(
  (v) => ({ all: asObject(v).all, products: asObject(asObject(v).products) }),
  z.object({ all: ruleStates, products: z.record(z.string(), ruleStates) }),
);
export type TeamRuleStates = z.infer<typeof teamRuleStates>;
