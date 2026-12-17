/**
 * The team's own checks and lists, as the guardrail runner applies them for
 * one campaign's product. A list or a limit a page gives takes the place of
 * the one in Settings; with no page giving one, Settings applies unchanged. A
 * page's lower limit above an upper one from elsewhere comes down to it.
 * A team check's finding is advice until an admin sets the check to block,
 * and carries the check's good example so the person fixing the copy sees
 * what the team wants, not only what it does not.
 */
import { withLinkLabels } from "@/lib/copy-links";
import { ruleStatesFor, rulesFor } from "@/lib/rules/team-rules";
import { CHANNEL_OF, CHECK_FIELD_LABELS, orderedLimits, runCheck, type CheckField, type TeamCheck } from "@/lib/rules/team-checks";
import type { RuleStates } from "@/lib/rules/rule-states";
import { walkFields, type CopyPayload, type LintFinding } from "@/lib/schemas/copy";
import type { AppConfig } from "@/server/config";
import type { Lexicons, Limits } from "./lint";

export type ProductGuardrails = {
  limits: Limits;
  lexicons: Lexicons;
  /** Links the copy may carry besides the fact sheet's. */
  allowedLinks: string[];
  /** Wording only a disclaimer may carry; null for the app's own list. */
  disclaimerWording: string[] | null;
  teamChecks: TeamCheck[];
  ruleStates: RuleStates;
};

export function guardrailsFor(
  config: Pick<AppConfig, "teamRules" | "limits" | "lexicons">,
  productId: string | null | undefined,
): ProductGuardrails {
  const rules = rulesFor(config.teamRules, productId);
  return {
    limits: orderedLimits({ ...config.limits, ...rules.limits }, rules.limits ?? {}),
    lexicons: { banned: rules.bannedPhrases ?? config.lexicons.banned, warn: rules.warningPhrases ?? config.lexicons.warn },
    allowedLinks: rules.allowedLinks ?? [],
    disclaimerWording: rules.disclaimerWording,
    teamChecks: rules.checks,
    ruleStates: ruleStatesFor(config.teamRules, productId),
  };
}

/** Which send a cell belongs to, as a check's condition names it; null for a touchpoint that is neither. */
export function sendOf(touchpoint: { key: string; name?: string }): "main" | "reminder" | null {
  const words = `${touchpoint.key} ${touchpoint.name ?? ""}`.toLowerCase();
  if (/\bmain\b/.test(words.replace(/_/g, " "))) return "main";
  if (/reminder/.test(words)) return "reminder";
  return null;
}

type Text = { path: string | undefined; text: string };
const at = (path: string, f: { text: string } | undefined): Text[] => (f ? [{ path, text: f.text }] : []);

/**
 * The texts a check on `field` reads in one message, each with the path its
 * finding points at. "Any text" is every line the message is sent with that
 * someone can change: the chosen subject and none of the subject options left
 * aside, and none of the library's lines, such as the house signature.
 */
function textsOf(payload: CopyPayload, field: CheckField): Text[] {
  if (field === "any") {
    const sent = payload.channel === "email" ? `subjectOptions.${payload.subjectOptions[payload.subjectChosen] ? payload.subjectChosen : 0}` : undefined;
    return walkFields(payload)
      .filter(({ path, field: f }) => f.source !== "library" && (!path.startsWith("subjectOptions.") || path === sent))
      .map(({ path, field: f }) => ({ path, text: f.text }));
  }
  switch (payload.channel) {
    case "email": {
      const body = [
        payload.body.opening.text,
        ...payload.body.paragraphs.map((p) => p.text),
        ...payload.body.bullets.map((b) => `${b.lead.text} ${b.text.text}`),
        payload.body.offerLine.text,
        payload.body.closing.text,
      ]
        .filter(Boolean)
        .join(" ");
      const fields: Record<Exclude<CheckField, "any">, Text[]> = {
        subject: at(`subjectOptions.${payload.subjectChosen}`, payload.subjectOptions[payload.subjectChosen] ?? payload.subjectOptions[0]),
        preheader: at("preheader", payload.preheader),
        header: at("header", payload.header),
        // The words the body word count reads.
        body: [{ path: "body", text: body }],
        offerLine: at("body.offerLine", payload.body.offerLine),
        cta: at("cta.label", payload.cta.label),
        copyOnVisual: at("copyOnVisual", payload.copyOnVisual),
      };
      return fields[field];
    }
    case "push":
    case "ucp_banner":
    case "mini_inapp":
      return field === "header" ? at("title", payload.title) : field === "body" ? at("body", payload.body) : [];
    case "slide_up":
      return field === "body" ? at("body", payload.body) : [];
    case "modal":
    case "content_card":
    case "maxi_inapp":
      if (field === "header") return at("title", payload.title);
      if (field === "body") return [{ path: "bodyParagraphs", text: payload.bodyParagraphs.map((p) => p.text).join("\n\n") }];
      if (field === "offerLine") return at("offerLine", payload.offerLine);
      if (field === "cta") return at("cta.label", payload.cta.label);
      return [];
  }
}

export type TeamCheckContext = {
  messageType?: "transactional" | "marketing";
  send?: "main" | "reminder" | null;
};

/** A check whose condition names something this cell is not, or something not known here, does not apply. */
function applies(check: TeamCheck, channel: string, ctx: TeamCheckContext): boolean {
  const { messageTypes, channels, sends } = check.when;
  if (messageTypes.length && !(ctx.messageType && messageTypes.includes(ctx.messageType))) return false;
  if (channels.length && !channels.includes(CHANNEL_OF[channel])) return false;
  if (sends.length && !(ctx.send && sends.includes(ctx.send))) return false;
  return true;
}

export function checkTeamRules(payload: CopyPayload, checks: TeamCheck[], ctx: TeamCheckContext): LintFinding[] {
  const out: LintFinding[] = [];
  for (const check of checks) {
    if (!applies(check, payload.channel, ctx)) continue;
    // Checks read the words a customer sees, as every other check does; an empty field is left to the "required" rule.
    const texts = textsOf(payload, check.field)
      .map((t) => ({ ...t, text: withLinkLabels(t.text) }))
      .filter((t) => t.text.trim());
    // "Must contain" on all the copy asks for the words somewhere in it, not in every line.
    const read: Text[] =
      check.field === "any" && check.kind === "mustContain" && texts.length ? [{ path: undefined, text: texts.map((t) => t.text).join("\n") }] : texts;
    for (const { path, text } of read)
      for (const found of runCheck(check, text))
        out.push({
          rule: check.id,
          level: "warn",
          detail: `${check.name}: the ${CHECK_FIELD_LABELS[check.field]} ${found.detail}.`,
          fieldPath: path,
          span: found.span,
          example: check.good,
        });
  }
  return out;
}
