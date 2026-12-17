import { describe, expect, it } from "vitest";
import {
  availableTransitions,
  findTransition,
  moveOf,
  TRANSITIONS,
  type WorkflowSnapshot,
} from "@/server/workflow/transitions";
import {
  CAMPAIGN_STATES,
  STEPS,
  type CampaignPosition,
  type CampaignState,
} from "@/server/workflow/states";
import type { UserRole } from "@/lib/schemas/types";
import { planMove, planRevert } from "@/server/workflow/moves";

const snap = (over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot => ({
  missing: { details: [], visuals: [], preview: [] },
  contentItems: [],
  unresolvedBlockingComments: 0,
  currentCopyVersionIds: ["cv1"],
  currentBriefVersionIds: ["bv1"],
  ...over,
});

const at = (status: CampaignState, paused = false): CampaignPosition => ({ status, paused });

const approvedItem = { id: "a", label: "Main · Email", status: "approved" as const, hasCopy: true, blockingLint: [] };

/** The move a role may make, with its guard run against `state`. */
const attempt = (
  from: CampaignState,
  to: CampaignState,
  role: UserRole,
  state: WorkflowSnapshot = snap(),
) => {
  const t = findTransition(at(from), to, role);
  if (!t) return { ok: false as const, reason: "no such move for this role" };
  return t.guard ? t.guard(state) : { ok: true as const };
};

describe("the five steps", () => {
  it("walks DETAILS to DONE, each step taken by the role that owns it", () => {
    expect(attempt("DETAILS", "VISUALS", "retention").ok).toBe(true);
    expect(attempt("VISUALS", "PREVIEW", "retention").ok).toBe(true);
    expect(
      attempt("PREVIEW", "COPY_REVIEW", "retention", snap({ contentItems: [approvedItem] })).ok,
    ).toBe(true);
    expect(
      attempt(
        "COPY_REVIEW",
        "OUTPUT",
        "copywriter",
        snap({ contentItems: [approvedItem] }),
      ).ok,
    ).toBe(true);
    expect(attempt("OUTPUT", "DONE", "retention").ok).toBe(true);
  });

  it("puts each step after the one before it in the primary path", () => {
    for (let i = 0; i < STEPS.length - 1; i++)
      expect(TRANSITIONS.some((t) => t.from === STEPS[i] && t.to === STEPS[i + 1])).toBe(true);
  });

  it("only references declared states and has no duplicate edges", () => {
    const seen = new Set<string>();
    for (const t of TRANSITIONS) {
      expect(CAMPAIGN_STATES).toContain(t.from);
      expect(CAMPAIGN_STATES).toContain(t.to);
      const key = `${t.from}->${moveOf(t)}`;
      expect(seen.has(key), `duplicate ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it("offers nothing once done or cancelled", () => {
    expect(availableTransitions(at("DONE"), "admin")).toEqual([]);
    expect(availableTransitions(at("CANCELLED"), "admin")).toEqual([]);
  });
});

describe("who may move the campaign", () => {
  it("keeps the details sign-off with the requester", () => {
    expect(findTransition(at("DETAILS"), "VISUALS", "copywriter")).toBeUndefined();
    expect(findTransition(at("DETAILS"), "VISUALS", "retention")?.signs).toBe("brief");
  });

  it("keeps the copy sign-off with the copywriter", () => {
    expect(findTransition(at("COPY_REVIEW"), "OUTPUT", "retention")).toBeUndefined();
    expect(findTransition(at("COPY_REVIEW"), "OUTPUT", "copywriter")?.signs).toBe("copy");
  });

  it("lets the copywriter or the requester send copy back to preview", () => {
    expect(findTransition(at("COPY_REVIEW"), "PREVIEW", "copywriter")).toBeDefined();
    expect(findTransition(at("COPY_REVIEW"), "PREVIEW", "retention")).toBeDefined();
  });

  it("gives designers and developers no move", () => {
    for (const from of CAMPAIGN_STATES) {
      expect(availableTransitions(at(from), "designer")).toEqual([]);
      expect(availableTransitions(at(from), "developer")).toEqual([]);
    }
  });

  it("lets an admin take every edge", () => {
    for (const t of TRANSITIONS)
      expect(findTransition(at(t.from, t.hold === "resume"), moveOf(t), "admin")).toBeDefined();
  });

  it("offers pause and cancel to the requester, not the copywriter", () => {
    const requester = availableTransitions(at("COPY_REVIEW"), "retention").map(moveOf);
    const copywriter = availableTransitions(at("COPY_REVIEW"), "copywriter").map(moveOf);
    expect(requester).toEqual(expect.arrayContaining(["pause", "CANCELLED"]));
    expect(requester).not.toContain("resume");
    expect(copywriter).not.toContain("pause");
    expect(copywriter).not.toContain("CANCELLED");
  });

  it("offers only resume and cancel while paused, at every step", () => {
    for (const step of STEPS) {
      expect(availableTransitions(at(step, true), "retention").map(moveOf)).toEqual([
        "resume",
        "CANCELLED",
      ]);
      expect(availableTransitions(at(step, true), "copywriter")).toEqual([]);
    }
  });
});

const voidsOn = (from: CampaignState, to: CampaignState, role: UserRole = "retention") =>
  [...(planMove({ at: at(from), move: to, role, snap: snap({ contentItems: [approvedItem] }) })?.voids?.gates ?? [])].sort();

describe("going back voids every sign-off taken at or after the step it goes back to", () => {
  it("voids both sign-offs on the way back to the details", () => {
    expect(voidsOn("VISUALS", "DETAILS")).toEqual(["brief", "copy"]);
  });

  it("voids the copy sign-off on the way back from output", () => {
    expect(voidsOn("OUTPUT", "COPY_REVIEW")).toEqual(["copy"]);
  });

  it("voids nothing on the way forward or on cancel", () => {
    expect(voidsOn("DETAILS", "VISUALS")).toEqual([]);
    expect(voidsOn("OUTPUT", "CANCELLED")).toEqual([]);
  });

  it("voids what a revert to the same step voids", () => {
    expect([...planRevert(at("OUTPUT"), "brief", "A price changed").voids!.gates].sort()).toEqual(voidsOn("OUTPUT", "DETAILS"));
    expect(planRevert(at("OUTPUT"), "copy", "edited").voids!.gates).toEqual(voidsOn("OUTPUT", "COPY_REVIEW"));
  });
});

describe("back to the details from a copy step", () => {
  const COPY_STEPS = ["PREVIEW", "COPY_REVIEW", "OUTPUT"] as const;

  it("is the requester's and an admin's, and voids both sign-offs", () => {
    for (const from of COPY_STEPS)
      for (const role of ["retention", "admin"] as const) {
        const t = findTransition(at(from), "DETAILS", role);
        expect(t?.label, `${role} at ${from}`).toBe("Edit details");
        expect(voidsOn(from, "DETAILS", role)).toEqual(["brief", "copy"]);
        expect(t?.guard).toBeUndefined();
      }
  });

  it("is not the copywriter's, the designer's or the developer's", () => {
    for (const from of COPY_STEPS)
      for (const role of ["copywriter", "designer", "developer"] as const)
        expect(findTransition(at(from), "DETAILS", role), `${role} at ${from}`).toBeUndefined();
  });

  it("is refused while paused", () => {
    for (const from of COPY_STEPS) {
      expect(findTransition(at(from, true), "DETAILS", "retention")).toBeUndefined();
      expect(findTransition(at(from, true), "DETAILS", "admin")).toBeUndefined();
    }
  });
});

describe("guards", () => {
  it("refuses the details sign-off while a required field is empty", () => {
    const result = attempt(
      "DETAILS",
      "VISUALS",
      "retention",
      snap({ missing: { details: ["Sender"], visuals: [], preview: [] } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("Sender");
  });

  it("refuses the move to preview while the visuals miss something, and only that move", () => {
    const missing = { details: [], visuals: ["Email: visual requirement is required"], preview: [] };
    const result = attempt("VISUALS", "PREVIEW", "retention", snap({ missing }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("Email: visual requirement is required");
    expect(attempt("DETAILS", "VISUALS", "retention", snap({ missing })).ok).toBe(true);
  });

  it("refuses the details sign-off before the details are saved", () => {
    expect(
      attempt("DETAILS", "VISUALS", "retention", snap({ currentBriefVersionIds: [] })).ok,
    ).toBe(false);
  });

  it("refuses the copy sign-off with no copy written", () => {
    expect(
      attempt(
        "COPY_REVIEW",
        "OUTPUT",
        "copywriter",
        snap({ contentItems: [approvedItem], currentCopyVersionIds: [] }),
      ).ok,
    ).toBe(false);
  });

  it("accepts an admin standing in for the copywriter", () => {
    expect(
      attempt("COPY_REVIEW", "OUTPUT", "admin", snap({ contentItems: [approvedItem] })).ok,
    ).toBe(true);
  });

  it("lets the copy sign-off approve items still in review, but not past an open comment", () => {
    expect(
      attempt(
        "COPY_REVIEW",
        "OUTPUT",
        "copywriter",
        snap({
          contentItems: [{ ...approvedItem, status: "in_review" }],
        }),
      ).ok,
    ).toBe(true);
    expect(
      attempt(
        "COPY_REVIEW",
        "OUTPUT",
        "copywriter",
        snap({ contentItems: [approvedItem], unresolvedBlockingComments: 1 }),
      ).ok,
    ).toBe(false);
  });

  it("refuses sending to the copywriter with a blocking guardrail failure, naming each item, but not for copy still to be drafted", () => {
    expect(attempt("PREVIEW", "COPY_REVIEW", "retention").ok).toBe(false);
    const result = attempt(
      "PREVIEW",
      "COPY_REVIEW",
      "retention",
      snap({
        contentItems: [
          { ...approvedItem, status: "draft", blockingLint: ['The CTA points at "url_primary", which is not a URL key in the fact sheet.'] },
          { ...approvedItem, id: "b", label: "Reminder 1 · Email", status: "draft", hasCopy: false },
        ],
      }),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'Fix these first: Main · Email: The CTA points at "url_primary", which is not a URL key in the fact sheet.',
      blockers: [
        { itemId: "a", label: "Main · Email", problems: ['The CTA points at "url_primary", which is not a URL key in the fact sheet.'] },
      ],
    });
    expect(
      attempt("PREVIEW", "COPY_REVIEW", "retention", snap({ contentItems: [{ ...approvedItem, status: "draft", hasCopy: false }] })).ok,
    ).toBe(true);
  });

  it("refuses the copy sign-off while any item has no copy, even one marked approved", () => {
    const result = attempt(
      "COPY_REVIEW",
      "OUTPUT",
      "copywriter",
      snap({ contentItems: [approvedItem, { ...approvedItem, id: "b", label: "Reminder 1 · Email", hasCopy: false }] }),
    );
    expect(result).toEqual({
      ok: false,
      reason: "Fix these first: Reminder 1 · Email has no copy yet.",
      blockers: [{ itemId: "b", label: "Reminder 1 · Email", problems: ["No copy yet."] }],
    });
  });

  it("says plainly that nothing is built when the campaign has no email ticked", () => {
    const reason = "Every other channel is written from the email of its send; this campaign has no Email ticked.";
    const result = attempt(
      "PREVIEW",
      "COPY_REVIEW",
      "retention",
      snap({ missing: { details: [], visuals: [], preview: [reason] } }),
    );
    expect(result).toEqual({ ok: false, reason });
  });

  it("asks for a comment before copy goes back to preview", () => {
    expect(attempt("COPY_REVIEW", "PREVIEW", "copywriter").ok).toBe(false);
    expect(
      attempt("COPY_REVIEW", "PREVIEW", "copywriter", snap({ unresolvedBlockingComments: 1 })).ok,
    ).toBe(true);
  });
});
