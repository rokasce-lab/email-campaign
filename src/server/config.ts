import { eq } from "drizzle-orm";
import type { BrazeTestUser } from "@/lib/braze-test-users";
import type { CanvasTemplate } from "@/lib/canvas-templates";
import { NO_RULES, parseTeamRules, type TeamRules } from "@/lib/rules/team-rules";
import type { EmailIconId } from "@/lib/email-icons";
import { db } from "@/server/db";
import { settings, workstreams } from "@/server/db/schema";
import { DEFAULT_TOKEN_ALLOWLIST } from "@/server/guardrails/grounding";
import {
  DEFAULT_LEXICONS,
  DEFAULT_LIMITS,
  type Lexicons,
  type Limits,
} from "@/server/guardrails/lint";
import { DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";

/**
 * Config-as-content. The limits table, both lexicons, the token allowlist, the
 * footer snippet and the asset base URL are rows in `settings` rather than
 * constants in code, so the copy editor can change them without a deploy.
 */
/**
 * The charter `seed:admin` writes on first boot.
 *
 * It lives here rather than in the seed because it is not only seed data: the
 * generation prompt is built from it, and an empty charter means a generation
 * run is testing a strawman. Anything that needs to know "what would a
 * configured deployment say" reads this.
 */
export const DEFAULT_VOICE_CHARTER =
  "Prioritize value for users above all else by illustrating it through everyday human situations; simplicity is the core principle. Subject, header and email body start with the most important words. One value per email. A/B variants are different angles, not word swaps. Reminders escalate without repeating the subject line. Sign off with: Stay safe! / The team of the brand the email is sent from (e.g. The NordVPN team).";

/**
 * The retention team's email visuals guide, as the image AI reads it. An
 * admin edits it under Settings, Rules; an empty setting reads as this.
 */
export const DEFAULT_VISUAL_RULES = `Main rules:
1. The visual illustrates the email's one benefit, the same message and value as the copy. Be specific, simple and accurate.
2. The visual never makes the reader ask "What is this?"
3. The visual supports the written content. It never replaces or overshadows it.
4. Copy and visual go the same direction: one idea, agreed before the visual is made.

Technical rules:
1. No small details. The visual must read well on phones and tablets.
2. The button keeps the strongest contrast in the email, so the visual avoids the button's colour and heavy use of colour.
3. An animated GIF loops, animates only what matters, moves smoothly, and is up to 1 MB.

Text on a visual:
Only a short sentence (up to 6 words), a price, a percentage or a logo, or a combination of them. No small fonts.`;

export type AppConfig = {
  limits: Limits;
  lexicons: Lexicons;
  tokenAllowlist: string[];
  footerSnippet: string;
  publicAssetBaseUrl: string;
  voiceCharter: string;
  /** The team's visual rules for the image AI; never empty. */
  visualRules: string;
  canvasTemplates: CanvasTemplate[];
  /** The only inboxes the inbox test may send to. */
  brazeTestUsers: BrazeTestUser[];
  /** Content blocks of the email shell left out of every email. */
  shellBlocksOff: string[];
  /** The team's rules imported from their pages; see src/lib/rules/team-rules.ts. */
  teamRules: TeamRules;
  /** Team icons already in the Braze media library, by icon: a picked icon points there instead of being uploaded again. */
  teamIconUrls: Partial<Record<EmailIconId, string>>;
};

const FALLBACKS: AppConfig = {
  limits: DEFAULT_LIMITS,
  lexicons: DEFAULT_LEXICONS,
  tokenAllowlist: DEFAULT_TOKEN_ALLOWLIST,
  footerSnippet: DEFAULT_FOOTER_SNIPPET,
  publicAssetBaseUrl: "",
  voiceCharter: "",
  visualRules: DEFAULT_VISUAL_RULES,
  canvasTemplates: [],
  brazeTestUsers: [],
  shellBlocksOff: [],
  teamRules: NO_RULES,
  teamIconUrls: {},
};

export async function getConfig(): Promise<AppConfig> {
  const [rows, products] = await Promise.all([
    db.select().from(settings),
    db.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug }).from(workstreams),
  ]);
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const read = <K extends keyof AppConfig>(key: K): AppConfig[K] =>
    (byKey.get(key) as AppConfig[K]) ?? FALLBACKS[key];
  /**
   * Object-valued settings merge over the defaults rather than replacing them.
   *
   * A stored `limits` row was written against whatever keys existed the day
   * someone last saved it in /admin. Returning it wholesale means every key
   * added to `Limits` afterwards arrives `undefined` on any deployment that has
   * ever saved settings — and `undefined` compares false against every limit,
   * so the check silently stops running instead of failing loudly.
   */
  const merged = <K extends "limits" | "lexicons">(key: K): AppConfig[K] => ({
    ...FALLBACKS[key],
    ...((byKey.get(key) as Partial<AppConfig[K]>) ?? {}),
  });

  return {
    limits: merged("limits"),
    lexicons: merged("lexicons"),
    tokenAllowlist: read("tokenAllowlist"),
    footerSnippet: read("footerSnippet"),
    publicAssetBaseUrl: read("publicAssetBaseUrl"),
    voiceCharter: read("voiceCharter"),
    visualRules: read("visualRules").trim() || DEFAULT_VISUAL_RULES,
    canvasTemplates: read("canvasTemplates"),
    brazeTestUsers: read("brazeTestUsers"),
    shellBlocksOff: read("shellBlocksOff"),
    teamIconUrls: read("teamIconUrls"),
    teamRules: (() => {
      const parsed = parseTeamRules(byKey.get("teamRules"), products);
      if (parsed) return parsed;
      console.error("[config] the stored team rules could not be read; checking without them until they are imported again");
      return NO_RULES;
    })(),
  };
}

export async function setConfig(
  key: keyof AppConfig,
  value: unknown,
  userId: string,
): Promise<void> {
  const existing = await db.query.settings.findFirst({
    where: eq(settings.key, key),
  });
  if (existing)
    await db
      .update(settings)
      .set({
        value: value as never,
        versionNo: existing.versionNo + 1,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(settings.key, key));
  else
    await db
      .insert(settings)
      .values({ key, value: value as never, updatedBy: userId });
}

// Whether AI is usable is decided in `server/ai/index.ts` (`providerStatus`),
// which also knows *why* it is not — the flag, the key and the model name are
// three separate ways to be switched off and the UI has to explain which.
