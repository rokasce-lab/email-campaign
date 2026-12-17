/**
 * 26Q3 Retention flow / Upgrade period: two angle-sends, priced and DP, plus a
 * content card for the whole period. Template "Standard without image" — the
 * copywriters' feature list is rendered as a sentence, which is what that
 * layout can hold.
 *
 * Reconstructed from docs/source-extracts/brief-examples/. The document's
 * disclaimers ("If you get a new subscription now…", "All-in-one refers to…")
 * are not in the seeded library, so the standard auto-renewal one stands in.
 */
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import {
  addPeriodBlock,
  addSend,
  patchSend,
  setCopyOnVisualNeeded,
  setLandingPage,
  togglePreset,
} from "@/lib/brief-builder";
import type { GoldCell } from "./types";

export const UPGRADE_DISCLAIMER = "disc-auto-renew-v1";
export const UPGRADE_URL =
  "https://my.nordaccount.com/plans/?plans_sorting=reverse{{content_blocks.${highlighted_plan-complete}}}&hide_sidebar=true&force_login=true";

export function upgradeBrief(): BriefPayload {
  let b = briefPayload.parse({
    campaignName: "26Q3 Retention flow / Upgrade period",
    promotedAction: "Upgrade to a higher-tier plan (Complete)",
    mainTg:
      "Users in retention flow: long-term WEB users without auto-payments enabled (mostly Basic, Standard or Plus)",
    valueForTg: "Every feature added over the past year, in one plan",
    mainMessage:
      "Please prepare 2 emails for the Upgrade period (+ DP versions) and adapt the in-app communication accordingly. Content for both verticals will be the same. Email 1 — Trust & continuous improvement angle. Email 2 — \"More than a VPN\" product value angle. Upgrade to a 2-year NordVPN Complete plan, now available for $4.09/month ($98.16 in total). We don't mention the discount; communicate urgency in other words (limited-time deal).",
    templateKey: "standard-no-image",
    facts: {
      priceMonthly: "$4.09/month",
      priceTotal: "$98.16",
      extra: [{ label: "Plan term", value: "2-year" }],
      disclaimerIds: [UPGRADE_DISCLAIMER],
    },
  });
  b = setLandingPage(b, UPGRADE_URL);
  b = togglePreset(b, "pricing", true);
  b = addSend(b, {
    key: "up1",
    name: "Trust & continuous improvement angle",
    channels: ["email", "push", "modal", "slide_up"],
  });
  b = addSend(b, {
    key: "up2",
    name: "More than a VPN product value angle",
    channels: ["email", "push", "modal", "slide_up"],
  });
  for (const key of ["up1", "up2"]) {
    b = patchSend(b, key, { templateKey: "standard-no-image" });
    b = setCopyOnVisualNeeded(b, key, false);
  }
  b = addPeriodBlock(b);
  b = patchSend(b, "for_the_whole_period", {
    blocks: b.touchpoints
      .find((t) => t.key === "for_the_whole_period")!
      .blocks.map((bl) => ({ ...bl, label: "CONTENT CARD for the whole period" })),
  });
  return briefPayload.parse(b);
}

const OFFER = "It's now available for a special price: $4.09/month ($98.16 in total).";
const main = (touchpointKey: string, e: GoldCell["email"], notifications: GoldCell["notifications"]): GoldCell => ({
  touchpointKey,
  axisValues: [{ axisId: "pricing", valueId: "main" }],
  email: e,
  notifications,
});

export const upgradeCells: GoldCell[] = [
  main(
    "up1",
    {
      subjectOptions: ["We've added so many new features last year"],
      preheader: "Upgrade your plan to get them all.",
      header: "NordVPN just keeps getting better",
      body: {
        opening: "Your NordVPN subscription is expiring soon, so now's the best time to renew it.",
        paragraphs: [
          "We prioritize continuous development to deliver a cutting-edge digital security app — and to make upgrading worth it.",
          "Over the past year, we've added a lot to NordVPN: a next-gen antivirus, call and message protection, transaction monitoring in the US, and tens of new VPN server locations. Get all of these features — upgrade your expiring subscription to a 2-year NordVPN Complete plan.",
        ],
        bullets: [],
        offerLine: OFFER,
        closing: "The deal expires soon, so act fast!",
      },
      ctaLabel: "Get the deal",
      urlRef: "url_primary",
      disclaimerId: UPGRADE_DISCLAIMER,
      copyOnVisual: "",
    },
    {
      modalBody:
        "Your NordVPN subscription is expiring soon, so now's the best time to renew it. Over the past year, we've added a next-gen antivirus, call and message protection, transaction monitoring in the US and tens of new VPN server locations. Get all of these features right away by upgrading to a 2-year NordVPN Complete plan. It's a limited-time deal, so act fast!",
      slideUpBody:
        "Upgrade your expiring subscription to get access to the newest features. Get a 2-year NordVPN Complete plan, now available for a special price: $4.09/month ($98.16 in total).",
    },
  ),
  main(
    "up2",
    {
      subjectOptions: ["NordVPN: More than a VPN"],
      preheader: "Upgrade to get a built-in next-gen antivirus.",
      header: "The best VPN service just got better",
      body: {
        opening:
          "NordVPN is now an all-in-one digital security app — with a built-in next-gen antivirus, Dark Web Monitor Pro™, call and message protection, and everything else you already rely on.",
        paragraphs: ["Get it all — upgrade your expiring subscription to a 2-year NordVPN Complete plan."],
        bullets: [],
        offerLine: OFFER,
        closing: "The deal expires soon, so act fast!",
      },
      ctaLabel: "Get the deal",
      urlRef: "url_primary",
      disclaimerId: UPGRADE_DISCLAIMER,
      copyOnVisual: "",
    },
    {
      modalBody:
        "NordVPN now comes with a built-in next-gen antivirus, Dark Web Monitor Pro™, call and message protection, and everything else you already rely on. Get it all — upgrade your expiring subscription to a 2-year NordVPN Complete plan. The deal expires soon, so act fast!",
      slideUpBody:
        "Upgrade your expiring subscription — get NordVPN's Complete plan at a special price: $4.09/month ($98.16 in total).",
    },
  ),
  {
    touchpointKey: "for_the_whole_period",
    axisValues: [{ axisId: "pricing", valueId: "main" }],
    email: null,
    notifications: {
      contentCardTitle: "A lot has changed in a year. Upgrade to get it all.",
      contentCardBody:
        "The best VPN service just got better. Over the last year, NordVPN has added a next-gen antivirus, call and message protection, transaction monitoring in the US and tens of new VPN server locations. Get it all — upgrade your expiring subscription to a 2-year NordVPN Complete plan. It's now available for a special price: $4.09/month ($98.16 in total).",
      modalCtaLabel: "Get the deal",
    },
  },
];
