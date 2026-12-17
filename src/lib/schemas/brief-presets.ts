/**
 * Variant presets — the four ways the real campaigns vary, as data.
 *
 * A preset is an axis plus the rule for which rows split on it. That rule is
 * the whole point: Early Renewal says in prose "subjects, pre-headers and
 * headers without prices; only the body has Main and DP versions", HeyPolo
 * escalates subject and header across reminders but ships one body per angle.
 * Encoded here once, a retention manager ticks a card instead of filling a
 * rows × axes checkbox grid.
 *
 * The rule is applied by `applyRowRules` in lib/brief-builder.ts, which writes
 * the existing `fields[row].axes` overrides — the grid math in the registry is
 * untouched, and the Advanced grid still edits the same storage.
 */
import type { RowKey } from "./field-registry";

export type RowRule =
  | { mode: "all" }
  | { mode: "only"; rows: RowKey[] }
  | { mode: "except"; rows: RowKey[] };

export const PRESET_IDS = ["verticals", "pricing", "angles", "sequence"] as const;
export type PresetId = (typeof PRESET_IDS)[number];
/** What an axis stores: one of the presets, or "custom" for a hand-made axis. */
export type AxisPreset = PresetId | "custom";

export type PresetValue = {
  key: string;
  label: string;
  instruction: string;
  escalationIndex: number | null;
};

export type VariantPreset = {
  id: PresetId;
  label: string;
  summary: string;
  axis: { key: string; label: string };
  values: PresetValue[];
  rows: RowRule;
  /** Which per-value extras the card shows. */
  perValue: { facts: boolean; topic: boolean };
  /** Whether values may be added or removed. */
  variableValues: boolean;
};

export const PRESETS: VariantPreset[] = [
  {
    id: "verticals",
    label: "Verticals A/B",
    summary:
      "Different segments or discounts. Every row is written per vertical, and each vertical can quote its own price.",
    axis: { key: "vertical", label: "Vertical" },
    values: [
      { key: "a", label: "A", instruction: "", escalationIndex: null },
      { key: "b", label: "B", instruction: "", escalationIndex: null },
    ],
    rows: { mode: "all" },
    perValue: { facts: true, topic: false },
    variableValues: true,
  },
  {
    id: "pricing",
    label: "Price shown / DP",
    summary:
      "A priced and a no-price version of the email body only. Subjects, headers and notifications carry no price.",
    axis: { key: "pricing", label: "Pricing" },
    values: [
      {
        key: "main",
        label: "Main",
        instruction: "State starting at $X/month ($X in total).",
        escalationIndex: null,
      },
      {
        key: "dp",
        label: "DP",
        instruction: "No price; say special deal on a 2-year plan.",
        escalationIndex: null,
      },
    ],
    rows: { mode: "only", rows: ["emailBody"] },
    perValue: { facts: false, topic: false },
    variableValues: false,
  },
  {
    id: "angles",
    label: "A/B angles",
    summary:
      "Two genuinely different messages being tested. Every row is written per angle; each angle can carry its own topic and copy on visual.",
    axis: { key: "angle", label: "Angle" },
    values: [
      { key: "a", label: "A", instruction: "", escalationIndex: null },
      { key: "b", label: "B", instruction: "", escalationIndex: null },
    ],
    rows: { mode: "all" },
    perValue: { facts: false, topic: true },
    variableValues: true,
  },
  {
    id: "sequence",
    label: "Main + reminders",
    summary:
      "The same message sent again. Subject, pre-header, header and notifications escalate; the body and copy on visual are written once.",
    axis: { key: "sequence", label: "Sequence" },
    values: [
      { key: "main", label: "Main", instruction: "", escalationIndex: 0 },
      { key: "reminder_1", label: "Reminder 1", instruction: "", escalationIndex: 1 },
      { key: "reminder_2", label: "Reminder 2", instruction: "", escalationIndex: 2 },
    ],
    rows: { mode: "except", rows: ["emailBody", "copyOnVisual"] },
    perValue: { facts: false, topic: false },
    variableValues: true,
  },
];

export const presetById = (id: AxisPreset): VariantPreset | undefined =>
  PRESETS.find((p) => p.id === id);

/** Does this rule let `row` split on the axis? A custom axis admits every row. */
export function ruleAdmits(rule: RowRule | undefined, row: RowKey): boolean {
  if (!rule || rule.mode === "all") return true;
  if (rule.mode === "only") return rule.rows.includes(row);
  return !rule.rows.includes(row);
}
