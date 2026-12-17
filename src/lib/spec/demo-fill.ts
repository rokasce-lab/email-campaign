/**
 * DEMO. Ways of filling Campaign details with less typing, to show the team
 * and ask which they would use. Switched on by DEMO_FILL_MODES; nothing here
 * runs otherwise.
 *
 * Every mode produces a patch for the same form, so what people compare is how
 * they get to a filled form, not a different form. The types, deals and
 * angles come from the knowledge hub (`lib/knowledge/hub.ts`); the pasted
 * brief is read by patterns here where the real thing would use the AI.
 */
import type { FillPatch } from "@/lib/knowledge/hub";
import { SPEC_CHANNELS, type CampaignDetails, type Channel } from "./schema";

export const FILL_MODES = [
  { id: "type", label: "Campaign type", blurb: "Pick the kind of campaign; the usual choices are filled in." },
  { id: "copy", label: "Copy a past campaign", blurb: "Start from one that already ran; change what differs." },
  { id: "paste", label: "Paste a brief", blurb: "Paste your notes; the form is filled from them." },
  { id: "deal", label: "Pick the deal", blurb: "Choose the deal from a list instead of typing its prices and variables." },
  { id: "angle", label: "Pick an angle", blurb: "Choose from three ways to tell it; the topic is written for you." },
] as const;
export type FillMode = (typeof FILL_MODES)[number]["id"];

type Deal = CampaignDetails["deal"];
export type { FillPatch };

const choice = <T extends string>(value: T) => ({ choice: value, other: "" });

/* --------------------------------------------------------------- past campaign */

/** Everything but what identifies the campaign it came from. */
export function copyPatch(from: CampaignDetails): FillPatch {
  const { jiraKey: _jira, campaignName: _name, ...rest } = from;
  return rest;
}

/* -------------------------------------------------------------- pasted brief */

export const SAMPLE_BRIEF = `RT-14402 - Early renewal, Q1
Name: Renewal_EarlyRenewal-27Q1_LT
Goal: renew early and get a 2-year plan at a special price
Audience: long-term web users without auto-payments enabled
We want to thank loyal users whose subscription ends soon and give them a reason to renew now, not at expiry.
Deal: 2-year Basic plan, $3.39/month, $81.36 in total, 20% off. Content block Catalog_retention_p23.
Runs for 5 days. Email and push.
Link: https://my.nordaccount.com/plans/?force_login=true
From NordVPN, marketing.`;

const LABELLED: Array<{ key: "campaignName" | "promotedAction" | "mainTg" | "mainTopic"; labels: RegExp }> = [
  { key: "campaignName", labels: /^(?:campaign\s+)?name\s*[:=]\s*(.+)$/i },
  { key: "promotedAction", labels: /^(?:goal|promoted action|action|objective)\s*[:=]\s*(.+)$/i },
  { key: "mainTg", labels: /^(?:audience|target group|target|tg|main tg|segment)\s*[:=]\s*(.+)$/i },
  { key: "mainTopic", labels: /^(?:topic|main topic|message|idea)\s*[:=]\s*(.+)$/i },
];

const CHANNEL_WORDS: Array<[Channel, RegExp]> = [
  ["email", /\be-?mails?\b/i],
  ["push", /\bpush\b/i],
  ["modal", /\b(?:modal|full-?screen|in-?app message)\b/i],
  ["slide_up", /\bslide-?\s?up\b/i],
  ["content_card", /\bcontent\s?cards?\b/i],
  ["ucp_banner", /\b(?:ucp|account)\s+banner\b/i],
];

/**
 * Reads a pasted brief by pattern: labelled lines, a ticket key, prices, a
 * plan name, a link, a duration, channel names. It stands in for the AI in
 * the demo, so it only finds what is written in a recognisable way.
 */
export function fromPastedBrief(text: string): FillPatch {
  const patch: FillPatch = {};
  const deal: Partial<Deal> = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const jira = text.match(/\b[A-Z][A-Z0-9]+-\d+\b/);
  if (jira) patch.jiraKey = jira[0];

  const unlabelled: string[] = [];
  for (const line of lines) {
    const hit = LABELLED.find((l) => l.labels.test(line));
    if (hit) patch[hit.key] = line.match(hit.labels)![1].trim().replace(/^./, (c) => (hit.key === "campaignName" ? c : c.toUpperCase()));
    else if (!/^[\w ]{2,20}[:=]/.test(line) && !/^\b[A-Z][A-Z0-9]+-\d+\b/.test(line) && line.split(/\s+/).length >= 8) unlabelled.push(line);
  }
  // A sentence nobody labelled is most likely the idea of the campaign.
  if (!patch.mainTopic && unlabelled[0]) patch.mainTopic = unlabelled[0];

  const url = text.match(/https:\/\/[^\s)>"']+/);
  if (url) patch.ctaUrl = url[0].replace(/[.,;]$/, "");

  const money = "[$€£]\\s?\\d+(?:[.,]\\d{2})?";
  const monthly = text.match(new RegExp(`(${money})\\s*(?:\\/|per |a )\\s?mo(?:nth)?`, "i"));
  const total = text.match(new RegExp(`(${money})\\s*(?:in total|total)`, "i"));
  if (monthly) deal.priceMonthly = monthly[1].replace(/\s/g, "");
  if (total) deal.priceTotal = total[1].replace(/\s/g, "");
  const percent = text.match(/\b(\d{1,2})\s?%/);
  if (percent) deal.percent = `${percent[1]}%`;
  const plan = text.match(/\b(\d+-(?:year|month)\s+[A-Z][A-Za-z]+\s+plan)\b/);
  if (plan) deal.planName = plan[1];
  const block = text.match(/content block\s*[:=]?\s*([A-Za-z0-9_-]{4,})/i);
  if (block) deal.contentBlockName = block[1];
  const coupon = text.match(/\b(?:coupon|code)\s*[:=]\s*([A-Z0-9]{4,})\b/);
  if (coupon) deal.couponCode = coupon[1];
  if (Object.keys(deal).length) patch.deal = deal;

  const days = text.match(/\b(\d+)[- ]days?\b/i);
  if (days?.[1] === "5") patch.offerDuration = choice("five_days");
  if (days?.[1] === "3") patch.offerDuration = choice("three_days");

  const channels = CHANNEL_WORDS.filter(([, word]) => word.test(text)).map(([c]) => c);
  if (channels.length) patch.channels = SPEC_CHANNELS.filter((c) => channels.includes(c));

  if (/\bnordpass\b/i.test(text)) patch.sender = choice("nordpass");
  else if (/\bnordvpn\b/i.test(text)) patch.sender = choice("nordvpn");
  if (/\btransactional\b/i.test(text)) patch.messageType = "transactional";
  else if (/\bmarketing\b/i.test(text)) patch.messageType = "marketing";

  return patch;
}

/* --------------------------------------------------------------------- apply */

const FIELD_LABELS: Record<string, string> = {
  jiraKey: "Jira ticket",
  campaignName: "Campaign name",
  promotedAction: "Promoted action",
  mainTg: "Main TG",
  mainTopic: "Main topic",
  ctaUrl: "CTA URL",
  emailTemplate: "Email template",
  otherElements: "Other elements",
  disclaimer: "Disclaimer",
  messageType: "Message type",
  sender: "Sender",
  offerDuration: "Offer duration",
  contentBlock: "Content blocks",
  channels: "Channels",
  "deal.contentBlockName": "Deal content block",
  "deal.planName": "Plan name",
  "deal.priceMonthly": "Monthly price",
  "deal.priceTotal": "Total price",
  "deal.dpText": "DP text",
  "deal.percent": "Percent",
  "deal.couponCode": "Coupon code",
  "deal.liquidPriceMonthly": "Monthly price variable",
  "deal.liquidPriceTotal": "Total price variable",
  "deal.liquidLink": "CTA link variable",
};

/** The form after a fill, and the names of the fields it changed. */
export function applyFill(details: CampaignDetails, patch: FillPatch): { details: CampaignDetails; filled: string[] } {
  const { deal, ...top } = patch;
  const next: CampaignDetails = { ...details, ...top, deal: { ...details.deal, ...deal } };
  const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const filled = [
    ...(Object.keys(top) as Array<keyof typeof top>).filter((k) => changed(details[k], next[k])).map((k) => FIELD_LABELS[k] ?? k),
    ...(Object.keys(deal ?? {}) as Array<keyof Deal>).filter((k) => changed(details.deal[k], next.deal[k])).map((k) => FIELD_LABELS[`deal.${k}`] ?? k),
  ];
  return { details: next, filled };
}
