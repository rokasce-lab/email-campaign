import { describe, expect, it } from "vitest";
import {
  deriveSendKey,
  deriveUrlKey,
  deriveValueKey,
  isValidKey,
  slugKey,
  uniqueKey,
} from "@/lib/brief-keys";

/**
 * Keys are minted from labels once and never shown. What matters is that
 * every one satisfies the brief schema's pattern, that two labels never
 * collide silently, and that the derivation is stable enough to reason about.
 */
describe("slugKey", () => {
  it("turns a doc heading into a key", () => {
    expect(slugKey("Early renewal #1")).toBe("early_renewal_1");
    expect(slugKey("Reminder 1")).toBe("reminder_1");
    expect(slugKey("Trust & continuous improvement angle")).toBe(
      "trust_continuous_improvement_ang",
    );
  });

  it("strips diacritics and caps the length", () => {
    expect(slugKey("Über Ünïcode")).toBe("uber_unicode");
    const long = slugKey("Peace of Mind / Frictionless Safety Angle");
    expect(long.length).toBeLessThanOrEqual(32);
    expect(isValidKey(long)).toBe(true);
  });

  it("is empty when nothing survives", () => {
    expect(slugKey("###")).toBe("");
  });
});

describe("uniqueKey and the derivers", () => {
  it("falls back when the label yields nothing", () => {
    expect(uniqueKey("", ["a"], "send_2")).toBe("send_2");
  });

  it("suffixes on collision", () => {
    expect(uniqueKey("a", ["a"], "x")).toBe("a_2");
    expect(uniqueKey("a", ["a", "a_2"], "x")).toBe("a_3");
  });

  it("derives send, value and link keys that the schema accepts", () => {
    const send = deriveSendKey("Early renewal #1", []);
    const value = deriveValueKey("Reminder 1", ["main"]);
    const url = deriveUrlKey("Upgrade page", ["url_primary"]);
    for (const k of [send, value, url]) expect(isValidKey(k)).toBe(true);
    expect(send).toBe("early_renewal_1");
    expect(value).toBe("reminder_1");
    expect(url).toBe("url_upgrade_page");
  });

  it("never returns a key already taken", () => {
    expect(deriveValueKey("A", ["a", "b"])).toBe("a_2");
    expect(deriveUrlKey("", ["url_primary", "url_2"])).toBe("url_3");
  });
});
