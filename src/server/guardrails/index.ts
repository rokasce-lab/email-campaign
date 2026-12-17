/**
 * The guardrail runner. Called on every content_versions write — human-typed
 * or generated, no exceptions — and again at the assembly gate.
 *
 * `fail` blocks the state transition. `warn` requires an explicit, recorded
 * dismissal. Order is cheap-to-expensive so the common case short-circuits on
 * structure before anything scans text.
 *
 * An admin can set a rule's state (lib/rules/rule-states.ts): `off` drops its
 * findings, `advise` makes them warnings, `block` makes them failures. A rule
 * with no state set keeps the level its checker gives, so with none set the
 * findings are exactly what they were before states existed.
 *
 * The team's own checks, read from its pages (./team.ts), run here too, each
 * under its own rule id, so states, overrides and skips apply to them alike.
 */
import type { BriefFacts } from "@/lib/schemas/brief";
import type { CopyPayload, LintFinding } from "@/lib/schemas/copy";
import { walkFields } from "@/lib/schemas/copy";
import {
  checkGrounding,
  checkOfferCompleteness,
  checkUrgencyConsistency,
  DEFAULT_TOKEN_ALLOWLIST,
} from "./grounding";
import {
  CHECKERS,
  DEFAULT_LEXICONS,
  DEFAULT_LIMITS,
  checkDeclaredLimit,
  checkLexicons,
  type Lexicons,
  type Limits,
} from "./lint";
import { checkCopyLinks, checkUrlRef, checkUrls } from "./urls";
import { checkTeamRules, type TeamCheckContext } from "./team";
import { parseCopyLinks, withLinkLabels } from "@/lib/copy-links";
import type { RuleStates } from "@/lib/rules/rule-states";
import type { TeamCheck } from "@/lib/rules/team-checks";

export type GuardrailConfig = {
  limits: Limits;
  lexicons: Lexicons;
  tokenAllowlist: string[];
  /** Disclaimer IDs that currently exist and are active. */
  knownDisclaimerIds: string[];
  /** The states an admin set, resolved for the campaign's product; a rule not in it keeps its checker's level. */
  ruleStates: RuleStates;
  /** Links a page allows in copy besides the fact sheet's, for the campaign's product. */
  allowedLinks: string[];
  /** Wording only a disclaimer may carry, from a page; null for the app's own list. */
  disclaimerWording: string[] | null;
  /** The checks the team's pages define for the campaign's product. */
  teamChecks: TeamCheck[];
};

export const DEFAULT_CONFIG: GuardrailConfig = {
  limits: DEFAULT_LIMITS,
  lexicons: DEFAULT_LEXICONS,
  tokenAllowlist: DEFAULT_TOKEN_ALLOWLIST,
  knownDisclaimerIds: [],
  ruleStates: {},
  allowedLinks: [],
  disclaimerWording: null,
  teamChecks: [],
};

/** Phrases that mean someone is writing legal text by hand (§6.4 rule 4). */
const DISCLAIMER_SMELL = [
  "automatically renew",
  "terms and conditions",
  "privacy policy",
  "subscription based",
  "cancel at any time",
  "vat may apply",
];

/**
 * Everything about the cell being checked that is not the payload or the facts.
 *
 * A context object rather than a positional `sequence`, because the sequence
 * enum is gone and what replaced it is three separate things: which day count
 * this cell should quote, which counts are legitimate elsewhere in the
 * campaign, and the character limits its block declares.
 */
export type GuardrailContext = {
  /** The day count this cell should be quoting; null disables the urgency check. */
  expectedDays?: number | null;
  /** Every day count legitimate anywhere in this campaign. */
  knownDays?: number[];
  /**
   * The block's own limits, from the brief. Push ships 28/38; the rest are a
   * blank the retention person fills in. Always warn, never block.
   */
  blockLimits?: { titleLimit: number | null; bodyLimit: number | null };
  /**
   * Whether this email's template renders a bullet list. Bullets on a template
   * with no slot are dropped silently at assembly — the copywriter approves
   * text nobody will see — so they fail here instead.
   */
  templateSupportsBullets?: boolean;
} & TeamCheckContext;

export function runGuardrails(
  payload: CopyPayload,
  facts: BriefFacts,
  ctx: GuardrailContext = {},
  config: Partial<GuardrailConfig> = {},
): LintFinding[] {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const findings: LintFinding[] = [];
  const expectedDays = ctx.expectedDays ?? null;
  const knownDays = ctx.knownDays ?? facts.offerWindowDays;
  const blockLimits = ctx.blockLimits ?? { titleLimit: null, bodyLimit: null };

  // 1. Every text leaf: grounding, URLs, lexicons, urgency.
  for (const { path, field } of walkFields(payload)) {
    if (!field.text.trim()) continue;
    // Links are checked as links; every other check reads the words a customer sees.
    const text = withLinkLabels(field.text);
    findings.push(
      ...checkCopyLinks(field.text, facts, path),
      ...checkGrounding(text, facts, path, {
        tokenAllowlist: cfg.tokenAllowlist,
      }),
      ...checkUrls(text, facts, path, cfg.allowedLinks),
      ...checkLexicons(text, path, cfg.lexicons),
      ...checkUrgencyConsistency(text, expectedDays, knownDays, path),
    );
  }

  // 2. Per-channel structure and length.
  if (payload.channel === "email") {
    const chosen =
      payload.subjectOptions[payload.subjectChosen] ?? payload.subjectOptions[0];
    findings.push(
      ...CHECKERS.subject(
        chosen?.text ?? "",
        `subjectOptions.${payload.subjectChosen}`,
        cfg.limits,
      ),
      ...CHECKERS.preheader(payload.preheader.text, "preheader", cfg.limits),
      ...CHECKERS.header(payload.header.text, "header", cfg.limits),
      ...CHECKERS.cta(payload.cta.label.text, "cta.label", cfg.limits),
      ...CHECKERS.copyOnVisual(
        payload.copyOnVisual.text,
        "copyOnVisual",
        cfg.limits,
      ),
      ...checkUrlRef(payload.cta.urlRef, facts, "cta.urlRef"),
    );

    const bodyText = [
      payload.body.opening.text,
      ...payload.body.paragraphs.map((p) => p.text),
      ...payload.body.bullets.map((b) => `${b.lead.text} ${b.text.text}`),
      payload.body.offerLine.text,
      payload.body.closing.text,
    ]
      .filter(Boolean)
      .join(" ");
    findings.push(...CHECKERS.bodyTotal(bodyText, "body", cfg.limits));

    if (payload.body.bullets.length > cfg.limits.bulletsMax)
      findings.push({
        rule: "bullets_max",
        level: "fail",
        detail: `${payload.body.bullets.length} bullets; the design system allows ${cfg.limits.bulletsMax}.`,
        fieldPath: "body.bullets",
      });

    // Assembly drops bullets on a template with no bullet list, so copy that
    // has them would ship without them.
    if (ctx.templateSupportsBullets === false && payload.body.bullets.length > 0)
      findings.push({
        rule: "bullets_without_slot",
        level: "fail",
        detail: `${payload.body.bullets.length} bullet(s) are dropped from the email: this template has no bullet list. Pick Bullet points or Icons in Campaign details, or move them into a paragraph.`,
        fieldPath: "body.bullets",
      });

    payload.body.bullets.forEach((b, i) =>
      findings.push(
        ...CHECKERS.bulletLead(
          b.lead.text,
          `body.bullets.${i}.lead`,
          cfg.limits,
        ),
      ),
    );

    findings.push(
      ...checkOfferCompleteness(
        payload.body.offerLine.text,
        facts,
        "body.offerLine",
      ),
      ...checkDisclaimer(payload, facts, cfg),
    );
  }

  // Notification length is checked against the limit the BRIEF declares, and
  // always as a warning. The approved source documents run over their own
  // stated limits — Early Renewal's push bodies are 60+ characters against a
  // declared 38 — so blocking here would reject work that shipped.
  if (payload.channel === "push" || payload.channel === "mini_inapp") {
    findings.push(
      ...checkDeclaredLimit(
        payload.title.text,
        blockLimits.titleLimit ?? cfg.limits.pushTitleMax,
        "title",
        "Push title",
      ),
      ...checkDeclaredLimit(
        payload.body.text,
        blockLimits.bodyLimit ?? cfg.limits.pushBodyMax,
        "body",
        "Push body",
      ),
    );
  }

  if (payload.channel === "ucp_banner") {
    findings.push(
      ...checkDeclaredLimit(payload.title.text, blockLimits.titleLimit, "title", "UCP banner header"),
      ...checkDeclaredLimit(payload.body.text, blockLimits.bodyLimit, "body", "UCP banner body"),
    );
  }

  if (payload.channel === "slide_up") {
    findings.push(
      ...checkDeclaredLimit(
        payload.body.text,
        blockLimits.bodyLimit,
        "body",
        "Slide-up body",
      ),
      ...checkUrlRef(payload.cta.urlRef, facts, "cta.urlRef"),
    );
  }

  if (
    payload.channel === "modal" ||
    payload.channel === "content_card" ||
    payload.channel === "maxi_inapp"
  ) {
    const label = payload.channel === "content_card" ? "Content card" : "Modal";
    findings.push(
      ...CHECKERS.cta(payload.cta.label.text, "cta.label", cfg.limits),
      ...checkUrlRef(payload.cta.urlRef, facts, "cta.urlRef"),
      ...checkOfferCompleteness(payload.offerLine.text, facts, "offerLine"),
      ...checkDeclaredLimit(
        payload.title.text,
        blockLimits.titleLimit,
        "title",
        `${label} title`,
      ),
      ...checkDeclaredLimit(
        payload.bodyParagraphs.map((p) => p.text).join("\n\n"),
        blockLimits.bodyLimit,
        "bodyParagraphs",
        `${label} body`,
      ),
    );
  }

  findings.push(...checkTeamRules(payload, cfg.teamChecks, ctx));

  return withRuleStates(dedupe(findings), cfg.ruleStates);
}

function checkDisclaimer(
  payload: Extract<CopyPayload, { channel: "email" }>,
  facts: BriefFacts,
  cfg: GuardrailConfig,
): LintFinding[] {
  const out: LintFinding[] = [];
  const id = payload.disclaimerId;

  if (id) {
    if (cfg.knownDisclaimerIds.length && !cfg.knownDisclaimerIds.includes(id))
      out.push({
        rule: "disclaimer_unknown",
        level: "fail",
        detail: `Disclaimer "${id}" is not in the approved library.`,
        fieldPath: "disclaimerId",
      });
    else if (facts.disclaimerIds.length && !facts.disclaimerIds.includes(id))
      out.push({
        rule: "disclaimer_mismatch",
        level: "fail",
        detail: `The brief specifies disclaimer(s) ${facts.disclaimerIds.join(", ")}, but this email uses "${id}".`,
        fieldPath: "disclaimerId",
      });
  } else if (facts.disclaimerIds.length > 0) {
    out.push({
      rule: "disclaimer_missing",
      level: "fail",
      detail: `The brief requires a disclaimer (${facts.disclaimerIds.join(", ")}) but none is selected.`,
      fieldPath: "disclaimerId",
    });
  }

  // Legal text typed into the body instead of referenced from the library.
  // A link's words are not: "read our [terms and conditions](terms_url)" points at them.
  const bodyText = [
    payload.body.opening.text,
    ...payload.body.paragraphs.map((p) => p.text),
    payload.body.closing.text,
  ]
    .flatMap((t) => parseCopyLinks(t).flatMap((seg) => (seg.kind === "text" ? [seg.text] : [])))
    .join(" ")
    .toLowerCase();

  for (const smell of cfg.disclaimerWording ?? DISCLAIMER_SMELL)
    if (bodyText.includes(smell.toLowerCase()))
      out.push({
        rule: "disclaimer_in_body",
        level: "warn",
        detail: `"${smell}" reads like disclaimer text. Legal wording is added in Admin → Email output → Disclaimer library and chosen in the Disclaimer field, not typed in the body.`,
        fieldPath: "body",
        span: smell,
      });

  return out;
}

function dedupe(findings: LintFinding[]): LintFinding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.rule}|${f.fieldPath}|${f.span ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Each finding at the level its rule's state gives it; unchanged, the same array, when no state is set. */
function withRuleStates(findings: LintFinding[], states: RuleStates): LintFinding[] {
  if (Object.keys(states).length === 0) return findings;
  return findings.flatMap((f): LintFinding[] => {
    const state = states[f.rule];
    if (!state) return [f];
    if (state === "off") return [];
    const level = state === "block" ? "fail" : "warn";
    return [f.level === level ? f : { ...f, level }];
  });
}

export const hasBlocking = (findings: LintFinding[]): boolean =>
  findings.some((f) => f.level === "fail");

export { checkGrounding, checkUrls, checkLexicons };
