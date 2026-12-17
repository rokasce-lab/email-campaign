import { describe, expect, it } from "vitest";
import { verifyLockedFields } from "@/server/ai/lock-and-verify";
import {
  ladderFrom,
  OUTPUT_MODES,
  remember,
  worthTrying,
  type LadderMemory,
} from "@/server/ai/anthropic-ladder";
import type { CopyPayload } from "@/lib/schemas/copy";
import { cellKey } from "@/lib/schemas/variant-key";
import { heypoloEmail } from "./fixtures";

/**
 * These tests guard the promise the tool makes to copywriters: a regeneration
 * can never silently overwrite an edit. The AI path is off by default, but this
 * check has to be correct before it is ever switched on.
 *
 * Verification runs on the RESOLVED cell map rather than the raw response,
 * because locks live on storage paths and the wire format has no provenance
 * leaves to compare — derivation has to have happened first.
 */
const CELL = cellKey("t1", "vertical=a", "email");

const resolved = (subjectText: string): Map<string, CopyPayload> => {
  const payload = heypoloEmail();
  if (payload.channel !== "email") throw new Error("fixture changed");
  payload.subjectOptions[0].text = subjectText;
  return new Map([[CELL, payload]]);
};

const LOCK_PATH = `${CELL}.subjectOptions.0`;

describe("lock and verify", () => {
  it("passes when locked fields come back byte-identical", () => {
    const result = verifyLockedFields(resolved("Human written subject"), [
      { path: LOCK_PATH, text: "Human written subject" },
    ]);
    expect(result.ok).toBe(true);
  });

  it("rejects the whole generation when a locked field was rewritten", () => {
    const result = verifyLockedFields(resolved("Model rewrote this"), [
      { path: LOCK_PATH, text: "Human written subject" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.violations).toHaveLength(1);
      expect(result.violations[0].expected).toBe("Human written subject");
      expect(result.violations[0].got).toBe("Model rewrote this");
    }
  });

  it("treats a dropped locked field as a violation, not a pass", () => {
    const result = verifyLockedFields(resolved("anything"), [
      { path: `${CELL}.nonexistent.field`, text: "Human text" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.violations[0].got).toBe("(missing)");
  });

  it("catches a whitespace-only change", () => {
    const result = verifyLockedFields(resolved("Human written subject "), [
      { path: LOCK_PATH, text: "Human written subject" },
    ]);
    expect(result.ok).toBe(false);
  });

  it("is a no-op when nothing is locked", () => {
    expect(verifyLockedFields(resolved("anything"), []).ok).toBe(true);
  });
});

/**
 * The output ladder's memory.
 *
 * The driver walks a list of ways to get a schema-valid package and remembers
 * what worked. Two rules earn tests because getting either wrong silently
 * downgrades every later generation, and no live run would notice: a pin must
 * not remove the fallbacks below it, and one bad call must not condemn a rung
 * that has worked.
 */
describe("output ladder", () => {
  it("treats a pin as a starting rung, keeping the ones below", () => {
    expect(ladderFrom(undefined)).toEqual(OUTPUT_MODES);
    expect(ladderFrom("tooluse")).toEqual([
      "tooluse",
      "tooluse-auto",
      "degraded",
    ]);
    expect(ladderFrom("degraded")).toEqual(["degraded"]);
  });

  it("keeps trying a rung that has never worked until it is clearly dead", () => {
    const seen: LadderMemory = new Map();

    // One decline is noise — a model can return an off-schema package once.
    remember(seen, "structured", "failed");
    expect(worthTrying(OUTPUT_MODES, seen)).toContain("structured");

    // A second says the endpoint does not forward it. Stop paying for it.
    remember(seen, "structured", "failed");
    expect(worthTrying(OUTPUT_MODES, seen)).not.toContain("structured");
    expect(worthTrying(OUTPUT_MODES, seen)[0]).toBe("tooluse");
  });

  it("never condemns a rung that has worked, however it fails later", () => {
    const seen: LadderMemory = new Map();
    remember(seen, "tooluse", "worked");

    // This is the case that stranded the process on `degraded`: a rung that
    // was working, then missed the schema twice, used to be skipped for the
    // life of the process and every generation ran on the weakest rung.
    remember(seen, "tooluse", "failed");
    remember(seen, "tooluse", "failed");
    remember(seen, "tooluse", "failed");

    expect(worthTrying(OUTPUT_MODES, seen)).toContain("tooluse");
  });
});
