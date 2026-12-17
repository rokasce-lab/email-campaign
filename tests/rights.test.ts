import { describe, expect, it } from "vitest";
import {
  COPY_GENERATION_STATES,
  can,
  closedFor,
  refusal,
  copyRightsFor,
  generationClosed,
  pausedFor,
  requireRight,
  visualsFormNote,
} from "@/server/workflow/rights";
import { CAMPAIGN_STATES, type CampaignState } from "@/server/workflow/states";
import { ROLES } from "@/lib/roles";
import type { UserRole } from "@/lib/schemas/types";

type Right = "edit" | "comment" | "generate" | "approveItems";

/** The mind map, written out per step and role independently of the module's own shape. */
const MIND_MAP: Record<string, Partial<Record<UserRole, Right[]>>> = {
  PREVIEW: {
    retention: ["edit", "comment", "generate"],
    copywriter: ["comment"],
    admin: ["edit", "comment", "generate", "approveItems"],
  },
  COPY_REVIEW: {
    retention: ["comment"],
    copywriter: ["edit", "comment", "generate", "approveItems"],
    admin: ["edit", "comment", "generate", "approveItems"],
  },
};

const RIGHTS: Right[] = ["edit", "comment", "generate", "approveItems"];

const at = (status: CampaignState, paused = false) => ({ status, paused });

describe("copy rights across the five steps", () => {
  for (const state of CAMPAIGN_STATES)
    for (const role of ROLES) {
      const granted = MIND_MAP[state]?.[role] ?? [];
      it(`${role} at ${state} holds exactly: ${granted.join(", ") || "nothing"}`, () => {
        const rights = copyRightsFor(at(state), role);
        for (const right of RIGHTS)
          expect(rights[right], right).toBe(granted.includes(right));
      });
    }

  it("lets the copywriter edit at COPY_REVIEW", () => {
    expect(copyRightsFor(at("COPY_REVIEW"), "copywriter").edit).toBe(true);
  });

  it("lets the requester write their own lines at PREVIEW, but not approve them", () => {
    expect(copyRightsFor(at("PREVIEW"), "retention").edit).toBe(true);
    expect(copyRightsFor(at("PREVIEW"), "retention").approveItems).toBe(false);
  });

  it("lets nobody edit at OUTPUT, admin included", () => {
    for (const role of ROLES) expect(copyRightsFor(at("OUTPUT"), role).edit).toBe(false);
  });

  it("grants nothing to a missing user or a missing campaign", () => {
    expect(copyRightsFor(at("PREVIEW"), undefined)).toEqual(copyRightsFor(at("OUTPUT"), "designer"));
    expect(copyRightsFor(undefined, "admin").edit).toBe(false);
  });

  it("grants nothing while the campaign is paused, admin included", () => {
    for (const role of ROLES)
      for (const right of RIGHTS) expect(copyRightsFor(at("COPY_REVIEW", true), role)[right]).toBe(false);
  });

  it("opens AI drafting at Preview and Copywriter review only", () => {
    expect(COPY_GENERATION_STATES).toEqual(["PREVIEW", "COPY_REVIEW"]);
  });
});

describe("a refused call", () => {
  it("names who can do it at this step, admin included", () => {
    expect(() => requireRight(at("PREVIEW"), "copywriter", "edit")).toThrow(
      "At Preview, only the requester and an admin can edit the copy.",
    );
  });

  it("names the copywriter for editing at Copywriter review", () => {
    expect(refusal(at("COPY_REVIEW"), "edit")).toBe(
      "At Copywriter review, only the copywriter and an admin can edit the copy.",
    );
  });

  it("names both roles where two can comment", () => {
    expect(refusal(at("PREVIEW"), "comment")).toBe(
      "At Preview, only the requester, the copywriter and an admin can comment on the copy.",
    );
  });

  it("points at reopening when the copy is read only at Output", () => {
    expect(refusal(at("OUTPUT"), "edit")).toMatch(/Reopen the copy/);
  });

  it("says the campaign is paused rather than naming who could act", () => {
    expect(refusal(at("COPY_REVIEW", true), "edit")).toMatch(/paused/);
  });

  it("closes AI drafting while paused and outside the copy steps", () => {
    expect(generationClosed(at("PREVIEW"))).toBeNull();
    expect(generationClosed(at("PREVIEW", true))).toMatch(/paused/);
    expect(generationClosed(at("OUTPUT"))).toMatch(/It is at Output/);
  });

  it("does not throw for a role that holds the right", () => {
    expect(() => requireRight(at("COPY_REVIEW"), "copywriter", "approveItems")).not.toThrow();
  });
});

describe("the step forms, comments and visuals", () => {
  const ALL = [
    "details",
    "visuals",
    "edit",
    "comment",
    "generate",
    "approveItems",
    "annotate",
    "uploadAssets",
    "approveAssets",
    "references",
  ] as const;

  it("lets the requester and an admin save the details at Campaign details only", () => {
    for (const state of CAMPAIGN_STATES)
      for (const role of ROLES)
        expect(can(at(state), role, "details"), `${role} at ${state}`).toBe(
          state === "DETAILS" && (role === "retention" || role === "admin"),
        );
  });

  it("lets the requester and an admin save the visuals at Visuals only", () => {
    for (const state of CAMPAIGN_STATES)
      for (const role of ROLES)
        expect(can(at(state), role, "visuals"), `${role} at ${state}`).toBe(
          state === "VISUALS" && (role === "retention" || role === "admin"),
        );
  });

  it("keeps who handles images as it was, at every step before the campaign ends", () => {
    const holders = (right: (typeof ALL)[number]) => ROLES.filter((r) => can(at("OUTPUT"), r, right));
    expect(holders("uploadAssets")).toEqual(["retention", "designer", "developer", "admin"]);
    expect(holders("approveAssets")).toEqual(["retention", "designer", "admin"]);
    expect(holders("references")).toEqual(["retention", "copywriter", "designer", "admin"]);
    for (const state of ["DETAILS", "VISUALS", "PREVIEW", "COPY_REVIEW"] as const)
      expect(ROLES.filter((r) => can(at(state), r, "approveAssets"))).toEqual(holders("approveAssets"));
    for (const state of ["DONE", "CANCELLED"] as const)
      for (const right of ALL) expect(ROLES.some((r) => can(at(state), r, right)), `${right} at ${state}`).toBe(false);
  });

  it("grants nothing at all while paused, at any step, admin included", () => {
    for (const state of CAMPAIGN_STATES)
      for (const role of ROLES)
        for (const right of ALL) expect(can(at(state, true), role, right), `${role} ${right} at ${state}`).toBe(false);
  });

  it("closes image generation while paused or once the campaign ends, whoever asks", () => {
    expect(closedFor(at("VISUALS"), "approveAssets")).toBeNull();
    expect(closedFor(at("VISUALS", true), "approveAssets")).toBe(
      "The campaign is paused. Resume it to approve, generate or remove images.",
    );
    expect(closedFor(at("DONE"), "approveAssets")).toMatch(/done; nothing on it changes/);
  });

  it("explains a refused details or visuals save by where the campaign is", () => {
    expect(refusal(at("VISUALS"), "details")).toMatch(/Edit details/);
    expect(refusal(at("DETAILS", true), "details")).toBe(
      "The campaign is paused. Resume it to change the campaign details.",
    );
    expect(refusal(at("DETAILS"), "visuals")).toBe("The visuals open once the details are confirmed with “Continue to visuals”.");
    expect(refusal(at("VISUALS"), "visuals")).toBe("At Visuals, only the requester and an admin can change the Step 2 answers.");
  });
});

describe("a refusal read by someone without the move", () => {
  const ALL = [
    "details", "visuals", "edit", "comment", "generate", "approveItems",
    "annotate", "uploadAssets", "approveAssets", "references",
  ] as const;

  it("never tells a role to press a move only the requester and an admin hold", () => {
    for (const status of CAMPAIGN_STATES)
      for (const paused of [false, true])
        for (const role of ["copywriter", "designer", "developer"] as const)
          for (const right of ALL) {
            const text = refusal(at(status, paused), right, role);
            expect(text).not.toMatch(/Resume it to|open More|press “|^Use “|\. Use “/);
          }
  });

  it("tells the requester and an admin which move to use", () => {
    expect(refusal(at("VISUALS"), "details", "retention")).toMatch(/open More in the header and press “Edit details”/);
    expect(refusal(at("OUTPUT"), "edit", "admin")).toMatch(/Use “Reopen the copy”/);
    expect(refusal(at("COPY_REVIEW", true), "edit", "retention")).toBe("The campaign is paused. Resume it to edit the copy.");
  });

  it("sends everyone else to the requester", () => {
    expect(refusal(at("VISUALS"), "details", "designer")).toMatch(/Ask the requester to reopen them with “Edit details”/);
    expect(refusal(at("OUTPUT"), "edit", "copywriter")).toMatch(/Ask the requester to use “Reopen the copy”/);
    expect(pausedFor("sign off the copy", "copywriter")).toBe(
      "The campaign is paused. Ask the requester or an admin to resume it before you sign off the copy.",
    );
  });
});

describe("the note over the Step 2 form", () => {
  it("says what the viewer can still do with the images below it", () => {
    const note = visualsFormNote(at("VISUALS"), "designer");
    expect(note).toMatch(/only the requester and an admin can change the Step 2 answers/);
    expect(note).toMatch(/upload images/);
    expect(note).toMatch(/add or remove reference images/);
  });

  it("names no image action for a role with none", () => {
    expect(visualsFormNote(at("VISUALS"), "copywriter")).toMatch(/reference images/);
    expect(visualsFormNote(at("DONE"), "designer")).not.toMatch(/You can still/);
  });

  it("offers no image action while paused", () => {
    expect(visualsFormNote(at("VISUALS", true), "designer")).not.toMatch(/You can still/);
  });
});
