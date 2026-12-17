import { z } from "zod";
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import { addSend, patchAxisValue, togglePreset } from "@/lib/brief-builder";
import { LANDING_PAGE_KEY } from "@/lib/brief-keys";
import { choiceText } from "./labels";
import { OFFER_DAYS, dealOf, emailLayoutOf, emailTemplateOf, hasDp, hasNoPricing, sendsFor } from "./rules";
import { templateKeyOf } from "@/lib/email-layout";
import { BLOCK_KINDS, type BlockKind } from "@/lib/schemas/blocks";
import { builtChannelsOf, type CampaignSpec } from "./schema";
import { emailIsTextOnly } from "./visuals";
import { specLinksOf } from "./links";


const DISCLAIMER_LIBRARY_IDS: Partial<Record<CampaignSpec["details"]["disclaimer"]["choice"], string>> = {};

function contextLines(spec: CampaignSpec): string[] {
  const d = spec.details;
  const lines: Array<[string, string]> = [
    ["Marketing email without pricing", hasNoPricing(spec) ? d.marketingType.other : ""],
    ["Other elements to mention", d.otherElements],
    ["Badge", choiceText(d.emailTemplate.badge)],
    ["Image location in template", d.emailTemplate.image === "none" ? "" : d.emailTemplate.imageLocation],
    ["Template, as the requester described it", d.emailTemplate.templateNote],
    ["Other email template, described by the requester (built on plain text, no image)", emailTemplateOf(d)?.other ?? ""],
    ["Disclaimer / note", choiceText(d.disclaimer)],
    ["Email visual description", emailIsTextOnly(spec) ? "" : (spec.visuals.email?.description ?? "")],
  ];
  const plan = sendsFor(spec);
  if (plan.kind === "main_only") lines.push(["Sends", plan.note]);

  return lines
    .filter(([, value]) => value.trim() !== "")
    .map(([label, value]) => `${label}: ${value.trim()}`);
}

export function specToBrief(spec: CampaignSpec): BriefPayload {
  const d = spec.details;
  const days = OFFER_DAYS[d.offerDuration.choice];
  const ctaUrl = z.url().safeParse(d.ctaUrl.trim()).success ? d.ctaUrl.trim() : "";
  const sender = choiceText(d.sender);
  const disclaimerId = DISCLAIMER_LIBRARY_IDS[d.disclaimer.choice];

  const deal = dealOf(spec);
  const extra = [
    { label: "Content block name", value: deal.contentBlockName },
    { label: "Discount percent", value: deal.percent },
    { label: "DP text", value: deal.dpText },
  ].filter((e) => e.value.trim() !== "");

  let brief = briefPayload.parse({
    campaignName: d.campaignName.trim(),
    sender,
    kind: d.messageType || "marketing",
    promotedAction: d.promotedAction,
    mainTg: d.mainTg,
    mainMessage: d.mainTopic,
    templateKey: templateKeyOf(emailLayoutOf(d) ?? { text: "plain", image: "standard" }),
    contextForAi: contextLines(spec).join("\n"),
    facts: {
      productName: deal.planName,
      priceMonthly: deal.priceMonthly,
      priceTotal: deal.priceTotal,
      couponCode: deal.couponCode,
      offerWindowDays: days ? [days] : [],
      urls: [
        ...(ctaUrl ? [{ key: LANDING_PAGE_KEY, url: ctaUrl, label: "CTA" }] : []),
        ...specLinksOf(d.links),
      ],
      disclaimerIds: disclaimerId ? [disclaimerId] : [],
      extra,
    },
  });

  if (hasDp(spec)) {
    brief = togglePreset(brief, "pricing", true);
    const axis = brief.axes[0]!;
    brief = patchAxisValue(brief, axis.key, "dp", {
      instruction: `No price. Use this DP wording: ${d.deal.dpText.trim()}`,
    });
  }

  // A send carries the built channels that are ticked. Without Email there is
  // nothing to derive the others from, so the sends exist and no copy cell does.
  // The spec's channel names are the brief's block kinds, one for one.
  const channels: BlockKind[] = builtChannelsOf(spec).filter((c): c is BlockKind =>
    (BLOCK_KINDS as readonly string[]).includes(c),
  );
  for (const send of sendsFor(spec).sends) brief = addSend(brief, { name: send.name, key: send.key, channels });

  return brief;
}
