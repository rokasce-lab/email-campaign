import {
  namingProblems,
  RULE_SECTIONS,
  sectionCleared,
  sectionHeld,
  type NamingRules,
  type RuleOrigin,
  type RuleScope,
  type RuleSection,
  type RulesProposal,
  type TeamRules,
} from "@/lib/rules/team-rules";
import { NO_TABLES, readCheckTables } from "./check-tables";
import { rulesExtractor } from "./extract";
import { NO_GUIDANCE, readGuidance } from "./guidance";
import type { RulePage } from "./sources";
import { readTemplateSlots } from "./template-slots";

export type RuleImport =
  | {
      ok: true;
      title: string;
      origin: RuleOrigin;
      proposal: RulesProposal;
      /** Reasons the proposal cannot be saved, such as rules that refuse the page's own examples. */
      problems: string[];
      costUsdMicros: number | null;
    }
  | { ok: false; error: string; noRules?: true };

/**
 * What the AI, and for a Confluence page the page's own headings and tables,
 * give, checked but not saved. Whether the template slots fit a product's
 * template depends on who the page is for, so that is checked where the
 * product is chosen.
 */
export async function propose(page: RulePage): Promise<RuleImport> {
  const read = await rulesExtractor()(page);
  if (!read.ok) return { ok: false, error: read.error };
  const guidance = page.content.type === "html" ? readGuidance(page.content.html) : NO_GUIDANCE;
  const tables = page.content.type === "html" ? readCheckTables(page.content.html) : NO_TABLES;
  const templateSlots = page.content.type === "html" ? readTemplateSlots(page.content.html) : null;
  const p: RulesProposal = { ...NO_SET, ...read.proposal, ...guidance.found, templateSlots, ...tables.found };
  // A page whose only examples or checks are all refused has something to fix, not nothing to read.
  if (covers(p).length === 0 && clears(p).length === 0 && guidance.problems.length === 0 && tables.problems.length === 0)
    return {
      ok: false,
      noRules: true,
      error: `"${page.title}" holds none of the rules the app reads: naming, footer blocks, button colours, copy voice, visual guidance, examples, template slots, phrase lists, allowed links, checks or limits.`,
    };
  return {
    ok: true,
    title: page.title,
    origin: page.origin,
    proposal: p,
    problems: [...(p.naming ? namingProblems(p.naming) : []), ...guidance.problems.map((g) => g.text), ...tables.problems.map((t) => t.text)],
    costUsdMicros: read.meta.costUsdMicros,
  };
}

/** The sections a page states something for. */
export const covers = (p: RulesProposal): RuleSection[] => RULE_SECTIONS.filter((s) => sectionHeld(p, s));

/** The sections a page clears, with a table left with only its first row. */
export const clears = (p: RulesProposal): RuleSection[] => RULE_SECTIONS.filter((s) => sectionCleared(p, s));

export const NO_SET: RulesProposal = {
  naming: null,
  footerBlocks: null,
  buttonColours: null,
  voice: null,
  visualGuidance: null,
  examples: null,
  templateSlots: null,
  bannedPhrases: null,
  warningPhrases: null,
  allowedLinks: null,
  disclaimerWording: null,
  checks: null,
  limits: null,
};
export const setOf = (rules: TeamRules, scope: RuleScope): RulesProposal => (scope === "all" ? rules.all : (rules.products[scope] ?? NO_SET));

/** A value in a stable key order, for comparing rules. */
export function ruleContentOf(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v;
  return JSON.stringify(sorted(value ?? null));
}

/**
 * Which naming parts may be left out is chosen in the app, not on the page
 * (Admin → Rules). A page read again keeps those choices, by part label.
 */
export function withOptionalFrom(naming: NamingRules, chosen: NamingRules | null): NamingRules {
  if (!chosen) return naming;
  const optional = new Map(chosen.parts.map((p) => [p.label, p.optional]));
  return { ...naming, parts: naming.parts.map((p) => ({ ...p, optional: optional.get(p.label) ?? p.optional })) };
}

/** Whether saving this section of a reading would change nothing; a cleared section is the same as one nothing is saved for. */
export function sameAsInUse(inUse: RulesProposal, read: RulesProposal, section: RuleSection): boolean {
  if (sectionCleared(read, section)) return !sectionHeld(inUse, section);
  const next = section === "naming" && read.naming ? withOptionalFrom(read.naming, inUse.naming) : read[section];
  return ruleContentOf(inUse[section]) === ruleContentOf(next);
}
