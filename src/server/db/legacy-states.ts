import type { CampaignState } from "@/server/workflow/states";

/**
 * The sixteen-state workflow folded into the five steps. Migration
 * 0008_five_step_states is generated from this table by `fiveStepMigrationSql`,
 * and tests/legacy-states.test.ts holds the file to it. Nothing at runtime
 * reads it.
 */
export const LEGACY_STATE_MAP = {
  BRIEF_DRAFT: "DETAILS",
  BRIEF_READY: "DETAILS",
  BRIEF_APPROVED: "VISUALS",
  COPY_IN_PROGRESS: "PREVIEW",
  COPY_CHANGES_REQUESTED: "PREVIEW",
  COPY_APPROVED: "OUTPUT",
  VISUALS_IN_PROGRESS: "OUTPUT",
  VISUALS_REVIEW: "OUTPUT",
  VISUALS_APPROVED: "OUTPUT",
  ASSEMBLY: "OUTPUT",
  QA: "OUTPUT",
  QA_APPROVED: "OUTPUT",
  EXPORTED: "DONE",
} as const satisfies Record<string, CampaignState>;

/** JSON payload keys that hold a state name, per event type. */
const STATE_KEYS_BY_EVENT: Record<string, string[]> = {
  "campaign.transition": ["from", "to"],
  "approval.voided": ["revertedFrom", "revertedTo"],
  "brief.approved_and_copy_started": ["from"],
};

const quote = (s: string) => `'${s}'`;
const legacy = Object.keys(LEGACY_STATE_MAP);
const remap = (column: string) =>
  [
    `CASE ${column}`,
    ...Object.entries(LEGACY_STATE_MAP).map(
      ([from, to]) => `  WHEN ${quote(from)} THEN ${quote(to)}`,
    ),
    `  ELSE ${column}`,
    "END",
  ].join("\n");

export function fiveStepMigrationSql(): string {
  const statements = [
    `UPDATE \`campaigns\` SET \`status\` = ${remap("`status`")};`,
    ...Object.entries(STATE_KEYS_BY_EVENT).flatMap(([type, keys]) =>
      keys.map((key) => {
        const value = `json_extract(\`payload\`, '$.${key}')`;
        return [
          `UPDATE \`events\` SET \`payload\` = json_set(\`payload\`, '$.${key}', ${remap(value)})`,
          `WHERE \`type\` = ${quote(type)} AND ${value} IN (${legacy.map(quote).join(", ")});`,
        ].join("\n");
      }),
    ),
  ];
  return `${statements.join("\n--> statement-breakpoint\n")}\n`;
}
