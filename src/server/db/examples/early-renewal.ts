/**
 * 26Q3 August Early Renewal, built through the brief builder — the hardest
 * shape the model holds, expressed the way the form now expresses it: two
 * preset cards (Verticals A/B, Price shown / DP), four sends with a timing
 * each, the landing page, the plan term. Four touchpoints × vertical × pricing
 * = 34 items, 16 of them emails.
 *
 * `earlyRenewalCells` is the finished document, in wire form — what the
 * copywriters returned, cell by cell, with three transcription errors in the
 * source corrected ("$$4.77"; send 3's vertical B quoting A's price; send 3's
 * push title labelled "A: … A: …"). The DP bodies are not in the document and
 * are not invented here.
 *
 * Reconstructed from docs/source-extracts/brief-examples/. Shared by the
 * seeds and the tests so the two cannot drift.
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
import type { BlockKind } from "@/lib/schemas/blocks";
import type { GoldCell } from "./types";

export const EARLY_RENEWAL_DISCLAIMER = "disc-auto-renew-v1";

export function earlyRenewalBrief(): BriefPayload {
  let b = briefPayload.parse({
    campaignName: "26Q3 August Early Renewal Retention flow",
    promotedAction: "Your subscription ends in X days - renew early.",
    mainTg:
      "Users in retention flow: long-term WEB users without auto-payments enabled",
    valueForTg: "Renew early and keep protection at a loyalty price",
    mainMessage:
      "Please prepare 4 emails (8 variations) for the Early renewal period for both verticals. Vertical A -> 20% off, subtler messaging. Vertical B -> 22% off, loyalty pays off. We don't mention the discounts.",
    templateKey: "standard-no-image",
    facts: {
      extra: [
        { label: "Plan term", value: "2-year" },
        { label: "Discount window", value: "5 days" },
      ],
      disclaimerIds: [EARLY_RENEWAL_DISCLAIMER],
    },
  });
  b = setLandingPage(b, "https://my.nordaccount.com/plans/");

  b = togglePreset(b, "verticals", true);
  b = patchAxisValue(b, "vertical", "a", {
    instruction: "Same 20% off as Upgrade - keep it subtle.",
    facts: { priceMonthly: "$4.89/month", priceTotal: "$117.36" },
  });
  b = patchAxisValue(b, "vertical", "b", {
    instruction: "22% off, the highest discount - loyalty pays off.",
    facts: { priceMonthly: "$4.77/month", priceTotal: "$114.48" },
  });
  b = togglePreset(b, "pricing", true);

  const sends: Array<[string, number, string, BlockKind[]]> = [
    ["er1", 1, "24/43 days before expiration", ["email", "push", "modal", "content_card"]],
    ["er2", 2, "19/38 days before expiration", ["email", "push", "slide_up"]],
    ["er3", 3, "14/33 days before expiration", ["email", "push", "modal"]],
    ["er4", 4, "10/28 days before expiration", ["email", "push", "slide_up"]],
  ];
  for (const [key, n, timing, channels] of sends) {
    b = addSend(b, { key, name: `Early renewal #${n}`, timing, channels });
    b = patchSend(b, key, { templateKey: "standard-no-image" });
    // "Copy on visual if needed | -": these emails carry no visual.
    b = setCopyOnVisualNeeded(b, key, false);
  }
  return briefPayload.parse(b);
}

const OFFER_A = "Get a 2-year plan at a special price — starting at $4.89/month ($117.36 in total)!";
const OFFER_B = "Get a 2-year plan at a special price — starting at $4.77/month ($114.48 in total)!";

const email = (
  subject: string,
  preheader: string,
  header: string,
  opening: string,
  offerLine: string,
) => ({
  subjectOptions: [subject],
  preheader,
  header,
  body: { opening, paragraphs: [], bullets: [], offerLine, closing: "" },
  ctaLabel: "Get the deal",
  urlRef: "url_primary",
  disclaimerId: EARLY_RENEWAL_DISCLAIMER,
  copyOnVisual: "",
});

const cell = (
  touchpointKey: string,
  vertical: "a" | "b",
  e: ReturnType<typeof email>,
  notifications: Record<string, string>,
): GoldCell => ({
  touchpointKey,
  axisValues: [
    { axisId: "vertical", valueId: vertical },
    { axisId: "pricing", valueId: "main" },
  ],
  email: e,
  notifications,
});

/** The finished document, cell by cell. Only the priced ("Main") bodies exist in it. */
export const earlyRenewalCells: GoldCell[] = [
  // ------------------------------------------------ #1 · 24/43 days before
  cell(
    "er1",
    "a",
    email(
      "Renew early and save — limited-time deal",
      "Your loyalty deserves a reward. Renew early at a special price.",
      "Renew early and save",
      "Your subscription ends in 24 days — renew it early to lock in a special limited-time deal.",
      OFFER_A,
    ),
    {
      modalTitle: "A limited-time deal for early renewals",
      modalBody:
        "Your subscription ends in 24 days — renew it early to lock in a special limited-time deal.",
    },
  ),
  cell(
    "er1",
    "b",
    email(
      "Loyalty pays off — renew early and save big",
      "Your exclusive discount is here.",
      "Renew early to enjoy the biggest savings",
      "Your subscription ends in 43 days — renew early and enjoy an exclusive discount, available for a limited time only.",
      OFFER_B,
    ),
    {
      pushTitle: "Loyalty pays off",
      pushBody: "Your exclusive discount is here — renew early and save big!",
      modalBody:
        "Your subscription ends in 43 days — renew early and enjoy an exclusive discount, available for a limited time only.",
    },
  ),
  // ------------------------------------------------ #2 · 19/38 days before
  cell(
    "er2",
    "a",
    email(
      "Your limited deal is still on — renew and save",
      "Renew early at a special price.",
      "Your limited-time deal won't last forever",
      "Your subscription ends in 19 days — renew early and get a limited-time deal before it's gone.",
      OFFER_A,
    ),
    {
      pushTitle: "Renew early at a special price",
      pushBody: "Your limited deal is still on — renew and save.",
      slideUpBody: "Your limited-time deal won't last forever. Renew now!",
    },
  ),
  cell(
    "er2",
    "b",
    email(
      "Your exclusive discount is still on",
      "Loyalty pays off — but this deal won't last.",
      "Your exclusive discount won't last forever",
      "Your subscription ends in 38 days — renew early and claim your exclusive discount before it's gone.",
      OFFER_B,
    ),
    { slideUpBody: "Your exclusive discount won't last forever. Renew now!" },
  ),
  // ------------------------------------------------ #3 · 14/33 days before
  cell(
    "er3",
    "a",
    email(
      "Your discount expires in 5 days — renew now",
      "Lock in your savings before the offer runs out.",
      "Only 5 days left to renew at a special price",
      "Your subscription ends in 14 days, but your special discount will expire much sooner — renew now to lock in your savings.",
      OFFER_A,
    ),
    {
      pushTitle: "The offer will run out soon",
      pushBody: "Only 5 days left to renew at a special price.",
      modalTitle: "Your discount expires in 5 days — renew now",
      modalBody:
        "Your subscription ends in 14 days, but your special discount will expire much sooner — renew now to lock in your savings.",
    },
  ),
  cell(
    "er3",
    "b",
    email(
      "Your limited-time discount expires in 5 days",
      "Lock in your savings before the offer runs out.",
      "Only 5 days left to save big on a 2-year plan",
      "Your subscription ends in 33 days, but your exclusive discount will expire much sooner — renew early to lock in the biggest savings.",
      OFFER_B,
    ),
    {
      pushTitle: "The offer will run out soon",
      pushBody: "Only 5 days left to save big on a 2-year plan.",
      modalTitle: "Your limited-time discount expires in 5 days",
      modalBody:
        "Your subscription ends in 33 days, but your exclusive discount will expire much sooner — renew early to lock in the biggest savings.",
    },
  ),
  // ------------------------------------------------ #4 · 10/28 days before
  cell(
    "er4",
    "a",
    email(
      "Last chance — your deal ends tomorrow",
      "This is your last chance to renew early and save.",
      "Your special deal ends tomorrow",
      "Renew now or lose the deal — your special discount ends tomorrow and your subscription expires in 10 days.",
      OFFER_A,
    ),
    {
      pushTitle: "Your special deal ends tomorrow",
      pushBody: "Last chance to save big on the 2-year plan.",
      slideUpBody: `Renew now or lose the deal: ${OFFER_A}`,
    },
  ),
  cell(
    "er4",
    "b",
    email(
      "Last chance — your discount expires tomorrow",
      "Once it's gone, it's gone for good.",
      "Your exclusive discount ends tomorrow",
      "Renew now or lose the deal — your exclusive discount ends tomorrow. Your subscription expires in 28 days.",
      OFFER_B,
    ),
    {
      pushTitle: "Your exclusive discount ends tomorrow",
      pushBody: "Last chance to save big on the 2-year plan.",
      slideUpBody: `Your exclusive discount ends tomorrow: ${OFFER_B}`,
    },
  ),
];
