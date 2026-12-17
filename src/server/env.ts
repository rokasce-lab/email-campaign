/**
 * Environment switches, parsed in one place.
 *
 * The deployment platform refuses an environment value shorter than nine
 * characters, which rules out every switch as first written — `AI_ENABLED=1`,
 * `AI_OUTPUT_MODE=tooluse`, `JOB_RUNNER=off`, `AI_IMAGE_QUALITY=low`. So each
 * kind of value takes a long form alongside the short one, and the short one
 * keeps working for a local `.env` and the tests:
 *
 *   flag    `ai-enabled` / `ai-disabled` — any `*-enabled`, `*-on`, `*-yes`
 *           is on and any `*-disabled`, `*-off`, `*-no` is off, so the prefix
 *           can name the switch (`runner-disabled`, `backup-enabled`).
 *   choice  the value with a descriptive suffix — `tooluse-mode`,
 *           `nexos-gateway`, `high-quality`. Each choice lists its own.
 *   number  a trailing unit is ignored — `86400-seconds`, `14-snapshots`.
 *
 * `scripts/entrypoint.sh` mirrors the flag rule in sh for `SEED_ON_START`, and
 * `scripts/backup.sh` the number rule for `BACKUP_KEEP` when it is run by hand.
 * Keep them in step.
 *
 * A value that matches nothing throws `EnvError`; the callers that render a
 * status in the UI catch it and show the message instead of crashing.
 */

export class EnvError extends Error {}

const ON = new Set(["1", "true", "yes", "on", "enabled"]);
const OFF = new Set(["0", "false", "no", "off", "disabled"]);

function raw(name: string): string | undefined {
  const v = process.env[name]?.trim().toLowerCase();
  return v ? v : undefined;
}

/** On/off. Unset or empty means `fallback`. */
export function envFlag(name: string, fallback: boolean): boolean {
  const v = raw(name);
  if (v === undefined) return fallback;
  if (ON.has(v) || /-(enabled|on|yes)$/.test(v)) return true;
  if (OFF.has(v) || /-(disabled|off|no)$/.test(v)) return false;
  throw new EnvError(
    `${name} must be on or off — got "${process.env[name]}". Use ${name}=${flagWord(name)}-enabled or ${name}=${flagWord(name)}-disabled.`,
  );
}

/** `AI_ENABLED` → `ai`, `JOB_RUNNER` → `runner`: the prefix the docs use. */
function flagWord(name: string): string {
  const parts = name.toLowerCase().split("_");
  const last = parts[parts.length - 1];
  return ["enabled", "on", "start"].includes(last) && parts.length > 1
    ? parts[0]
    : last;
}

/**
 * One of a fixed set. `aliases` maps each canonical value to the long forms
 * that mean the same thing; the canonical value itself is always accepted.
 */
export type Aliases<T extends string> = Record<T, readonly string[]>;

export function matchChoice<T extends string>(
  value: string | undefined,
  aliases: Aliases<T>,
): T | undefined {
  const v = value?.trim().toLowerCase();
  if (!v) return undefined;
  for (const key of Object.keys(aliases) as T[]) {
    if (key === v || aliases[key].includes(v)) return key;
  }
  return undefined;
}

export function envChoice<T extends string>(
  name: string,
  aliases: Aliases<T>,
  fallback: NoInfer<T>,
): T;
export function envChoice<T extends string>(
  name: string,
  aliases: Aliases<T>,
  fallback?: undefined,
): T | undefined;
export function envChoice<T extends string>(
  name: string,
  aliases: Aliases<T>,
  fallback?: NoInfer<T>,
): T | undefined {
  const v = raw(name);
  if (v === undefined) return fallback;
  const found = matchChoice(v, aliases);
  if (found !== undefined) return found;
  const accepted = (Object.keys(aliases) as T[])
    .map((k) => [k, ...aliases[k]].join(" | "))
    .join(", ");
  throw new EnvError(
    `${name} must be one of ${accepted} — got "${process.env[name]}".`,
  );
}

/** A number, with any trailing unit ignored: `86400-seconds` → 86400. */
export function envNumber(name: string): number | undefined {
  const v = raw(name);
  if (v === undefined) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)(?:\s*[-_ ]?[a-z%]*)?$/.exec(v);
  if (!m)
    throw new EnvError(
      `${name} must be a number, optionally followed by a unit (e.g. 14-snapshots) — got "${process.env[name]}".`,
    );
  return Number(m[1]);
}

/** Every canonical value with one suffix: `withSuffix(["low","high"], "-quality")`. */
export function withSuffix<T extends string>(
  values: readonly T[],
  suffix: string,
): Aliases<T> {
  return Object.fromEntries(
    values.map((v) => [v, [`${v}${suffix}`]]),
  ) as unknown as Aliases<T>;
}

/* ------------------------------------------------- the switches, by name */

export type AiProvider = "nexos" | "anthropic";
export const AI_PROVIDERS: Aliases<AiProvider> = {
  nexos: ["nexos-gateway"],
  anthropic: ["anthropic-direct"],
};

export const AUTH_STYLES: Aliases<"bearer" | "api-key"> = {
  bearer: ["bearer-token"],
  "api-key": ["x-api-key", "api-key-header"],
};

export type ImageProvider = "nexos" | "openai" | "placeholder" | "off";
export const IMAGE_PROVIDERS: Aliases<ImageProvider> = {
  nexos: ["nexos-gateway"],
  openai: ["openai-direct"],
  placeholder: ["placeholder-card"],
  off: ["images-off", "images-disabled"],
};

export type ImageQuality = "low" | "medium" | "high" | "auto";
export const IMAGE_QUALITIES: Aliases<ImageQuality> = withSuffix(
  ["low", "medium", "high", "auto"],
  "-quality",
);

/** Both switches AI needs; the reason names the one that is missing. */
export function aiEnabled(): boolean {
  return envFlag("AI_ENABLED", false);
}

export const AI_OFF_REASON =
  "AI generation is switched off (AI_ENABLED is not on — set AI_ENABLED=ai-enabled).";
