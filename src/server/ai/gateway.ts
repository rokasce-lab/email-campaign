import Anthropic from "@anthropic-ai/sdk";
import { AI_OFF_REASON, AI_PROVIDERS, aiEnabled, envChoice, EnvError } from "@/server/env";
import { authStyleFor, NEXOS_BASE_URL } from "@/server/ai";
import { DEFAULT_NEXOS_MODEL } from "@/server/ai/anthropic";

/**
 * A plain client for one-off calls beside copy generation (describing
 * reference images, reading the team's rule pages): the same key, gateway and
 * model as copy, without the copy driver's output ladder.
 */
export function gatewayClient(): { ok: true; client: Anthropic; model: string } | { ok: false; reason: string } {
  let direct: boolean;
  try {
    if (!aiEnabled()) return { ok: false, reason: AI_OFF_REASON };
    direct = envChoice("AI_PROVIDER", AI_PROVIDERS, "nexos") !== "nexos";
  } catch (e) {
    if (e instanceof EnvError) return { ok: false, reason: e.message };
    throw e;
  }
  const key = process.env.NEXOS_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, reason: "NEXOS_API_KEY is not set." };
  const style = authStyleFor(key, process.env.AI_AUTH_STYLE);
  const client = new Anthropic({
    ...(style === "bearer" ? { apiKey: null, authToken: key } : { apiKey: key }),
    ...(direct ? (process.env.AI_BASE_URL ? { baseURL: process.env.AI_BASE_URL } : {}) : { baseURL: process.env.AI_BASE_URL ?? NEXOS_BASE_URL }),
  });
  const model = process.env.AI_MODEL?.trim() || (direct ? "claude-opus-5" : DEFAULT_NEXOS_MODEL);
  return { ok: true, client, model };
}

/** What one call cost, as the gateway reports it. */
export function callCost(usage: Anthropic.Usage): number | null {
  const raw = (usage as Anthropic.Usage & { nexos_credits_cost?: number | string })?.nexos_credits_cost;
  const cost = typeof raw === "string" ? Number(raw) : raw;
  return typeof cost === "number" && Number.isFinite(cost) ? Math.round(cost * 1_000_000) : null;
}
