/**
 * HeyPolo x-sell: two angles A/B tested, each sent as Main + Reminder 1 +
 * Reminder 2, with one body per angle and escalating subjects and headers. The
 * long-form campaign — bold-lead bullets, a coupon line, a partner disclaimer.
 *
 * Reconstructed from docs/source-extracts/copywriter-result-heypolo.txt and
 * the brief-examples pair. One deviation: the document's copy on the B visual,
 * "Peace of mind for the whole family", is seven words against the six-word
 * brand rule the guardrails enforce, so the example carries "Peace of mind for
 * every family" — a gold example must clear the rules it teaches.
 */
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import {
  addSend,
  patchAxisValue,
  patchSend,
  setCopyOnVisualNeeded,
  setLandingPage,
  togglePreset,
} from "@/lib/brief-builder";
import type { GoldCell } from "./types";

export const HEYPOLO_DISCLAIMER = "disc-3p-tool-first-year-v4";

export function heypoloBrief(): BriefPayload {
  let b = briefPayload.parse({
    campaignName: "HeyPolo x-sell campaign",
    promotedAction: "Get a HeyPolo subscription",
    mainTg: "±1-2M NordVPN users",
    valueForTg: "Family safety without surveillance, from a company you already trust",
    mainMessage:
      "A/B test two angles: A — Anti-Surveillance / Privacy-First; B — Peace of Mind / Frictionless Safety. Main email plus two reminders per angle. HeyPolo repositioned from location sharing to a family safety app; over 85% of groups are families.",
    // The sent email has the hero and a bullet list.
    templateKey: "bullets+standard",
    facts: {
      productName: "HeyPolo",
      priceMonthly: "$0.99/month",
      priceTotal: "$11.88",
      couponCode: "NORDVIP",
      offerWindowDays: [5, 3, 1],
      vatNote: "VAT may apply",
      extra: [{ label: "Sister company", value: "Surfshark" }],
      disclaimerIds: [HEYPOLO_DISCLAIMER],
    },
    contextForAi:
      "You protect your data online with NordVPN. What about your family's location? HeyPolo is the family safety app your teenager will actually agree to. Family safety, not surveillance.",
  });
  b = setLandingPage(b, "https://heypolo.com/campaigns/privacy");
  b = togglePreset(b, "angles", true);
  b = patchAxisValue(b, "angle", "a", {
    instruction: "Anti-Surveillance / Privacy-First angle.",
    mainTopic: "Anti-Surveillance / Privacy-First Angle",
    otherElements:
      "You protect your data online with NordVPN. What about your family's location? Family safety, not surveillance. Keep your family safe without tracking their every move.",
    copyOnVisual: "The smarter family safety app",
  });
  b = patchAxisValue(b, "angle", "b", {
    instruction: "Peace of Mind / Frictionless Safety angle.",
    mainTopic: "Peace of Mind / Frictionless Safety Angle",
    otherElements:
      "How many times a day do you text 'Did you get there?' or 'Let me know when you're home'? HeyPolo replaces the constant nagging with quiet, automatic arrival alerts. You get peace of mind, they get their independence.",
    copyOnVisual: "Peace of mind for every family",
  });
  b = togglePreset(b, "sequence", true);
  b = addSend(b, { key: "t1", name: "Email", channels: ["email", "modal"] });
  b = patchSend(b, "t1", { templateKey: "bullets+standard" });
  b = setCopyOnVisualNeeded(b, "t1", true);
  return briefPayload.parse(b);
}

const OFFER =
  "Use the code NORDVIP at checkout and get HeyPolo for just $0.99/month ($11.88 in total, VAT may apply). The offer is valid for 5/3/1 days/day.";

const bodyA = {
  opening:
    "You already use NordVPN to keep your digital life private — but you should consider your family's physical safety as well.",
  paragraphs: [
    "Most location-sharing apps feel like surveillance — but not HeyPolo. It's a family safety app built on the same “privacy-first” principle our other products share.",
    "Why families actually stick with HeyPolo:",
  ],
  bullets: [
    { lead: "More than location sharing.", text: "Emergency SOS, arrival notifications, speed monitoring, and low battery alerts." },
    { lead: "Full control.", text: "Share what you want, when you want — on your terms." },
    { lead: "Privacy-first, no ads.", text: "Your private data is never sold to third parties." },
  ],
  offerLine: OFFER,
  closing:
    "No constant tracking. No creepy monitoring. Just the right information at the right time, so everyone feels safe and respected. HeyPolo is a family safety app created by our sister company Surfshark.",
};

const bodyB = {
  opening: "“Did you get there ok?” “Text me when you're home.” “Where are you right now?”",
  paragraphs: [
    "HeyPolo replaces the constant check-ins with automatic arrival alerts. Your family member gets there — you get notified. Zero nagging required.",
    "Why families love HeyPolo:",
  ],
  bullets: [
    { lead: "Automatic alerts.", text: "Know when loved ones arrive or leave selected locations." },
    { lead: "Less worry.", text: "Always know your family's safe with general or exact location sharing." },
    { lead: "Emergency SOS.", text: "Send out an SOS with your exact location to your family with one tap." },
    { lead: "For the whole family.", text: "Enjoy peace of mind while the kids keep their freedom." },
  ],
  offerLine: OFFER,
  closing: "HeyPolo is a family safety app created by our sister company Surfshark.",
};

const email = (
  subject: string,
  preheader: string,
  header: string,
  body: typeof bodyA,
  copyOnVisual: string,
) => ({
  subjectOptions: [subject],
  preheader,
  header,
  body,
  ctaLabel: "Try HeyPolo",
  urlRef: "url_primary",
  disclaimerId: HEYPOLO_DISCLAIMER,
  copyOnVisual,
});

const cell = (
  angle: "a" | "b",
  sequence: "main" | "reminder_1" | "reminder_2",
  e: ReturnType<typeof email>,
  notifications: GoldCell["notifications"] = {},
): GoldCell => ({
  touchpointKey: "t1",
  axisValues: [
    { axisId: "angle", valueId: angle },
    { axisId: "sequence", valueId: sequence },
  ],
  email: e,
  notifications,
});

const MODAL_A =
  "Most location-sharing apps feel like surveillance — but not HeyPolo, a privacy-first family safety app: share as much or as little as you want, when you want — you get full control. Use location sharing, emergency SOS, arrival notifications, speed monitoring, and low battery alerts. Keep your data private — it's never collected or sold to third parties. HeyPolo is a family safety app created by our sister company Surfshark.";
const MODAL_B =
  "The HeyPolo app replaces the constant “Did you get there ok?” check-ins with automatic arrival alerts — zero nagging required. Get automatic alerts when people arrive or leave selected locations. Always know your family's safe with general or exact location sharing. Enjoy peace of mind while the kids keep their freedom. HeyPolo is a family safety app created by our sister company Surfshark.";

export const heypoloCells: GoldCell[] = [
  cell("a", "main",
    email("Family safety with more transparency", "The safety app your teenager will actually agree to.", "Privacy-focused family safety app: $0.99/month", bodyA, "The smarter family safety app"),
    { modalBody: MODAL_A }),
  cell("a", "reminder_1",
    email("$0.99/month for private location sharing", "The safety app your teenager will actually agree to.", "3 days left! Privacy-focused family safety app: $0.99/month", bodyA, "The smarter family safety app"),
    { modalBody: MODAL_A, modalTitle: "3 days left: $0.99/month for peace of mind" }),
  cell("a", "reminder_2",
    email("Last chance: $0.99/month for private location sharing", "The safety app your teenager will actually agree to.", "Last call! Privacy-focused family safety app: $0.99/month", bodyA, "The smarter family safety app"),
    { modalBody: MODAL_A, modalTitle: "Last chance: $0.99/month for peace of mind" }),
  cell("b", "main",
    email("Replace the constant check-ins with automatic alerts", "Know your family's safe without asking.", "What if you never had to text “Are you home yet?”", bodyB, "Peace of mind for every family"),
    { modalBody: MODAL_B }),
  cell("b", "reminder_1",
    email("3 days left: $0.99/month for peace of mind", "Know your family's safe without asking.", "Have your kids check-in automatically: $0.99/month", bodyB, "Peace of mind for every family"),
    { modalBody: MODAL_B, modalTitle: "3 days left: $0.99/month for peace of mind" }),
  cell("b", "reminder_2",
    email("Last chance: $0.99/month for peace of mind", "Know your family's safe without asking.", "Last call! Have your kids check-in automatically: $0.99/month", bodyB, "Peace of mind for every family"),
    { modalBody: MODAL_B, modalTitle: "Last chance: $0.99/month for peace of mind" }),
];
