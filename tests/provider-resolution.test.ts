/**
 * What a deployment gets when it configures nothing.
 *
 * `resolve()` reads six environment variables and is memoised per process, so
 * the defaults are easy to change by accident and invisible until a real call
 * fails. The empty-string cases are not hypothetical: compose writes
 * `AI_MODEL: "${AI_MODEL:-}"`, which hands the container a present-but-empty
 * value that `??` would happily pass through to the gateway as the model name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV = ["AI_ENABLED","AI_PROVIDER","AI_MODEL","NEXOS_API_KEY","ANTHROPIC_API_KEY","AI_BASE_URL","AI_OUTPUT_MODE"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => { saved = Object.fromEntries(ENV.map(k => [k, process.env[k]])); for (const k of ENV) delete process.env[k]; });
afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

async function fresh() {
  vi.resetModules();
  return await import("@/server/ai");
}

describe("provider resolution defaults", () => {
  it("defaults to nexos + opus with only a key", async () => {
    process.env.AI_ENABLED = "1"; process.env.NEXOS_API_KEY = "[REDACTED]";
    const { copyProvider, providerStatus } = await fresh();
    expect(providerStatus()).toEqual({ available: true, reason: null });
    expect(copyProvider().name).toContain("6ffa93a5-e8cb-44bc-bc85-ceb9f6617663");
  });

  it("treats an empty AI_MODEL as unset (compose passes \"\")", async () => {
    process.env.AI_ENABLED = "1"; process.env.NEXOS_API_KEY = "[REDACTED]"; process.env.AI_MODEL = "  ";
    const { copyProvider } = await fresh();
    expect(copyProvider().name).toContain("6ffa93a5-e8cb-44bc-bc85-ceb9f6617663");
  });

  it("still honours an explicit AI_MODEL", async () => {
    process.env.AI_ENABLED = "1"; process.env.NEXOS_API_KEY = "[REDACTED]"; process.env.AI_MODEL = "Claude Sonnet 5 (Trusted)";
    const { copyProvider } = await fresh();
    expect(copyProvider().name).toContain("Claude Sonnet 5 (Trusted)");
  });

  it("stays off without AI_ENABLED", async () => {
    process.env.NEXOS_API_KEY = "[REDACTED]";
    const { providerStatus } = await fresh();
    expect(providerStatus().available).toBe(false);
  });

  it("empty AI_MODEL on the direct path falls back too", async () => {
    process.env.AI_ENABLED = "1"; process.env.AI_PROVIDER = "anthropic"; process.env.ANTHROPIC_API_KEY = "sk-x"; process.env.AI_MODEL = "";
    const { copyProvider } = await fresh();
    expect(copyProvider().name).toContain("claude-opus-5");
  });
});

/**
 * The platform refuses values under nine characters, so every switch has a
 * long form. The short forms above must keep working; these must work too.
 */
describe("long-form environment values", () => {
  it("AI_ENABLED=ai-enabled turns AI on", async () => {
    process.env.AI_ENABLED = "ai-enabled"; process.env.NEXOS_API_KEY = "[REDACTED]";
    const { providerStatus } = await fresh();
    expect(providerStatus()).toEqual({ available: true, reason: null });
  });

  it("AI_PROVIDER=nexos-gateway and AI_OUTPUT_MODE=tooluse-mode resolve like the short forms", async () => {
    process.env.AI_ENABLED = "true"; process.env.NEXOS_API_KEY = "[REDACTED]";
    process.env.AI_PROVIDER = "nexos-gateway"; process.env.AI_OUTPUT_MODE = "tooluse-mode";
    const { copyProvider, providerStatus } = await fresh();
    expect(providerStatus().available).toBe(true);
    expect(copyProvider().name).toContain("6ffa93a5-e8cb-44bc-bc85-ceb9f6617663");
  });

  it("AI_PROVIDER=anthropic-direct takes the direct path", async () => {
    process.env.AI_ENABLED = "ai-enabled"; process.env.AI_PROVIDER = "anthropic-direct"; process.env.ANTHROPIC_API_KEY = "sk-x";
    const { copyProvider } = await fresh();
    expect(copyProvider().name).toContain("claude-opus-5");
  });

  it("AI_ENABLED=ai-disabled is off and the reason says how to turn it on", async () => {
    process.env.AI_ENABLED = "ai-disabled"; process.env.NEXOS_API_KEY = "[REDACTED]";
    const { providerStatus } = await fresh();
    expect(providerStatus().available).toBe(false);
    expect(providerStatus().reason).toContain("AI_ENABLED=ai-enabled");
  });

  it("an unrecognised value is reported as the reason, not thrown at the page", async () => {
    process.env.AI_ENABLED = "1"; process.env.NEXOS_API_KEY = "[REDACTED]"; process.env.AI_OUTPUT_MODE = "toolus";
    const { providerStatus } = await fresh();
    expect(providerStatus().available).toBe(false);
    expect(providerStatus().reason).toMatch(/AI_OUTPUT_MODE must be one of .*tooluse \| tooluse-mode/);
  });
});
