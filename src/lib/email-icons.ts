/**
 * The retention team's bullet icons (docs/Retention email icons), served from
 * public/email-icons/<id>.png. Each is 320×320 and shows at 42px in the email.
 *
 * Left out of the set: the four product logos, which are not bullet icons;
 * dip.png, an older outline style; email-icon-background-monitoring, the same
 * picture as email-icon-dark-web-monitor; and icon-incogni-1, a smaller copy of
 * icon-incogni.
 */
export const EMAIL_ICON_IDS = [
  "cyber-insurance",
  "email-icon-1",
  "email-icon-2",
  "email-icon-3",
  "email-icon-add-credit-card",
  "email-icon-add-email",
  "email-icon-add-id-card",
  "email-icon-coveron",
  "email-icon-dark-web-monitor",
  "email-icon-dedicated-ip",
  "email-icon-dwm",
  "email-icon-malware-protection",
  "email-icon-online-security",
  "icon-ai-voice-detector",
  "icon-authorize-payment",
  "icon-check-information-correct",
  "icon-check",
  "icon-cities",
  "icon-digital-footprint",
  "icon-dwm-phone-number",
  "icon-email-privacy-priority",
  "icon-email-transaction-alerts",
  "icon-funds-sufficent",
  "icon-get-rewards",
  "icon-grant-the-right",
  "icon-hangup",
  "icon-identity-theft-recovery",
  "icon-incogni",
  "icon-invite-a-friend",
  "icon-meshnet-private",
  "icon-meshnet-secure",
  "icon-meshnet",
  "icon-no-limits",
  "icon-nordbot",
  "icon-nordlocker",
  "icon-nordpass",
  "icon-nordprotect",
  "icon-nordvpn",
  "icon-online-shopping-fraud-recovery",
  "icon-price-mice",
  "icon-prompt-guard",
  "icon-real-time-scanning",
  "icon-scam-checker",
  "icon-scan-loss-recovery",
  "icon-shield-alert-click",
  "icon-threat-protection",
  "icon-time",
  "icon-trojans",
  "icon-try-another-payment-method",
  "icon-viruses",
  "icon-wait-for-30-days",
  "icon-watch-incogni-work",
  "icon-x",
  "icon-zoom",
  "icons-ransomware",
] as const;

export type EmailIconId = (typeof EMAIL_ICON_IDS)[number];

/** Where the name alone reads wrong: the numbered steps, a misspelt file, product names. */
const LABEL_OVERRIDES: Partial<Record<EmailIconId, string>> = {
  "email-icon-1": "Step 1",
  "email-icon-2": "Step 2",
  "email-icon-3": "Step 3",
  "email-icon-dwm": "Dark Web Monitor (colour)",
  "email-icon-dark-web-monitor": "Dark Web Monitor",
  "email-icon-coveron": "CoverOn",
  "email-icon-dedicated-ip": "Dedicated IP",
  "icon-ai-voice-detector": "AI voice detector",
  "icon-dwm-phone-number": "Dark Web Monitor, phone number",
  "icon-funds-sufficent": "Funds sufficient",
  "icon-incogni": "Incogni",
  "icon-nordbot": "NordBot",
  "icon-nordlocker": "NordLocker",
  "icon-nordpass": "NordPass",
  "icon-nordprotect": "NordProtect",
  "icon-nordvpn": "NordVPN",
  "icon-x": "Cross",
};

/** "icon-wait-for-30-days" → "Wait for 30 days" */
const labelFromId = (id: string): string => {
  const words = id.replace(/^(email-icon|icons?)-/, "").replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export type EmailIcon = { id: EmailIconId; label: string; src: string };

export const EMAIL_ICONS: EmailIcon[] = EMAIL_ICON_IDS.map((id) => ({
  id,
  label: LABEL_OVERRIDES[id] ?? labelFromId(id),
  src: `/email-icons/${id}.png`,
}));

export const isEmailIconId = (id: string): id is EmailIconId => (EMAIL_ICON_IDS as readonly string[]).includes(id);

export const EMAIL_ICON_SIZE = 320;
