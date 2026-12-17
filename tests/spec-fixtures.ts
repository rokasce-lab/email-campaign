import { campaignSpec, type CampaignSpec } from "@/lib/spec/schema";

export const fullSpec = (over: Partial<CampaignSpec["details"]> = {}): CampaignSpec =>
  campaignSpec.parse({
    details: {
      jiraKey: "RT-12345",
      campaignName: "Renewal_EarlyRenewal_LT",
      promotedAction: "Renew the plan",
      mainTg: "Expiring users",
      mainTopic: "Early renewal discount",
      deal: {
        contentBlockName: "ER block",
        planName: "2-year plan",
        priceMonthly: "$3.09",
        priceTotal: "$74.16",
        couponCode: "NORDVIP",
        percent: "70%",
        liquidPriceMonthly: "price_1m-2y_standard",
        liquidPriceTotal: "price_2y_standard",
        liquidLink: "link_currency",
      },
      ctaUrl: "https://my.nordaccount.com/plans/?force_login=true",
      emailTemplate: { text: "plain", image: "standard" },
      otherElements: "A/B test on subject",
      messageType: "marketing",
      sender: { choice: "nordvpn" },
      offerDuration: { choice: "five_days" },
      contentBlock: { offerDuration: "Offer_ends_in_5_days", footer: "Footer_retention_LT" },
      channels: ["email"],
      ...over,
    },
    visuals: { email: { requirement: { choice: "standard_size" } } },
  });
