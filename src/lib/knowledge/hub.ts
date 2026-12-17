/**
 * DEMO. The knowledge hub: the business terms a campaign is built from, kept
 * once and picked from everywhere. Switched on by DEMO_KNOWLEDGE_HUB.
 *
 * Two kinds of thing live here and are kept apart on purpose. Exact things
 * (deals, audiences, campaign types, blocks) are records people pick and the
 * app copies letter for letter. Guidance (angles, style and visual notes) is
 * prose for whoever, or whatever, writes the campaign.
 *
 * The defaults below are examples typed in from the demo campaigns. The real
 * hub would read deals and block names from Braze.
 */
import { z } from "zod";
import { LEGACY_SPEC_TEMPLATES } from "@/lib/email-layout";
import {
  BADGES,
  DISCLAIMERS,
  EMAIL_TEMPLATES,
  MESSAGE_TYPES,
  OFFER_DURATIONS,
  SENDERS,
  SPEC_CHANNELS,
  type CampaignDetails,
} from "@/lib/spec/schema";

const text = () => z.string().default("");
const pick = <const T extends readonly [string, ...string[]]>(options: T) => z.enum(["", ...options]).default("");

export const hubDeal = z.object({
  id: z.string(),
  name: text(),
  contentBlockName: text(),
  planName: text(),
  priceMonthly: text(),
  priceTotal: text(),
  dpText: text(),
  percent: text(),
  couponCode: text(),
  liquidPriceMonthly: text(),
  liquidPriceTotal: text(),
  liquidLink: text(),
});
export type HubDeal = z.infer<typeof hubDeal>;

export const hubAudience = z.object({
  id: z.string(),
  name: text(),
  /** The last part of a campaign name, as in Renewal_EarlyRenewal-26Q4_LT. */
  code: text(),
  description: text(),
});
export type HubAudience = z.infer<typeof hubAudience>;

export const hubType = z.object({
  id: z.string(),
  name: text(),
  /** The first two parts of a campaign name: Renewal and EarlyRenewal in Renewal_EarlyRenewal-26Q4_LT. */
  nameWorkflow: text(),
  nameTopic: text(),
  promotedAction: text(),
  audienceId: text(),
  dealId: text(),
  ctaUrl: text(),
  template: pick(EMAIL_TEMPLATES),
  imageLocation: text(),
  badge: pick(BADGES),
  otherElements: text(),
  disclaimer: pick(DISCLAIMERS),
  messageType: pick(MESSAGE_TYPES),
  sender: pick(SENDERS),
  offerDuration: pick(OFFER_DURATIONS),
  channels: z.array(z.enum(SPEC_CHANNELS)).default(["email"]),
});
export type HubType = z.infer<typeof hubType>;

export const hubAngle = z.object({
  id: z.string(),
  name: text(),
  /** One line that sells the angle to the person choosing. */
  pitch: text(),
  /** The main topic it writes. `{plan}` and `{action}` come from the form. */
  topic: text(),
  elements: text(),
});
export type HubAngle = z.infer<typeof hubAngle>;

/** The parts of the hub that can each be kept on a page of their own. */
export const HUB_SECTIONS = ["deals", "audiences", "types", "blocks", "angles", "style", "visuals"] as const;
export type HubSection = (typeof HUB_SECTIONS)[number];
export const SECTION_LABELS: Record<HubSection, string> = {
  deals: "Deals",
  audiences: "Audiences",
  types: "Campaign types",
  blocks: "Content blocks",
  angles: "Angles",
  style: "Style notes",
  visuals: "Visual notes",
};

/** Where a section was last read from, and whether that read was good. */
export const hubSource = z.object({
  /** The Confluence page's id; "" while the section is kept by hand. */
  page: text(),
  title: text(),
  version: z.number().nullable().default(null),
  /** When the section was last replaced by what the page says. */
  syncedAt: z.string().nullable().default(null),
  /** Why the last read was not used. The section keeps what it had. */
  error: z.string().nullable().default(null),
});
export type HubSource = z.infer<typeof hubSource>;

export const knowledgeHub = z.object({
  deals: z.array(hubDeal).default([]),
  audiences: z.array(hubAudience).default([]),
  types: z.array(hubType).default([]),
  /** The content block that goes with each offer length, and the footer. */
  blocks: z.object({ five_days: text(), three_days: text(), footer: text() }).prefault({}),
  angles: z.array(hubAngle).default([]),
  guidance: z.object({ style: text(), visuals: text() }).prefault({}),
  sources: z.partialRecord(z.enum(HUB_SECTIONS), hubSource).default({}),
});
export type KnowledgeHub = z.infer<typeof knowledgeHub>;

const LIQUID = { liquidLink: "link_currency" };

export const DEFAULT_HUB: KnowledgeHub = knowledgeHub.parse({
  deals: [
    {
      id: "basic_2y",
      name: "2-year Basic",
      contentBlockName: "Catalog_retention_p23",
      planName: "2-year Basic plan",
      priceMonthly: "$3.39",
      priceTotal: "$81.36",
      dpText: "a 2-year plan at a special price",
      percent: "20%",
      liquidPriceMonthly: "price_1m-2y_basic",
      liquidPriceTotal: "price_2y_basic",
      ...LIQUID,
    },
    {
      id: "complete_2y",
      name: "2-year Complete",
      contentBlockName: "Catalog_retention_p31",
      planName: "2-year Complete plan",
      priceMonthly: "$4.09",
      priceTotal: "$98.16",
      percent: "20%",
      liquidPriceMonthly: "price_1m-2y_complete",
      liquidPriceTotal: "price_2y_complete",
      ...LIQUID,
    },
    {
      id: "complete_2y_save",
      name: "2-year Complete, save deal",
      contentBlockName: "CurrencyConverter-retention_p23",
      planName: "2-year Complete plan",
      priceMonthly: "$4.79",
      priceTotal: "$114.96",
      dpText: "the 2-year Complete plan at a special price",
      liquidPriceMonthly: "price_1m-2y_complete",
      liquidPriceTotal: "price_2y_complete",
      ...LIQUID,
    },
  ],
  audiences: [
    { id: "lt_no_autopay", name: "Long-term, no auto-payments", code: "LT", description: "Users in retention flow: long-term WEB users without auto-payments enabled" },
    { id: "lt_cancelled", name: "Long-term, turned off auto-renewal", code: "LT", description: "Long-term users who turned off auto-renewal in the last 14 days" },
    { id: "lower_plans", name: "On Basic, Standard or Plus", code: "LT", description: "Users in retention flow on Basic, Standard or Plus" },
  ],
  types: [
    {
      id: "early_renewal",
      name: "Early renewal",
      nameWorkflow: "Renewal",
      nameTopic: "EarlyRenewal",
      promotedAction: "Renew early: get a 2-year plan at a special price",
      audienceId: "lt_no_autopay",
      dealId: "basic_2y",
      ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
      template: "standard_with_image",
      imageLocation: "Hero right under the header, full width",
      badge: "personal_offer",
      otherElements: "A/B test on the subject line: two options per send. DP users get the special-price wording instead of prices.",
      disclaimer: "subscription_time",
      messageType: "marketing",
      sender: "nordvpn",
      offerDuration: "five_days",
      channels: ["email"],
    },
    {
      id: "cancellation_save",
      name: "Cancellation save",
      nameWorkflow: "Cancellation",
      nameTopic: "SaveDeal",
      promotedAction: "Stay with NordVPN: switch to a 2-year plan at a special price",
      audienceId: "lt_cancelled",
      dealId: "complete_2y_save",
      ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
      template: "standard_bullets",
      otherElements: "Three bullets, one per feature. Calm tone: they chose to leave, don't guilt them.",
      disclaimer: "subscription_time",
      messageType: "marketing",
      sender: "nordvpn",
      offerDuration: "five_days",
      channels: ["email", "push"],
    },
    {
      id: "upgrade",
      name: "Upgrade",
      nameWorkflow: "Upgrade",
      nameTopic: "Complete",
      promotedAction: "Upgrade to the 2-year Complete plan",
      audienceId: "lower_plans",
      dealId: "complete_2y",
      ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
      template: "standard_bullets",
      otherElements: "One bullet per feature the upgrade adds.",
      disclaimer: "subscription_time",
      messageType: "marketing",
      sender: "nordvpn",
      offerDuration: "three_days",
      channels: ["email", "modal", "content_card"],
    },
  ],
  // The real footer. No Braze block for the offer's countdown is known; the team names one when it exists.
  blocks: { five_days: "", three_days: "", footer: "V-footer-general-without-socials_LOC" },
  angles: [
    {
      id: "loyalty",
      name: "A thank-you",
      pitch: "You have been with us a while, so here is something better than the usual price.",
      topic: "We appreciate your loyalty, so {action} and get {plan} at a special price. Warm and personal: this is a reward, not a sale.",
      elements: "Lead with the thank-you, the price second. No countdown language before the last email.",
    },
    {
      id: "deadline",
      name: "The clock",
      pitch: "The deal is real and it ends on a date. Each email is closer to it.",
      topic: "A limited-time deal on {plan}: {action} before it ends. Each email is more urgent than the last.",
      elements: "Say how long is left in every subject line. Keep the body short.",
    },
    {
      id: "loss",
      name: "What you keep",
      pitch: "Remind them what stops working when the plan ends, then offer the way to keep it.",
      topic: "Your protection ends with your plan. {action} to keep every device covered with no gap, with {plan} at a special price.",
      elements: "One line on what they lose, then the offer. Calm, not alarming.",
    },
  ],
  guidance: {
    style: "Lead with what the user gets. One idea per email. Never guilt someone who chose to cancel. Reminders add urgency, they do not repeat the first email.",
    visuals: "People in everyday situations, calm light, brand blues. Keep the top third clear for the copy on the visual. No text baked into the image.",
  },
});

/* ------------------------------------------------------------- hub to form */

type Deal = CampaignDetails["deal"];
export type FillPatch = Partial<Omit<CampaignDetails, "deal">> & { deal?: Partial<Deal> };

const choice = <T extends string>(value: T) => ({ choice: value, other: "" });

export function dealPatch(deal: HubDeal): FillPatch {
  const { id: _id, name: _name, ...fields } = deal;
  return { deal: fields };
}

/** A deal in one line, for a list. */
export const dealSummary = (d: HubDeal): string =>
  [d.priceMonthly && `${d.priceMonthly}/month`, d.priceTotal && `${d.priceTotal} in total`, d.percent && `${d.percent} off`, d.dpText && "DP wording"]
    .filter(Boolean)
    .join(", ") || d.planName;

/**
 * The campaign name the naming rule asks for, Workflow_Topic-Quarter_Segment,
 * from the type, the campaign's quarter and the audience's code. "" when the
 * hub does not hold all three parts, so a half-built name is never offered.
 */
export function campaignNameFor(hub: KnowledgeHub, type: HubType, quarter: string | null): string {
  const part = (s: string) => s.trim().replace(/[^A-Za-z0-9-]+/g, "");
  const [workflow, topic] = [part(type.nameWorkflow), part(type.nameTopic)];
  const code = part(hub.audiences.find((a) => a.id === type.audienceId)?.code ?? "");
  if (!workflow || !topic || !code) return "";
  const when = part(quarter ?? "");
  return `${workflow}_${topic}${when ? `-${when}` : ""}_${code}`;
}

/** A campaign type resolved against the hub: its name, its audience, its deal and the blocks its offer length implies. */
export function typePatch(hub: KnowledgeHub, type: HubType, quarter: string | null = null): FillPatch {
  const audience = hub.audiences.find((a) => a.id === type.audienceId);
  const deal = hub.deals.find((d) => d.id === type.dealId);
  const name = campaignNameFor(hub, type, quarter);
  return {
    ...(name && { campaignName: name }),
    promotedAction: type.promotedAction,
    ...(audience && { mainTg: audience.description }),
    ctaUrl: type.ctaUrl,
    emailTemplate: {
      ...(LEGACY_SPEC_TEMPLATES[type.template] ?? { text: "", image: "" }),
      imageLocation: type.imageLocation,
      badge: choice(type.badge),
      templateNote: "",
      otherTemplate: null,
    },
    otherElements: type.otherElements,
    disclaimer: choice(type.disclaimer),
    messageType: type.messageType,
    sender: choice(type.sender),
    offerDuration: choice(type.offerDuration),
    contentBlock: { offerDuration: type.offerDuration ? hub.blocks[type.offerDuration] : "", footer: hub.blocks.footer },
    channels: SPEC_CHANNELS.filter((c) => type.channels.includes(c)),
    ...(deal && dealPatch(deal)),
  };
}

export function typeSummary(hub: KnowledgeHub, type: HubType): string {
  const deal = hub.deals.find((d) => d.id === type.dealId);
  const audience = hub.audiences.find((a) => a.id === type.audienceId);
  return [
    type.offerDuration === "five_days" ? "5-day deal" : type.offerDuration === "three_days" ? "3-day deal" : "",
    deal?.name,
    audience?.name,
    `${type.channels.length} channel${type.channels.length === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function anglePatch(angle: HubAngle, details: CampaignDetails): FillPatch {
  const plan = details.deal.planName.trim() ? `the ${details.deal.planName.trim().replace(/^the\s+/i, "")}` : "the plan";
  const said = details.promotedAction.trim().replace(/[.:].*$/, "");
  const action = said ? said.charAt(0).toLowerCase() + said.slice(1) : "take the offer";
  const fill = (s: string) => s.replaceAll("{plan}", plan).replaceAll("{action}", action)
      // The action is written lower case; it may land at the start of a sentence.
      .replace(/(^|[.!?]\s+)([a-z])/g, (_, before: string, c: string) => before + c.toUpperCase());
  return { mainTopic: fill(angle.topic), otherElements: angle.elements };
}
