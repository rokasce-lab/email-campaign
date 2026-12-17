import { describe, expect, it } from "vitest";
import { planMove, planRevert, TransitionError } from "@/server/workflow/moves";
import { exportable, type CampaignPosition, type CampaignState } from "@/server/workflow/states";
import type { WorkflowSnapshot } from "@/server/workflow/transitions";

const snap = (over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot => ({
  missing: { details: [], visuals: [], preview: [] },
  contentItems: [{ id: "a", label: "Main · Email", status: "approved", hasCopy: true, blockingLint: [] }],
  unresolvedBlockingComments: 0,
  currentCopyVersionIds: ["cv1", "cv2"],
  currentBriefVersionIds: ["bv3"],
  ...over,
});

const at = (status: CampaignState, paused = false): CampaignPosition => ({ status, paused });

describe("a paused campaign cannot skip a voided sign-off", () => {
  it("pauses at Output, falls back to the details when they change, and resumes there", () => {
    const paused = planMove({ at: at("OUTPUT"), move: "pause", role: "retention", snap: snap() });
    expect(paused?.to).toEqual(at("OUTPUT", true));

    const reverted = planRevert(paused!.to, "brief", "A price changed");
    expect(reverted.to).toEqual(at("DETAILS", true));
    expect(reverted.voids).toMatchObject({
      gates: ["brief", "copy"],
      revert: { revertedFrom: "OUTPUT", revertedTo: "DETAILS" },
    });

    const resumed = planMove({ at: reverted.to, move: "resume", role: "retention", snap: snap() });
    expect(resumed?.to).toEqual(at("DETAILS"));
    expect(exportable(resumed!.to)).toBe(false);
  });

  it("refuses every step move while paused, and the export with it", () => {
    expect(() =>
      planMove({ at: at("OUTPUT", true), move: "DONE", role: "retention", snap: snap() }),
    ).toThrow(TransitionError);
    expect(exportable(at("OUTPUT", true))).toBe(false);
    expect(exportable(at("OUTPUT"))).toBe(true);
  });

  it("lets a paused campaign be cancelled, and clears the hold", () => {
    const plan = planMove({ at: at("PREVIEW", true), move: "CANCELLED", role: "admin", snap: snap() });
    expect(plan?.to).toEqual(at("CANCELLED"));
  });
});

describe("planMove", () => {
  it("records the actor's sign-off against the versions on the table", () => {
    const plan = planMove({
      at: at("COPY_REVIEW"),
      move: "OUTPUT",
      role: "copywriter",
      snap: snap(),
      note: "Voice checked.",
    });
    expect(plan?.sign).toEqual({ gate: "copy", targetVersionIds: ["cv1", "cv2"], note: "Voice checked." });
    expect(plan?.event).toEqual({
      type: "campaign.transition",
      payload: { from: "COPY_REVIEW", to: "OUTPUT", note: "Voice checked." },
    });
  });

  it("voids the sign-off it passes on the way back", () => {
    const plan = planMove({ at: at("OUTPUT"), move: "COPY_REVIEW", role: "retention", snap: snap() });
    expect(plan?.voids).toEqual({ gates: ["copy"], reason: "Reopen the copy", revert: null, reopenApprovedItems: false });
    expect(plan?.sign).toBeNull();
  });

  it("builds the copy grid on the way into Preview", () => {
    expect(planMove({ at: at("VISUALS"), move: "PREVIEW", role: "retention", snap: snap() })?.syncItems).toBe(true);
    expect(planMove({ at: at("OUTPUT"), move: "DONE", role: "retention", snap: snap() })?.syncItems).toBe(false);
  });

  it("writes nothing for a move to where the campaign already is", () => {
    expect(planMove({ at: at("VISUALS"), move: "VISUALS", role: "retention", snap: snap() })).toBeNull();
    expect(planMove({ at: at("VISUALS", true), move: "pause", role: "retention", snap: snap() })).toBeNull();
    expect(planMove({ at: at("VISUALS"), move: "resume", role: "retention", snap: snap() })).toBeNull();
  });

  it("refuses with the guard's reason, and a role without the edge by name", () => {
    expect(() =>
      planMove({ at: at("DETAILS"), move: "VISUALS", role: "retention", snap: snap({ missing: { details: ["Sender"], visuals: [], preview: [] } }) }),
    ).toThrow(/Sender/);
    expect(() =>
      planMove({ at: at("OUTPUT", true), move: "resume", role: "copywriter", snap: snap() }),
    ).toThrow("A copywriter cannot resume this campaign.");
  });
});

describe("reopening approved copy", () => {
  it("sends approved items back to review when the details sign-off goes, not when only the copy one does", () => {
    const back = planMove({ at: at("OUTPUT"), move: "DETAILS", role: "retention", snap: snap() });
    expect(back?.to).toEqual(at("DETAILS"));
    expect(back?.voids?.reopenApprovedItems).toBe(true);
    expect(planRevert(at("COPY_REVIEW"), "brief", "A price changed").voids?.reopenApprovedItems).toBe(true);

    expect(planMove({ at: at("OUTPUT"), move: "COPY_REVIEW", role: "retention", snap: snap() })?.voids?.reopenApprovedItems).toBe(false);
    expect(planRevert(at("OUTPUT"), "copy", "edited").voids?.reopenApprovedItems).toBe(false);
  });
});

describe("planRevert", () => {
  it("only drags backwards", () => {
    expect(planRevert(at("COPY_REVIEW"), "copy", "edited").to).toEqual(at("COPY_REVIEW"));
    expect(planRevert(at("COPY_REVIEW"), "copy", "edited").voids?.revert).toBeNull();
    expect(planRevert(at("OUTPUT"), "copy", "edited").to).toEqual(at("COPY_REVIEW"));
    expect(planRevert(at("DETAILS"), "brief", "saved").to).toEqual(at("DETAILS"));
  });
});
