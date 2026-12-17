import { campaignDetails, type CampaignDetails, type CampaignSpec } from "./schema";
import { layoutName, type EmailLayout } from "@/lib/email-layout";
import { describeName, namePattern, type NamingRules } from "@/lib/rules/team-rules";
import { planLabel, readPriceVariable, type PriceRole } from "@/lib/deal-block";
import { unavailableNote, unsupportedParts, type TemplateKitId } from "@/lib/template-kits";
import { isHttpsUrl, linkRowGaps } from "./links";

export type Send = { key: string; name: string };

/** A fixed duration gives its reminders; any other gives the Main email alone, since the AI cannot add a send. */
export type SendPlan =
  | { kind: "fixed"; sends: Send[] }
  | { kind: "main_only"; sends: Send[]; note: string };

const MAIN: Send = { key: "main", name: "Main" };
const REMINDER_1: Send = { key: "reminder_1", name: "Reminder 1" };
const REMINDER_2: Send = { key: "reminder_2", name: "Reminder 2" };

const SENDS_BY_DURATION: Record<string, Send[]> = {
  five_days: [MAIN, REMINDER_1, REMINDER_2],
  three_days: [MAIN, { key: "reminder", name: "Reminder" }],
};

export const OFFER_DAYS: Record<string, number> = {
  five_days: 5,
  three_days: 3,
};

const otherDuration = (spec: CampaignSpec): string => {
  const { choice, other } = spec.details.offerDuration;
  return choice === "other" ? other.trim() : "";
};

export function sendsFor(spec: CampaignSpec): SendPlan {
  const sends = SENDS_BY_DURATION[spec.details.offerDuration.choice];
  if (sends) return { kind: "fixed", sends };
  const other = otherDuration(spec);
  return {
    kind: "main_only",
    sends: [MAIN],
    note: `${other ? `Offer duration: ${other}. ` : ""}Only the Main email is written; there are no reminders.`,
  };
}

export function describeSendPlan(spec: CampaignSpec): string {
  const plan = sendsFor(spec);
  if (plan.kind === "main_only") {
    const other = otherDuration(spec);
    return other
      ? `Main only. For "${other}", only the Main email is created; pick 5 or 3 days to get reminders.`
      : "Main only. Pick 5 or 3 days to get reminders.";
  }
  const days = OFFER_DAYS[spec.details.offerDuration.choice];
  return `${days} days → ${plan.sends.map((s) => s.name).join(", ")}`;
}

/**
 * The Step 1 email template as every reader sees it. The layout is what the
 * email is built on; `other` is set when the team asked for a template the
 * choices do not cover, and then holds its description. An Other without a
 * description is not a template yet, so it never resolves.
 */
export type EmailTemplate = { layout: EmailLayout; other: string | null };

/** What an Other template is built on until the email developer follows its description. */
const OTHER_TEMPLATE_BASE: EmailLayout = { text: "plain", image: "none" };

export function emailTemplateOf(details: CampaignDetails): EmailTemplate | null {
  const { text, image, otherTemplate } = details.emailTemplate;
  if (otherTemplate !== null) {
    const description = otherTemplate.trim();
    return description ? { layout: OTHER_TEMPLATE_BASE, other: description } : null;
  }
  return text && image ? { layout: { text, image }, other: null } : null;
};

/** The layout the Step 1 template is built on, or null until the template is chosen. */
export const emailLayoutOf = (details: CampaignDetails): EmailLayout | null => emailTemplateOf(details)?.layout ?? null;

/** The Step 1 template by name, for people and prompts: "Bullet points, no image" or `Other: …`. */
export function emailTemplateName(details: CampaignDetails): string {
  const template = emailTemplateOf(details);
  if (!template) return "";
  return template.other ? `Other: ${template.other}` : layoutName(template.layout);
}

/** Names the form shows for fields a gap can name, so a gap and its field read the same. */
export const FIELD_LABELS = {
  footer: "Footer",
  offerDurationBlock: "Content block: offer duration",
  badge: "Reusable badge",
  disclaimer: "Disclaimer/Note",
};

/** A Marketing email the team marked Other: it carries no pricing, so Deal is not read. */
export const hasNoPricing = (spec: CampaignSpec): boolean =>
  spec.details.messageType === "marketing" && spec.details.marketingType.choice === "other";

const NO_DEAL = campaignDetails.shape.deal.parse({});

/**
 * The Deal values the email may use: none when it carries no pricing. The CTA
 * link variable is no price, so it stays and the link keeps its currency suffix.
 */
export const dealOf = (spec: CampaignSpec): CampaignDetails["deal"] =>
  hasNoPricing(spec) ? { ...NO_DEAL, liquidLink: spec.details.deal.liquidLink } : spec.details.deal;

export const hasDp = (spec: CampaignSpec): boolean => dealOf(spec).dpText.trim() !== "";

/* ------------------------------------------------------------ campaign name */

/**
 * `limit` issues stop the name being used: no spaces, and a length the
 * pattern can check quickly. `rule` issues only warn, because the team has not
 * settled its naming convention; nothing is refused for breaking it.
 */
export type NameIssue = { code: string; level: "limit" | "rule"; message: string };

const MAX_NAME = 150;

/** A page example cut back to its campaign part, to show next to a name that breaks the rule. */
function campaignExample(naming: NamingRules): string | null {
  const pattern = namePattern(naming, "campaign");
  for (const example of naming.examples) {
    const ends = [...example.matchAll(/[-_]/g)].map((m) => m.index).reverse();
    for (const end of [example.length, ...ends]) if (pattern.test(example.slice(0, end))) return example.slice(0, end);
  }
  return null;
}

/**
 * Checks a campaign name against the hard limits and the team's imported
 * naming rules (Admin → Rules). Before any rules are imported, only the limits apply.
 */
export function checkCampaignName(name: string, naming: NamingRules | null): NameIssue[] {
  const trimmed = name.trim();
  if (/\s/.test(trimmed))
    return [{ code: "has_space", level: "limit", message: "Leave out spaces; put a hyphen or an underscore between parts." }];
  // Checked before the pattern runs, which bounds its work on every keystroke and in the sign-off.
  if (trimmed.length > MAX_NAME)
    return [{ code: "too_long", level: "limit", message: `Keep the name to ${MAX_NAME} characters or fewer.` }];
  if (!naming || namePattern(naming, "campaign").test(trimmed)) return [];
  const example = campaignExample(naming);
  return [
    {
      code: "naming_rules",
      level: "rule",
      message: `Doesn't follow the naming rules: ${describeName(naming, "campaign")}.${example ? ` For example ${example}.` : ""}`,
    },
  ];
}

/** The issues that stop a name being used. */
export const nameLimits = (name: string, naming: NamingRules | null): NameIssue[] =>
  checkCampaignName(name, naming).filter((i) => i.level === "limit");

/* --------------------------------------------------------------------- gaps */

export type Gap = { path: string; message: string };

const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

type Choice = { choice: string; other: string };

const notOtherTemplate = (d: CampaignDetails) => d.emailTemplate.otherTemplate === null;

const REQUIRED_DETAILS: Array<{
  path: string;
  label: string;
  value: (d: CampaignDetails) => string;
  applies?: (d: CampaignDetails) => boolean;
}> = [
  { path: "jiraKey", label: "Jira ticket", value: (d) => d.jiraKey },
  { path: "campaignName", label: "Campaign name", value: (d) => d.campaignName },
  { path: "promotedAction", label: "Promoted action", value: (d) => d.promotedAction },
  { path: "mainTg", label: "Main TG", value: (d) => d.mainTg },
  { path: "mainTopic", label: "Main topic of an email", value: (d) => d.mainTopic },
  { path: "emailTemplate.text", label: "Text style", value: (d) => d.emailTemplate.text, applies: notOtherTemplate },
  { path: "emailTemplate.image", label: "Image", value: (d) => d.emailTemplate.image, applies: notOtherTemplate },
  { path: "emailTemplate.otherTemplate", label: "Template description", value: (d) => d.emailTemplate.otherTemplate ?? "", applies: (d) => d.emailTemplate.otherTemplate !== null },
  { path: "otherElements", label: "Other elements to mention", value: (d) => d.otherElements },
  { path: "messageType", label: "Message type", value: (d) => d.messageType },
  { path: "sender", label: "Sender", value: (d) => d.sender.choice },
  { path: "contentBlock.footer", label: FIELD_LABELS.footer, value: (d) => d.contentBlock.footer },
];

const OPTION_FIELDS: Array<{
  path: string;
  label: string;
  value: (d: CampaignDetails) => Choice;
}> = [
  { path: "emailTemplate.badge", label: FIELD_LABELS.badge, value: (d) => d.emailTemplate.badge },
  { path: "disclaimer", label: FIELD_LABELS.disclaimer, value: (d) => d.disclaimer },
  { path: "sender", label: "Sender", value: (d) => d.sender },
  { path: "offerDuration", label: "Offer duration", value: (d) => d.offerDuration },
  {
    path: "marketingType",
    label: "Marketing email",
    // Asked only of a marketing email; a transactional one keeps whatever was picked before.
    value: (d) => (d.messageType === "marketing" ? d.marketingType : { choice: "", other: "" }),
  },
];

type Deal = CampaignDetails["deal"];

export const PRICE_VARIABLE_FIELDS: Array<{ key: keyof Deal; label: string; role: PriceRole }> = [
  { key: "liquidPriceMonthly", label: "Monthly price variable", role: "monthly" },
  { key: "liquidPriceTotal", label: "Total price variable", role: "total" },
  { key: "liquidDiscount", label: "Discount variable", role: "discount" },
];

/** The field each gap path points at, in the words the form labels it with. Step 2's gaps already name their channel. */
const GAP_FIELD_LABELS: Record<string, string> = {
  ...Object.fromEntries([...REQUIRED_DETAILS, ...OPTION_FIELDS].map((f) => [`details.${f.path}`, f.label])),
  "details.ctaUrl": "CTA URL",
  "details.links": "Links",
  ...Object.fromEntries(PRICE_VARIABLE_FIELDS.map((f) => [`details.deal.${f.key}`, f.label])),
};

/** A gap as the "Still to fill" list shows it: the field's name first, unless the message already starts with it. */
export function gapText({ path, message }: Gap): string {
  const label = GAP_FIELD_LABELS[path];
  return !label || message.toLowerCase().startsWith(label.toLowerCase()) ? message : `${label}: ${message}`;
}

/**
 * Price variables that can't belong together: one in the wrong field, or
 * names from more than one plan or period (`price_1m-2y_basic` with
 * `price_2y_standard`), which would quote two deals in one email. Names
 * outside the block's naming pattern aren't judged here.
 */
function priceVariableGaps(deal: Deal): Gap[] {
  const gaps: Gap[] = [];
  const plans = new Map<string, string>();
  for (const f of PRICE_VARIABLE_FIELDS) {
    const name = deal[f.key].trim();
    const price = name ? readPriceVariable(name) : null;
    if (!price) continue;
    const path = `details.deal.${f.key}`;
    if (price.role !== f.role)
      gaps.push({ path, message: `${f.label}: ${name} is a ${price.role} price, not a ${f.role} one.` });
    const label = planLabel(price.plan, price.period);
    if (plans.size && !plans.has(label))
      gaps.push({
        path,
        message: `Braze variables mix plans: ${[...plans].map(([l, field]) => `${field} is ${l}`).join(", ")}, ${f.label.toLowerCase()} is ${label}. Pick one plan for all of them.`,
      });
    if (!plans.has(label)) plans.set(label, f.label.toLowerCase());
  }
  return gaps;
}

/** What step 1 still needs before the details can be signed off. Step 2's are `visualsGaps`. */
export function detailsGaps(spec: CampaignSpec, naming: NamingRules | null, kit: TemplateKitId): Gap[] {
  const d = spec.details;
  const gaps: Gap[] = [];
  const add = (path: string, message: string) =>
    gaps.push({ path, message });

  for (const f of REQUIRED_DETAILS) {
    if (f.applies && !f.applies(d)) continue;
    if (!f.value(d).trim()) add(`details.${f.path}`, `${f.label} is required.`);
  }

  if (d.jiraKey && !JIRA_KEY.test(d.jiraKey))
    add("details.jiraKey", "Jira ticket should look like RT-12345.");

  if (d.campaignName.trim())
    for (const issue of nameLimits(d.campaignName, naming))
      add("details.campaignName", issue.message);

  const needsText = (path: string, label: string, c: Choice) => {
    if (c.choice === "other" && !c.other.trim())
      add(path, `${label}: describe the other option.`);
  };

  for (const f of OPTION_FIELDS) needsText(`details.${f.path}`, f.label, f.value(d));

  // A layout picked before the product's template was set, or on another product, is flagged, never swapped.
  const { text, image, otherTemplate } = d.emailTemplate;
  for (const { part, label } of otherTemplate === null ? unsupportedParts(kit, { text: text || undefined, image: image || undefined }) : [])
    add(
      `details.emailTemplate.${part}`,
      `${label} is ${unavailableNote(kit).replace(/^Not/, "not")} Pick another ${part === "text" ? "text style" : "image"}.`,
    );

  for (const g of priceVariableGaps(dealOf(spec))) add(g.path, g.message);

  // An address the email cannot link to is not quietly dropped: the CTA would
  // point at nothing and only step 4 would say so.
  if (d.ctaUrl.trim() && !isHttpsUrl(d.ctaUrl.trim()))
    add("details.ctaUrl", "CTA URL must be a full address starting with https://, for example https://my.nordaccount.com/plans/?force_login=true");

  for (const message of linkRowGaps(d.links)) add("details.links", message);

  return gaps;
}
