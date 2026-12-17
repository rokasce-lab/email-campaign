/**
 * The order in which the Claude driver tries to get a schema-valid package
 * back, and what it remembers about each attempt. Policy only: nothing here
 * talks to the API.
 */

/** Which rung of the ladder to use. Unset walks it from the top. */
export type OutputMode = "structured" | "tooluse" | "tooluse-auto" | "degraded";

/**
 * The ladder, most constrained first.
 *
 * `structured` is the real thing but is undocumented on the Nexos path, and all
 * Claude models there are Vertex-backed, so it may not survive the hop. The
 * tool-use rungs are the fallback that keeps a machine-checked schema: the tool
 * carries the same contract as `input_schema`. `degraded` states the shape in
 * prose and validates afterwards — it is last because it is the only rung where
 * nothing but Zod stands between the model and a malformed package.
 */
export const OUTPUT_MODES: OutputMode[] = [
  "structured",
  "tooluse",
  "tooluse-auto",
  "degraded",
];

/**
 * The ladder as configured: `outputMode` names where to start, and every rung
 * below it stays in play. Pinning is a cost optimisation — it skips rungs the
 * probe already proved dead — and must not cost the degradation the design
 * promises.
 */
export function ladderFrom(start?: OutputMode): OutputMode[] {
  if (!start) return OUTPUT_MODES;
  const at = OUTPUT_MODES.indexOf(start);
  return at === -1 ? OUTPUT_MODES : OUTPUT_MODES.slice(at);
}

/** What each rung has been observed to do on this endpoint, this process. */
export type LadderMemory = Map<OutputMode, { worked: boolean; failures: number }>;

/**
 * How many declines condemn a rung that has never worked.
 *
 * Not one. A rung can decline because the *model* returned an off-schema
 * package on a single call, which is noise, and condemning on the first miss
 * would strand the process on the weakest rung for the rest of its life. Two
 * costs one extra wasted call against a gateway that genuinely lacks the
 * feature, which `AI_OUTPUT_MODE` removes entirely for anyone who has probed.
 */
export const CONDEMN_AFTER = 2;

/**
 * The rungs still worth an attempt.
 *
 * A rung that has ever succeeded is never skipped — a later decline is treated
 * as a bad call, not as evidence the endpoint changed.
 */
export function worthTrying(
  modes: OutputMode[],
  seen: LadderMemory,
): OutputMode[] {
  const worth = modes.filter((mode) => {
    const record = seen.get(mode);
    if (!record || record.worked) return true;
    return record.failures < CONDEMN_AFTER;
  });
  if (worth.length > 0) return worth;
  // Every rung condemned is more likely bad answers than an endpoint that
  // supports nothing: start over rather than fail without asking.
  seen.clear();
  return modes;
}

export function remember(
  seen: LadderMemory,
  mode: OutputMode,
  outcome: "worked" | "failed",
): void {
  const record = seen.get(mode) ?? { worked: false, failures: 0 };
  if (outcome === "worked") record.worked = true;
  else record.failures += 1;
  seen.set(mode, record);
}
