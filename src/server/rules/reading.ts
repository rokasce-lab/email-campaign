import {
  namingProblems,
  RULE_SECTIONS,
  type NamingRules,
  type RuleOrigin,
  type RuleScope,
  type RuleSection,
  type RulesProposal,
  type TeamRules,
} from "@/lib/rules/team-rules";
import { rulesExtractor } from "./extract";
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
 * What the AI reads from a page, and the template slots read from its table,
 * checked but not saved. Whether the slots fit a product's template depends on
 * who the page is for, so that is checked where the product is chosen.
 */
export async function propose(page: RulePage): Promise<RuleImport> {
  const read = await rulesExtractor()(page);
  if (!read.ok) return { ok: false, error: read.error };
  const p = { ...read.proposal, templateSlots: page.content.type === "html" ? readTemplateSlots(page.content.html) : null };
  if (covers(p).length === 0)
    return { ok: false, noRules: true, error: `"${page.title}" holds none of the rules the app checks: naming, footer blocks, button colours or template slots.` };
  return {
    ok: true,
    title: page.title,
    origin: page.origin,
    proposal: p,
    problems: p.naming ? namingProblems(p.naming) : [],
    costUsdMicros: read.meta.costUsdMicros,
  };
}

/** The sections a page states something for. */
export const covers = (p: RulesProposal): RuleSection[] =>
  RULE_SECTIONS.filter((s) => (s === "footerBlocks" || s === "templateSlots" ? Boolean(p[s]?.length) : p[s] !== null));

export const NO_SET: RulesProposal = { naming: null, footerBlocks: null, buttonColours: null, templateSlots: null };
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

/** Whether saving this section of a reading would change nothing. */
export function sameAsInUse(inUse: RulesProposal, read: RulesProposal, section: RuleSection): boolean {
  const next = section === "naming" && read.naming ? withOptionalFrom(read.naming, inUse.naming) : read[section];
  return ruleContentOf(inUse[section]) === ruleContentOf(next);
}
