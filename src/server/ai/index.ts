import {
  createAnthropicProvider,
  DEFAULT_DIRECT_MODEL,
  DEFAULT_NEXOS_MODEL,
  type AuthStyle,
} from "./anthropic";
import { OUTPUT_MODES, type OutputMode } from "./anthropic-ladder";
import { disabledProvider, type CopyProvider } from "./provider";
import {
  AI_OFF_REASON,
  AI_PROVIDERS,
  AUTH_STYLES,
  aiEnabled,
  envChoice,
  EnvError,
  matchChoice,
  withSuffix,
} from "@/server/env";

/**
 * Provider resolution.
 *
 * Two independent switches must both be on: the feature flag and a key. Either
 * missing means the app runs exactly as it does with no AI at all — every AI
 * affordance is hidden and manual entry carries on unchanged.
 *
 * Access path (gate G3) is answered: LLM traffic routes through the internal
 * **Nexos** gateway, which exposes the native Anthropic Messages API alongside
 * an OpenAI-compatible one. That makes it a base URL, a key and a model name
 * rather than a different driver, and it is the default path — a deployment
 * that sets only NEXOS_API_KEY gets the gateway on Claude Opus 5. AI_MODEL
 * overrides the model, and takes either the console display name ("Claude
 * Sonnet 5 (Trusted)") or the `nexos_model_id` behind it; run
 * `npm run ai:probe` to list both columns. Probe a new key before trusting it:
 * what a gateway forwards is a question of fact, not of documentation.
 *
 * This is the only module that reads AI environment variables, and resolution
 * is memoised for the life of the process — changing any of them needs a
 * restart, not a page reload.
 */
export const NEXOS_BASE_URL = "https://api.nexos.ai";

/**
 * Which header carries the key.
 *
 * Nexos issues two key shapes and each implies its own header: `nexos-…` goes
 * on `Authorization: Bearer`, while `user-…`/`team-…` go on `X-Api-Key`. The
 * SDK sends `x-api-key` from `apiKey`, so a Bearer-style key would 401 without
 * this. `AI_AUTH_STYLE=bearer|api-key` overrides the guess; the long forms
 * `bearer-token` and `x-api-key` clear the platform's minimum value length.
 */
export function authStyleFor(key: string, override?: string): AuthStyle {
  const forced = matchChoice(override, AUTH_STYLES);
  if (forced) return forced;
  return key.startsWith("nexos-") ? "bearer" : "api-key";
}

/**
 * An operator who has run the probe can pin the rung rather than pay for the
 * driver to rediscover it on the first generation after every restart.
 */
function outputMode(): OutputMode | undefined {
  // `tooluse` or `tooluse-mode`: the suffix exists only for the platform's
  // minimum value length.
  return envChoice("AI_OUTPUT_MODE", withSuffix(OUTPUT_MODES, "-mode"));
}

/**
 * AI_MODEL, or nothing.
 *
 * `??` would be wrong: compose writes `AI_MODEL: "${AI_MODEL:-}"`, so a host
 * with the variable unset hands the container an empty string rather than an
 * absent one — present, and so not nullish, but not a model name either.
 */
function configuredModel(): string | undefined {
  return process.env.AI_MODEL?.trim() || undefined;
}

export type ResolvedProvider =
  | { ok: true; provider: CopyProvider }
  | { ok: false; provider: CopyProvider; reason: string };

function resolve(): ResolvedProvider {
  try {
    return resolveOrThrow();
  } catch (e) {
    // A value the parser does not recognise is a configuration mistake, and
    // the place it should surface is the status line in the UI, not a crash.
    if (e instanceof EnvError)
      return { ok: false, provider: disabledProvider, reason: e.message };
    throw e;
  }
}

function resolveOrThrow(): ResolvedProvider {
  if (!aiEnabled())
    return { ok: false, provider: disabledProvider, reason: AI_OFF_REASON };

  const target = envChoice("AI_PROVIDER", AI_PROVIDERS, "nexos");

  if (target === "nexos") {
    const key = process.env.NEXOS_API_KEY ?? process.env.ANTHROPIC_API_KEY;
    if (!key)
      return {
        ok: false,
        provider: disabledProvider,
        reason: "NEXOS_API_KEY is not set.",
      };
    return {
      ok: true,
      provider: createAnthropicProvider({
        apiKey: key,
        baseURL: process.env.AI_BASE_URL ?? NEXOS_BASE_URL,
        model: configuredModel() ?? DEFAULT_NEXOS_MODEL,
        label: "nexos",
        authStyle: authStyleFor(key, process.env.AI_AUTH_STYLE),
        outputMode: outputMode(),
      }),
    };
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key)
    return {
      ok: false,
      provider: disabledProvider,
      reason: "ANTHROPIC_API_KEY is not set.",
    };
  return {
    ok: true,
    provider: createAnthropicProvider({
      apiKey: key,
      baseURL: process.env.AI_BASE_URL,
      model: configuredModel() ?? DEFAULT_DIRECT_MODEL,
      label: "anthropic",
      authStyle: authStyleFor(key, process.env.AI_AUTH_STYLE),
      outputMode: outputMode(),
    }),
  };
}

let cached: ResolvedProvider | null = null;
let override: CopyProvider | null = null;

export function copyProvider(): CopyProvider {
  if (override) return override;
  cached ??= resolve();
  return cached.provider;
}

/** Why AI is unavailable, for the UI to explain rather than just hide. */
export function providerStatus(): { available: boolean; reason: string | null } {
  if (override)
    return { available: override.available(), reason: null };
  cached ??= resolve();
  return {
    available: cached.ok && cached.provider.available(),
    reason: cached.ok ? null : cached.reason,
  };
}

/**
 * Test seam. The generation path has to be provable without a live endpoint —
 * lock-and-verify rejection, refusals and schema mismatches are exactly the
 * cases you cannot rely on a real model to produce on demand.
 */
export function __setProviderForTests(provider: CopyProvider | null): void {
  override = provider;
  cached = null;
}

export { verifyLockedFields, describeViolations } from "./lock-and-verify";
export type { CopyProvider, GenerateRequest, GenerateResult } from "./provider";
