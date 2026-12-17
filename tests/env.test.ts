/**
 * The deployment platform refuses environment values shorter than nine
 * characters. Every switch therefore has a long form, and the short form the
 * local `.env` and these tests use must keep working beside it.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  AI_PROVIDERS,
  AUTH_STYLES,
  EnvError,
  envChoice,
  envFlag,
  envNumber,
  IMAGE_QUALITIES,
  matchChoice,
  withSuffix,
} from "@/server/env";

const NAME = "CF_TEST_SWITCH";
afterEach(() => delete process.env[NAME]);
const set = (v: string) => (process.env[NAME] = v);

describe("envFlag", () => {
  it("falls back when unset or blank", () => {
    expect(envFlag(NAME, true)).toBe(true);
    set("   ");
    expect(envFlag(NAME, false)).toBe(false);
  });

  it("accepts the short forms both ways", () => {
    for (const v of ["1", "true", "on", "yes", "enabled", "TRUE"]) {
      set(v);
      expect(envFlag(NAME, false), v).toBe(true);
    }
    for (const v of ["0", "false", "off", "no", "disabled"]) {
      set(v);
      expect(envFlag(NAME, true), v).toBe(false);
    }
  });

  it("accepts the long forms the platform needs (nine or more characters)", () => {
    for (const v of ["ai-enabled", "runner-enabled", "backup-on", "seed-enabled"]) {
      set(v);
      expect(v.length).toBeGreaterThan(8);
      expect(envFlag(NAME, false), v).toBe(true);
    }
    for (const v of ["ai-disabled", "runner-disabled", "backup-off", "images-off"]) {
      set(v);
      expect(v.length).toBeGreaterThan(8);
      expect(envFlag(NAME, true), v).toBe(false);
    }
  });

  it("refuses a value that is neither", () => {
    set("maybe");
    expect(() => envFlag(NAME, true)).toThrow(EnvError);
    expect(() => envFlag(NAME, true)).toThrow(/CF_TEST_SWITCH/);
  });
});

describe("envChoice", () => {
  it("returns the canonical value for either spelling", () => {
    set("nexos");
    expect(envChoice(NAME, AI_PROVIDERS, "anthropic")).toBe("nexos");
    set("Nexos-Gateway");
    expect(envChoice(NAME, AI_PROVIDERS, "anthropic")).toBe("nexos");
    set("anthropic-direct");
    expect(envChoice(NAME, AI_PROVIDERS, "nexos")).toBe("anthropic");
  });

  it("uses the fallback when unset and undefined when none is given", () => {
    expect(envChoice(NAME, AI_PROVIDERS, "nexos")).toBe("nexos");
    expect(envChoice(NAME, AI_PROVIDERS)).toBeUndefined();
  });

  it("lists every accepted spelling in the error", () => {
    set("gemini");
    expect(() => envChoice(NAME, AI_PROVIDERS, "nexos")).toThrow(
      /nexos \| nexos-gateway, anthropic \| anthropic-direct/,
    );
  });

  it("withSuffix builds one long form per value", () => {
    expect(withSuffix(["tooluse", "degraded"], "-mode")).toEqual({
      tooluse: ["tooluse-mode"],
      degraded: ["degraded-mode"],
    });
    set("high-quality");
    expect(envChoice(NAME, IMAGE_QUALITIES, "medium")).toBe("high");
  });

  it("matchChoice is the string-level half, for values not read from the environment", () => {
    expect(matchChoice("bearer-token", AUTH_STYLES)).toBe("bearer");
    expect(matchChoice("x-api-key", AUTH_STYLES)).toBe("api-key");
    expect(matchChoice("basic", AUTH_STYLES)).toBeUndefined();
    expect(matchChoice(undefined, AUTH_STYLES)).toBeUndefined();
  });
});

describe("envNumber", () => {
  it("ignores a trailing unit", () => {
    set("86400-seconds");
    expect(envNumber(NAME)).toBe(86400);
    set("14 snapshots");
    expect(envNumber(NAME)).toBe(14);
    set("3.75usd");
    expect(envNumber(NAME)).toBe(3.75);
    set("15");
    expect(envNumber(NAME)).toBe(15);
  });

  it("is undefined when unset and refuses non-numbers", () => {
    expect(envNumber(NAME)).toBeUndefined();
    set("fortnightly");
    expect(() => envNumber(NAME)).toThrow(EnvError);
  });
});
