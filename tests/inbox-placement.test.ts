import { describe, expect, it } from "vitest";
import { alreadyAccepted, countRefusal, MAX_TEST_EMAILS, tally } from "@/lib/inbox-placement";
import { describeEvent } from "@/lib/event-labels";

const msg = (subject: string, preheader: string, state: "accepted" | "failed" | "unknown", placement = "not_checked") =>
  ({ subject, preheader, state, placement }) as const;

describe("tally", () => {
  it("counts each placement per subject and per subject and preheader, with failed ones apart", () => {
    const { bySubject, byPair } = tally([
      msg("A", "p1", "accepted", "primary"),
      msg("A", "p2", "accepted", "spam"),
      msg("A", "p2", "unknown", "promotions"),
      msg("A", "p1", "failed"),
      msg("B", "p1", "accepted"),
    ] as never);
    expect(bySubject).toEqual([
      { subject: "A", preheader: null, failed: 1, counts: { not_checked: 0, primary: 1, promotions: 1, spam: 1, not_received: 0 } },
      { subject: "B", preheader: null, failed: 0, counts: { not_checked: 1, primary: 0, promotions: 0, spam: 0, not_received: 0 } },
    ]);
    expect(byPair.map((r) => [r.subject, r.preheader, r.failed, r.counts.spam + r.counts.promotions + r.counts.primary])).toEqual([
      ["A", "p1", 1, 1],
      ["A", "p2", 0, 2],
      ["B", "p1", 0, 0],
    ]);
  });
});

describe("the limit", () => {
  it("allows 1 to 60 emails", () => {
    expect(MAX_TEST_EMAILS).toBe(60);
    expect(countRefusal(0)).toContain("at least one");
    expect(countRefusal(1)).toBeNull();
    expect(countRefusal(60)).toBeNull();
    expect(countRefusal(61)).toContain("61 emails");
  });
});

describe("alreadyAccepted", () => {
  it("counts each accepted subject, preheader and inbox once, among the picked ones", () => {
    const earlier = [
      { subject: "A", preheader: "p", externalId: "x", state: "accepted" as const },
      { subject: "A", preheader: "p", externalId: "x", state: "accepted" as const },
      { subject: "A", preheader: "p", externalId: "y", state: "failed" as const },
      { subject: "B", preheader: "p", externalId: "x", state: "accepted" as const },
    ];
    expect(alreadyAccepted(earlier, { subjects: ["A"], preheaders: ["p"], externalIds: ["x", "y"] })).toBe(1);
  });
});

describe("the activity sentences", () => {
  it("say accepted by Braze, never delivered", () => {
    const line = describeEvent("braze.test_send_finished", { email: "Main", accepted: 3, failed: 1, unknown: 0 }, null);
    expect(line).toBe("The inbox test of Main finished: 3 accepted by Braze, 1 failed, 0 unknown");
    expect(line).not.toMatch(/deliver/i);
    expect(describeEvent("braze.test_placement_recorded", { email: "Main", inbox: "Gmail", placement: "spam" }, "Ana")).toBe(
      "Ana recorded a test of Main in Gmail: Spam",
    );
  });
});
