import { EMAIL_ICONS, isEmailIconId, type EmailIconId } from "@/lib/email-icons";
import type { IconBullet } from "@/server/templates/image-slots";
import { textModel } from "./text-model";

/**
 * One icon from the team's set per bullet, in bullet order. The copy model
 * picks from the set's labels; without one, or for a pick that is not in the
 * set, the bullet's words are matched against the labels.
 */
export async function suggestIcons(bullets: IconBullet[]): Promise<EmailIconId[]> {
  if (bullets.length === 0) return [];
  const byKeywords = bullets.map(iconByKeywords);
  const model = textModel();
  if (!model.ok) return byKeywords;
  try {
    const answer = await model.ask({
      system: `You pick bullet icons for an email from a fixed icon set. The set, as "id: label":
${EMAIL_ICONS.map((i) => `${i.id}: ${i.label}`).join("\n")}

For each numbered bullet, pick the one icon whose label best matches what the bullet is about. Answer with a \
JSON array of ids only, one per bullet, in order.`,
      user: bullets.map((b, i) => `${i + 1}. ${[b.lead, b.text].filter(Boolean).join(" ")}`).join("\n"),
      maxTokens: 300,
    });
    const picked: unknown = JSON.parse(answer.slice(answer.indexOf("["), answer.lastIndexOf("]") + 1));
    if (!Array.isArray(picked)) return byKeywords;
    return byKeywords.map((fallback, i) => (typeof picked[i] === "string" && isEmailIconId(picked[i]) ? picked[i] : fallback));
  } catch {
    return byKeywords;
  }
}

/** Words that name an icon without sharing a word with its label. */
const SYNONYMS: Record<string, EmailIconId> = {
  antivirus: "email-icon-malware-protection",
  password: "[REDACTED]",
  passwords: "[REDACTED]",
  phishing: "icon-scam-checker",
  storage: "icon-nordlocker",
  vpn: "icon-nordvpn",
  breach: "email-icon-dark-web-monitor",
  leak: "email-icon-dark-web-monitor",
  speed: "icon-no-limits",
};

const STOP = new Set(["and", "the", "for", "you", "your", "with", "from", "about", "before", "that", "this", "its", "our", "all"]);
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/s$/, "") : w));

const LABEL_WORDS = EMAIL_ICONS.map((i) => new Set(words(i.label)));
/** How many labels a word appears in: a rare word ("scam") says more than a common one ("protection"). */
const LABELS_WITH = new Map<string, number>();
for (const set of LABEL_WORDS) for (const w of set) LABELS_WITH.set(w, (LABELS_WITH.get(w) ?? 0) + 1);

export function iconByKeywords(bullet: IconBullet): EmailIconId {
  const text = `${bullet.lead} ${bullet.text}`;
  const said = new Set(words(text));
  let best: { id: EmailIconId; score: number } = { id: "icon-check", score: 0 };
  EMAIL_ICONS.forEach((icon, i) => {
    let score = 0;
    for (const w of LABEL_WORDS[i]) if (said.has(w)) score += 1 / (LABELS_WITH.get(w) ?? 1);
    if (score > best.score) best = { id: icon.id, score };
  });
  if (best.score > 0) return best.id;
  const synonym = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .find((w) => w in SYNONYMS);
  return synonym ? SYNONYMS[synonym] : best.id;
}
