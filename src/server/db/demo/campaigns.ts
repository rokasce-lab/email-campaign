/**
 * The demo campaigns, as the retention team fills in their mind map: step 1
 * (Campaign details), step 2 (Visuals) and the copy the copywriter writes for
 * each send. The copy follows the 26Q3 Early Renewal and Upgrade period
 * documents in docs/source-extracts/brief-examples/, with the prices taken from
 * each campaign's Deal so the guardrails pass it.
 */
import type { z } from "zod";
import { LANDING_PAGE_KEY } from "@/lib/brief-keys";
import type { campaignDetails, channelVisuals } from "@/lib/spec/schema";
import type { EmailIconId } from "@/lib/email-icons";

type EmailText = {
  subjects: string[];
  preheader: string;
  header: string;
  opening: string;
  paragraphs: string[];
  bullets?: Array<[lead: string, text: string]>;
  offerLine: string;
  closing: string;
  cta: string;
  copyOnVisual?: string;
};

/** One send's copy: the priced email, and the DP version when the Deal has DP text. */
export type SendCopy = { main: EmailText; dp?: EmailText };

export type DemoCampaign = {
  details: z.input<typeof campaignDetails> & { campaignName: string };
  quarterTag: string;
  emailVisual: Omit<z.input<(typeof channelVisuals)["email"]>, "references">;
  /** Placeholder reference images, uploaded the way the Visuals form uploads them. */
  references: Array<{ note: string; colors: [string, string] }>;
  translationWrapper: boolean;
  /** Keyed by the send's key in the brief: main, reminder_1, reminder. */
  copy: Record<string, SendCopy>;
  /** Step 2 for the channels beside Email that have visuals to describe. */
  otherVisuals?: Pick<{ [K in keyof typeof channelVisuals]?: z.input<(typeof channelVisuals)[K]> }, "modal" | "content_card" | "slide_up">;
  /**
   * The one line per send the email cannot supply: the body of the modal,
   * the content card and the slide-up. Everything else in those messages
   * starts from the email.
   */
  appBodies?: Record<string, string>;
  /** Where the demo leaves the campaign, and what it does there. */
  finish:
    | {
        at: "OUTPUT";
        copySignOff: string;
        /** The hero the designer uploads, for a template with an image. */
        hero?: { alt: string };
        /** One icon from the team's set per bullet, in bullet order, for an Icons template. */
        icons?: EmailIconId[];
      }
    | { at: "COPY_REVIEW"; comment: { send: string; fieldPath: string; body: string } };
};

const DISCLAIMER = "disc-auto-renew-v1";
const SIGNATURE = "Stay safe!\nThe NordVPN team";

const t = (text: string) => ({ text });

/** The copy payload the copy workspace saves, built from plain text. */
export const emailPayload = (e: EmailText) => ({
  channel: "email" as const,
  subjectOptions: e.subjects.map(t),
  subjectChosen: 0,
  preheader: t(e.preheader),
  header: t(e.header),
  body: {
    opening: t(e.opening),
    paragraphs: e.paragraphs.map(t),
    bullets: (e.bullets ?? []).map(([lead, text]) => ({ lead: t(lead), text: t(text) })),
    offerLine: t(e.offerLine),
    closing: t(e.closing),
    signature: t(SIGNATURE),
  },
  cta: { label: t(e.cta), urlRef: LANDING_PAGE_KEY },
  disclaimerId: DISCLAIMER,
  copyOnVisual: t(e.copyOnVisual ?? ""),
});

/** The DP version keeps the email and swaps the price for the Deal's DP wording. */
const withDp = (main: EmailText, dpLine: string): SendCopy => ({
  main,
  dp: { ...main, paragraphs: [...main.paragraphs, dpLine], offerLine: "" },
});

const ER_OFFER = "Get the 2-year Basic plan at a special price — starting at $3.39/month ($81.36 in total)!";

export const EARLY_RENEWAL: DemoCampaign = {
  quarterTag: "26Q4",
  details: {
    jiraKey: "RT-14218",
    campaignName: "Renewal_EarlyRenewal-26Q4_LT",
    promotedAction: "Renew early: get a 2-year plan at a special price",
    mainTg: "Users in retention flow: long-term WEB users without auto-payments enabled",
    mainTopic:
      "Your subscription ends soon. We appreciate your loyalty, so renew early and get a 2-year plan at a special price. Three emails over the 5-day deal, each more urgent than the last.",
    deal: {
      contentBlockName: "Catalog_retention_p23",
      planName: "2-year Basic plan",
      priceMonthly: "$3.39",
      priceTotal: "$81.36",
      dpText: "a 2-year plan at a special price",
      percent: "20%",
      couponCode: "",
      liquidPriceMonthly: "price_1m-2y_basic",
      liquidPriceTotal: "price_2y_basic",
      liquidLink: "link_currency",
    },
    ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
    emailTemplate: {
      text: "plain",
      image: "standard",
      imageLocation: "Hero right under the header, full width",
      badge: { choice: "personal_offer", other: "" },
    },
    otherElements:
      "A/B test on the subject line: two options per send. Don't mention the discount percentage. DP users get the special-price wording instead of prices.",
    disclaimer: { choice: "subscription_time", other: "" },
    messageType: "marketing",
    sender: { choice: "nordvpn", other: "" },
    offerDuration: { choice: "five_days", other: "" },
    contentBlock: { offerDuration: "", footer: "V-footer-general-without-socials_LOC" },
    channels: ["email"],
  },
  emailVisual: {
    requirement: { choice: "standard_illustration", other: "" },
    description:
      "Someone relaxing on a sofa with a laptop and a phone, calm evening light, the NordVPN shield on the laptop screen. Keep the top third clear for the copy on visual and put the Personal offer badge top right.",
  },
  references: [{ note: "Mood: calm evening at home, brand blues", colors: ["#0e1b4d", "#4687ff"] }],
  translationWrapper: true,
  copy: {
    main: withDp(
      {
        subjects: ["Renew early and save — limited-time deal", "Your loyalty unlocked a better price"],
        preheader: "Your loyalty deserves a reward. Renew early at a special price.",
        header: "Your loyalty unlocked a special price",
        opening: "Your NordVPN subscription ends soon — renew it early to lock in a special limited-time deal.",
        paragraphs: [
          "We appreciate your loyalty, so we're offering you something better than a regular renewal. Keep every device protected with no gap in your coverage.",
        ],
        offerLine: ER_OFFER,
        closing: "The deal is valid for 5 days only, so don't wait too long.",
        cta: "Get the deal",
        copyOnVisual: "Your loyalty deserves a bigger deal",
      },
      "We're offering you a 2-year plan at a special price, reserved for loyal users like you.",
    ),
    reminder_1: withDp(
      {
        subjects: ["Your limited deal is still on — renew and save", "Your special price is still waiting"],
        preheader: "Renew early at a special price before the deal is gone.",
        header: "Your limited-time deal won't last forever",
        opening: "Your subscription ends soon — renew early and get a limited-time deal before it's gone.",
        paragraphs: ["One renewal now covers the next two years, so you can stop thinking about expiry dates."],
        offerLine: ER_OFFER,
        closing: "The offer runs out in a few days.",
        cta: "Renew now",
        copyOnVisual: "Your deal is still on",
      },
      "Get a 2-year plan at a special price while the deal lasts.",
    ),
    reminder_2: withDp(
      {
        subjects: ["Last chance — your deal ends tomorrow", "Your special price expires tomorrow"],
        preheader: "This is your last chance to renew early and save.",
        header: "Your special deal ends tomorrow",
        opening: "Renew now or lose the deal — your special price ends tomorrow.",
        paragraphs: ["After tomorrow, the plan goes back to its regular price."],
        offerLine: ER_OFFER,
        closing: "",
        cta: "Get the deal",
        copyOnVisual: "Last chance to save",
      },
      "This is your last chance to get a 2-year plan at a special price.",
    ),
  },
  finish: {
    at: "OUTPUT",
    copySignOff: "Voice checked; prices match the Deal.",
    hero: { alt: "A phone blocking a call from an unknown number" },
  },
};

const UP_OFFER = "Upgrade to a 2-year NordVPN Complete plan, now available for $4.09/month ($98.16 in total).";
const UP_FEATURES: Array<[string, string]> = [
  ["Next-gen antivirus.", "Blocks malware before it reaches your device."],
  ["Call and message protection.", "Warns you about scam calls and texts."],
  ["Dark Web Monitor Pro™.", "Alerts you if your details leak online."],
];

export const UPGRADE: DemoCampaign = {
  quarterTag: "26Q4",
  details: {
    jiraKey: "RT-14307",
    campaignName: "Renewal_Upgrade-Complete_LT",
    promotedAction: "Upgrade to a higher-tier plan (Complete)",
    mainTg:
      "Users in retention flow: long-term WEB users without auto-payments enabled, mostly on Basic, Standard or Plus",
    mainTopic:
      "More than a VPN: NordVPN is now an all-in-one digital security app with a built-in next-gen antivirus. Upgrade to the 2-year Complete plan before the deal ends.",
    deal: {
      contentBlockName: "Catalog_retention_p31",
      planName: "2-year Complete plan",
      priceMonthly: "$4.09",
      priceTotal: "$98.16",
      dpText: "",
      percent: "20%",
      couponCode: "",
      liquidPriceMonthly: "price_1m-2y_complete",
      liquidPriceTotal: "price_2y_complete",
      liquidLink: "link_currency",
    },
    ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
    emailTemplate: {
      text: "bullets",
      image: "none",
      imageLocation: "",
      badge: { choice: "", other: "" },
    },
    otherElements: "Don't mention the discount. List the new features as bullets, one line each.",
    disclaimer: { choice: "", other: "" },
    messageType: "marketing",
    sender: { choice: "nordvpn", other: "" },
    offerDuration: { choice: "three_days", other: "" },
    contentBlock: { offerDuration: "", footer: "V-footer-general-without-socials_LOC" },
    channels: ["email"],
  },
  emailVisual: {
    requirement: { choice: "icons", other: "" },
    description:
      "Three line icons for the bullets, brand blue on white: a shield for the antivirus, a phone with a check mark for call protection, a radar for the Dark Web Monitor.",
  },
  references: [],
  translationWrapper: false,
  copy: {
    main: {
      main: {
        subjects: ["NordVPN: More than a VPN", "The best VPN service just got better"],
        preheader: "Upgrade to get a built-in next-gen antivirus.",
        header: "The best VPN service just got better",
        opening:
          "NordVPN is now an all-in-one digital security app, and your subscription is expiring soon, so now's the best time to upgrade.",
        paragraphs: ["Get everything you already rely on, plus:"],
        bullets: UP_FEATURES,
        offerLine: UP_OFFER,
        closing: "The deal ends in 3 days, so act fast!",
        cta: "Get the deal",
      },
    },
    reminder: {
      main: {
        subjects: ["Your upgrade deal ends today", "Last day to get NordVPN Complete for less"],
        preheader: "Get every new feature in one plan.",
        header: "Your upgrade deal ends soon",
        opening: "This is your last chance to upgrade your expiring subscription at a special price.",
        paragraphs: ["One plan, with every feature we added over the past year:"],
        bullets: UP_FEATURES,
        offerLine: UP_OFFER,
        closing: "Once the deal is gone, it's gone.",
        cta: "Upgrade now",
      },
    },
  },
  finish: {
    at: "COPY_REVIEW",
    comment: {
      send: "reminder",
      fieldPath: "header",
      body: "This one goes out on the last day of the deal. Can the header say it ends today, like the subject does?",
    },
  },
};

/**
 * Early Renewal again, on every channel: each send has its email, a push, a
 * modal, a slide-up, a content card and a UCP banner, so the copy screen, the
 * whole-send preview and the app copy block all have something to show.
 */
export const ALL_CHANNELS: DemoCampaign = {
  ...EARLY_RENEWAL,
  details: {
    ...EARLY_RENEWAL.details,
    jiraKey: "RT-14390",
    campaignName: "V-Renewal-AllChannels-26Q4-December-2y81.36",
    channels: ["email", "push", "modal", "slide_up", "content_card", "ucp_banner"],
  },
  otherVisuals: {
    modal: { requirement: { choice: "standard", other: "" }, description: "The same scene as the email hero, cropped square.", references: [] },
    content_card: { requirement: { choice: "standard", other: "" }, references: [] },
    slide_up: {},
  },
  appBodies: {
    main: "Renew early and keep your protection for two more years.",
    reminder_1: "Your early renewal deal is still open. Two more years, one special price.",
    reminder_2: "Last day to renew early at a special price.",
  },
  finish: { at: "OUTPUT", copySignOff: "Read every send and channel against the deal.", hero: EARLY_RENEWAL.finish.at === "OUTPUT" ? EARLY_RENEWAL.finish.hero : undefined },
};

/** The upgrade on the Icons template: each feature bullet gets an icon from the team's set. */
export const ICONS_UPGRADE: DemoCampaign = {
  ...UPGRADE,
  details: {
    ...UPGRADE.details,
    jiraKey: "RT-14412",
    campaignName: "V-Upgrade-Complete-26Q4-December-2y98.16",
    emailTemplate: { text: "icons", image: "none", imageLocation: "", badge: { choice: "", other: "" } },
    otherElements: "Don't mention the discount. One icon beside each feature, from the team's icon set.",
  },
  emailVisual: { requirement: { choice: "icons", other: "" }, description: "" },
  finish: {
    at: "OUTPUT",
    copySignOff: "Features, icons and prices checked against the deal.",
    icons: ["email-icon-malware-protection", "icon-scam-checker", "email-icon-dark-web-monitor"],
  },
};

export const DEMO_CAMPAIGNS: DemoCampaign[] = [EARLY_RENEWAL, UPGRADE, ALL_CHANNELS, ICONS_UPGRADE];

/**
 * A campaign to walk through by hand: step 1 filled in and saved, nothing signed
 * off, no visuals and no copy. Prices are the default (USD) branch of the
 * CurrencyConverter-retention_p23 content block.
 */
export const WALKTHROUGH: Pick<DemoCampaign, "details" | "quarterTag" | "translationWrapper"> = {
  quarterTag: "26Q4",
  translationWrapper: false,
  details: {
    jiraKey: "RT-14355",
    campaignName: "V-Cancellation-SaveDeal-December-2y114.96",
    promotedAction: "Stay with NordVPN: switch to a 2-year Complete plan at a special price",
    mainTg: "Long-term users who turned off auto-renewal in the last 14 days",
    mainTopic:
      "You turned off auto-renewal. Before your plan ends, here's a reason to stay: everything you use now plus antivirus, password manager and Dark Web Monitor, on a 2-year Complete plan at a special price.",
    deal: {
      contentBlockName: "CurrencyConverter-retention_p23",
      planName: "2-year Complete plan",
      priceMonthly: "$4.79",
      priceTotal: "$114.96",
      dpText: "the 2-year Complete plan at a special price",
      percent: "",
      couponCode: "",
      liquidPriceMonthly: "price_1m-2y_complete",
      liquidPriceTotal: "price_2y_complete",
      liquidLink: "link_currency",
    },
    ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
    emailTemplate: {
      text: "bullets",
      image: "none",
      imageLocation: "",
      badge: { choice: "", other: "" },
    },
    otherElements:
      "Three bullets, one per Complete feature (antivirus, password manager, Dark Web Monitor). A/B test on the subject line: two options per send. Calm tone: they chose to leave, don't guilt them.",
    disclaimer: { choice: "subscription_time", other: "" },
    messageType: "marketing",
    sender: { choice: "nordvpn", other: "" },
    offerDuration: { choice: "five_days", other: "" },
    contentBlock: { offerDuration: "", footer: "V-footer-general-without-socials_LOC" },
    channels: ["email"],
  },
};
