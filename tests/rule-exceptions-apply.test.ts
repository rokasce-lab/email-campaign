import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { applyExceptions, fieldText, type ActiveException } from "@/server/guardrails/exceptions";
import { copyPayload } from "@/lib/schemas/copy";
import { BANNED, goodCopy } from "./exception-campaign";

/** How a campaign's overrides, dismissals and skips change the findings on one item's copy. */
describe("applying overrides and skips", () => {
  const payload = copyPayload.parse(goodCopy({ paragraph: BANNED }));
  const finding = { rule: "banned_phrase", level: "fail" as const, detail: "No.", fieldPath: "body.paragraphs.0", span: "guaranteed" };
  const exception = (over: Partial<ActiveException>): ActiveException => ({
    id: "x1",
    kind: "override",
    rule: "banned_phrase",
    contentItemId: "item-1",
    fieldPath: "body.paragraphs.0",
    fieldHash: createHash("sha256").update(fieldText(payload, "body.paragraphs.0")).digest("hex"),
    reason: "Legal approved it.",
    byName: "Anna",
    createdAt: new Date("2026-12-17T10:00:00Z"),
    ...over,
  });

  it("leaves the findings alone when nothing is set aside", () => {
    const findings = [finding];
    expect(applyExceptions(findings, [], { contentItemId: "item-1", payload })).toBe(findings);
  });

  it("turns an overridden failure into a warning that names who and why", () => {
    expect(applyExceptions([finding], [exception({})], { contentItemId: "item-1", payload })).toEqual([
      { ...finding, level: "warn", override: { id: "x1", by: "Anna", reason: "Legal approved it.", at: "2026-12-17T10:00:00.000Z" } },
    ]);
  });

  it("applies an override only to its own item, rule and field", () => {
    for (const other of [{ contentItemId: "item-2" }, { rule: "spam_lexicon" }, { fieldPath: "body.paragraphs.1" }])
      expect(applyExceptions([finding], [exception(other)], { contentItemId: "item-1", payload })).toEqual([finding]);
  });

  it("stops applying once the field's words change, and not when only who edited it changes", () => {
    const edited = copyPayload.parse(goodCopy({ paragraph: `${BANNED} Really.` }));
    expect(applyExceptions([finding], [exception({})], { contentItemId: "item-1", payload: edited })).toEqual([finding]);
    const relocked = structuredClone(payload);
    if (relocked.channel !== "email") throw new Error("fixture changed");
    Object.assign(relocked.body.paragraphs[0], { locked: true, lastEditedBy: "someone", status: "approved" });
    expect(applyExceptions([finding], [exception({})], { contentItemId: "item-1", payload: relocked })[0].level).toBe("warn");
  });

  it("marks a dismissed warning, on its own item, rule and field, only while the field's words are unchanged", () => {
    const warning = { ...finding, level: "warn" as const };
    const dismissal = exception({ kind: "dismiss", reason: "" });
    expect(applyExceptions([warning], [dismissal], { contentItemId: "item-1", payload })).toEqual([
      { ...warning, dismissed: { id: "x1", by: "Anna", reason: "", at: "2026-12-17T10:00:00.000Z" } },
    ]);
    expect(applyExceptions([warning], [dismissal], { contentItemId: "item-2", payload })).toEqual([warning]);
    const edited = copyPayload.parse(goodCopy({ paragraph: `${BANNED} Really.` }));
    expect(applyExceptions([warning], [dismissal], { contentItemId: "item-1", payload: edited })).toEqual([warning]);
  });

  it("does not let a dismissal through a blocking finding, nor an override mark a warning", () => {
    expect(applyExceptions([finding], [exception({ kind: "dismiss" })], { contentItemId: "item-1", payload })).toEqual([finding]);
    const warning = { ...finding, level: "warn" as const };
    expect(applyExceptions([warning], [exception({})], { contentItemId: "item-1", payload })).toEqual([warning]);
  });

  it("drops a skipped rule's findings on every item, warnings included", () => {
    const warning = { rule: "spam_lexicon", level: "warn" as const, detail: "Spammy.", fieldPath: "header" };
    const skip = exception({ kind: "skip", rule: "spam_lexicon", contentItemId: null, fieldPath: null, fieldHash: null });
    expect(applyExceptions([finding, warning], [skip], { contentItemId: "item-9", payload })).toEqual([finding]);
  });
});

