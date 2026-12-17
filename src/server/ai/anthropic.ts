import Anthropic from "@anthropic-ai/sdk";
import { PROMPT_VERSION } from "./prompt";
import {
  ladderFrom,
  remember,
  worthTrying,
  type LadderMemory,
  type OutputMode,
} from "./anthropic-ladder";
import type { CopyProvider, GenerateRequest, GenerateResult } from "./provider";
import { RUNNERS } from "./anthropic-attempts";

/**
 * Claude driver, over a direct API key or the Nexos gateway.
 *
 * Nexos speaks the native Anthropic Messages API, so the same SDK drives both —
 * only `baseURL`, the auth header, the key and the model name change. Three
 * things here are load-bearing and easy to get wrong:
 *
 *  - **The output ladder.** A gateway in the middle may not forward the newest
 *    parameters, and "undocumented" is not the same as "rejected". Rather than
 *    assume either way, the driver walks an ordered list of ways to get a
 *    schema-valid package back (see OUTPUT_MODES) and reports which one ran in
 *    `promptVersion`. The first mode that works is remembered, so the ladder is
 *    walked once per process rather than once per generation.
 *  - **The cached prefix.** The charter, the mechanical rules and the exemplars
 *    are stable per deployment and per workstream, and carry `cache_control`.
 *    Everything that varies per request — the brief, the locked fields, the
 *    change requests — lives in `messages`, after the breakpoint. Putting a
 *    volatile value in the system blocks costs a cache read on every call.
 *  - **`stop_reason: "refusal"` arrives as HTTP 200**, not an exception.
 *    Security marketing copy occasionally trips a classifier, so it is checked
 *    before the response body is read.
 */
export const DEFAULT_DIRECT_MODEL = "claude-opus-5";

/**
 * What the Nexos path uses when AI_MODEL says nothing.
 *
 * This is the gateway's own `nexos_model_id` for "Claude Opus 5 (Trusted)",
 * which is what every doc and console screen calls it. The endpoint accepts
 * either that display name or this id and resolves both to `claude-opus-5`,
 * and the id is the half that does not move when the console relabels a model
 * or drops the "(Trusted)" suffix — so the default pins the id and the prose
 * names the model.
 */
export const DEFAULT_NEXOS_MODEL = "6ffa93a5-e8cb-44bc-bc85-ceb9f6617663";

export type AuthStyle = "[REDACTED]" | "api-key";

export type DriverConfig = {
  apiKey: string;
  baseURL?: string;
  model: string;
  /** Appears in `ai_generations.model` so rows stay attributable to a path. */
  label: string;
  /**
   * Nexos accepts `Authorization: Bearer nexos-…` or `X-Api-Key: user-…`, and
   * the key's prefix is what says which. The SDK sends `x-api-key` from
   * `apiKey`, so a Bearer-style key needs `authToken` instead.
   */
  authStyle?: AuthStyle;
  /**
   * Where to start the ladder, for when the probe has already settled the
   * question. It is a starting rung, not the only rung: the ones below it stay
   * available, so a pinned deployment still degrades rather than failing.
   */
  outputMode?: OutputMode;
};

export function createAnthropicProvider(config: DriverConfig): CopyProvider {
  const style: AuthStyle = config.authStyle ?? "api-key";
  const client = new Anthropic({
    ...(style === "bearer"
      ? { apiKey: null, authToken: config.apiKey }
      : { apiKey: config.apiKey }),
    ...(config.baseURL ? { baseURL: config.baseURL } : {}),
  });

  // A pin skips the rungs above it and keeps everything below as fallback.
  const modes = ladderFrom(config.outputMode);
  // What this endpoint has been observed to do, remembered for the process:
  // rediscovering a thin gateway on every generation would bill a wasted
  // completion each time.
  const seen: LadderMemory = new Map();

  return {
    name: `${config.label}:${config.model}`,
    available: () => true,

    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const started = Date.now();
      const declined: string[] = [];
      const wasted: Anthropic.Usage[] = [];

      for (const mode of worthTrying(modes, seen)) {
        const attempt = await RUNNERS[mode](client, config, request);

        if (attempt.kind === "declined") {
          remember(seen, mode, "failed");
          declined.push(`${mode}: ${attempt.note}`);
          if (attempt.usage) wasted.push(attempt.usage);
          continue;
        }
        if (attempt.kind === "error")
          return { ok: false, reason: "error", detail: attempt.detail };
        if (attempt.kind === "refusal") return refusal(attempt.response);

        remember(seen, mode, "worked");
        return {
          ok: true,
          pkg: attempt.pkg,
          meta: meta(config, mode, attempt.response, started, wasted),
        };
      }

      return {
        ok: false,
        reason: "invalid",
        detail: `No output mode this endpoint accepts returned a valid copy package. Tried — ${declined.join(" | ")}`,
      };
    },
  };
}

function meta(
  config: DriverConfig,
  mode: OutputMode,
  response: Anthropic.Message,
  started: number,
  wasted: Anthropic.Usage[],
): Extract<GenerateResult, { ok: true }>["meta"] {
  const all = [response.usage, ...wasted];
  const sum = (pick: (u: Anthropic.Usage) => number | null | undefined) =>
    all.reduce((total, u) => total + (pick(u) ?? 0), 0);

  // Tokens and cost are totals across every rung the ladder walked, because
  // that is what the call actually cost. `rawUsage` stays the winning rung's
  // own object, verbatim, so gateway-specific fields keep their meaning — the
  // cost field is summed separately below.
  const raw = { ...(response.usage as unknown as Record<string, unknown>) };
  const cost = sum((u) => (u as unknown as Record<string, number>).nexos_credits_cost);
  if (cost > 0) raw.nexos_credits_cost = cost;
  if (wasted.length > 0) raw.declined_attempts = wasted.length;

  return {
    model: `${config.label}:${config.model}`,
    promptVersion: `${PROMPT_VERSION}+${mode}`,
    inputTokens: sum((u) => u.input_tokens),
    outputTokens: sum((u) => u.output_tokens),
    cacheReadTokens: sum((u) => u.cache_read_input_tokens),
    latencyMs: Date.now() - started,
    stopReason: response.stop_reason,
    rawUsage: raw,
  };
}

/**
 * A refusal is the one failure that carries diagnostic detail worth keeping —
 * the category says whether the brief tripped a classifier or the model simply
 * would not write it.
 */
function refusal(response: Anthropic.Message): GenerateResult {
  const details = response.stop_details as
    | { category?: string | null; explanation?: string | null }
    | null
    | undefined;
  const because = [details?.category, details?.explanation]
    .filter(Boolean)
    .join(" — ");

  return {
    ok: false,
    reason: "refusal",
    stopReason: response.stop_reason,
    detail: `The model declined this request${because ? ` (${because})` : ""}. Check the brief for anything that reads as a security-sensitive instruction, or write this one manually.`,
  };
}
