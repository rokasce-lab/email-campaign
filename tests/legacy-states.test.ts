import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fiveStepMigrationSql, LEGACY_STATE_MAP } from "@/server/db/legacy-states";
import { CAMPAIGN_STATES } from "@/server/workflow/states";

const OLD_STATES = [
  "BRIEF_DRAFT",
  "BRIEF_READY",
  "BRIEF_APPROVED",
  "COPY_IN_PROGRESS",
  "COPY_REVIEW",
  "COPY_CHANGES_REQUESTED",
  "COPY_APPROVED",
  "VISUALS_IN_PROGRESS",
  "VISUALS_REVIEW",
  "VISUALS_APPROVED",
  "ASSEMBLY",
  "QA",
  "QA_APPROVED",
  "EXPORTED",
  // PAUSED is not here: 0010_pause_flag puts each paused campaign back on its step.
  "CANCELLED",
];

describe("five-step migration", () => {
  it("lands every old state on a state the machine knows", () => {
    const map: Record<string, string> = LEGACY_STATE_MAP;
    for (const old of OLD_STATES) {
      const next = map[old] ?? old;
      expect(CAMPAIGN_STATES, `${old} -> ${next}`).toContain(next);
    }
  });

  it("is the SQL the map generates", () => {
    const file = readFileSync("drizzle/0008_five_step_states.sql", "utf8");
    expect(file).toBe(fiveStepMigrationSql());
  });
});
