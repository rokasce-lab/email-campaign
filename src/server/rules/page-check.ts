import { isReadHeading, NOT_READ, topicOf, type NotReadId } from "@/lib/rules/page-guide";
import { RULE_SECTIONS, rulesFor, scopeFromTitle, scopeLabel, slotKitsFor, templateSlotProblems, type Product, type RuleOrigin, type RuleSection, type RulesProposal, type TeamRules } from "@/lib/rules/team-rules";
import { pageGaps, pageSections, type PageGap } from "./outline";
import { covers, NO_SET, sameAsInUse, setOf } from "./reading";

/**
 * One rule section on one page. "waiting" was read but is not what campaigns
 * use until an admin saves it; "absent" carries what they use meanwhile.
 */
export type RuleCheck =
  | { section: RuleSection; state: "inUse" | "waiting"; missing: string | null }
  | { section: RuleSection; state: "blocked"; problems: string[] }
  | { section: RuleSection; state: "absent"; instead: string };

export type PageReport = {
  title: string;
  /** Whose campaigns the page is for; null when its title names a product the app does not have. */
  appliesTo: string | null;
  /** What to show for each section: the saved rule when it is in use, which keeps choices made in Settings, or else what was read. */
  shown: RulesProposal;
  rules: RuleCheck[];
  gaps: PageGap[];
  notRead: { id: NotReadId; headings: string[] }[];
};

export function pageReport(
  page: { title: string; html: string; origin: RuleOrigin },
  reading: { proposal: RulesProposal; problems: string[] },
  current: TeamRules,
  products: Product[],
): PageReport {
  const scope = scopeFromTitle(page.title, products);
  const own = scope ? setOf(current, scope) : NO_SET;
  const present = covers(reading.proposal);
  const sections = pageSections(page.html);

  // The AI words a note differently each time, so rules saved from this very version of the page are in use whatever this reading says.
  const savedFromHere = (section: RuleSection) =>
    own[section] !== null && current.sources.some((s) => s.section === section && s.scope === scope && sameVersion(s.origin, page.origin));

  // Template slots must fit the template of the product the title names; every template's, for a page for all of them or none known.
  const slotProblems = templateSlotProblems(reading.proposal.templateSlots ?? [], slotKitsFor(scope, products));

  const rules = RULE_SECTIONS.map((section): RuleCheck => {
    if (!present.includes(section)) return { section, state: "absent", instead: insteadOf(section, scope, current, products) };
    const inUse = savedFromHere(section) || sameAsInUse(own, reading.proposal, section);
    if (!inUse && section === "naming" && reading.problems.length) return { section, state: "blocked", problems: reading.problems };
    if (!inUse && section === "templateSlots" && slotProblems.length) return { section, state: "blocked", problems: slotProblems };
    return { section, state: inUse ? "inUse" : "waiting", missing: section === "buttonColours" ? missingColour(reading.proposal, current) : null };
  });

  return {
    title: page.title,
    appliesTo: scope && scopeLabel(scope, products),
    shown: Object.assign({ ...reading.proposal }, ...rules.map((r) => (r.state === "inUse" ? { [r.section]: own[r.section] } : {}))),
    rules,
    gaps: pageGaps(sections),
    notRead: NOT_READ.flatMap(({ id }) => {
      const headings = sections.map((s) => s.heading).filter((h) => h && !isReadHeading(h) && topicOf(h)?.id === id);
      return headings.length ? [{ id, headings }] : [];
    }),
  };
}

const sameVersion = (a: RuleOrigin, b: RuleOrigin): boolean =>
  a.kind === "confluence" && b.kind === "confluence" && a.version !== null && a.pageId === b.pageId && a.version === b.version;

/** A colour neither this page nor the rules for all products give. */
function missingColour(p: RulesProposal, current: TeamRules): string | null {
  const kind = (["transactional", "marketing"] as const).find((k) => !p.buttonColours?.[k] && !current.all.buttonColours?.[k]);
  return kind ? `The page gives no button colour for ${kind} emails.` : null;
}

/** What campaigns go by when their page says nothing on a section. */
function insteadOf(section: RuleSection, scope: string | null, current: TeamRules, products: Product[]): string {
  if (!scope) return "";
  const used = rulesFor(current, scope === "all" ? null : scope);
  const has =
    section === "footerBlocks" ? used.footerBlocks.length > 0 : section === "templateSlots" ? Object.keys(used.templateSlots).length > 0 : used[section] !== null;
  const who = scope === "all" ? "Campaigns" : `${scopeLabel(scope, products)} campaigns`;
  if (!has) return `${who} have no saved rule for this, from any page.`;
  const from = scope !== "all" && covers(setOf(current, scope)).includes(section) ? scope : "all";
  const source = current.sources.find((s) => s.section === section && s.scope === from);
  return `${who} use the ones saved from ${source ? `"${source.title}"` : "another page"}.`;
}
