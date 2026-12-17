/**
 * Tokens that look like coupon codes but are ordinary brand and product words.
 * Read by the grounding guardrail (server) and by the brief's fact extraction
 * (client), so it lives where both can import it.
 */
export const DEFAULT_TOKEN_ALLOWLIST = [
  "NORD",
  "NORDVPN",
  "VPN",
  "HTML",
  "HTTP",
  "HTTPS",
  "SOS",
  "GPS",
  "FAQ",
  "CTA",
  "IOS",
  "IPHONE",
  "ANDROID",
];
