"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  limitConflicts,
  namingProblems,
  type NamingRules,
  NO_RULES,
  parseTeamRules,
  type RuleScope,
  type RuleSection,
  type RuleSource,
  type RulesProposal as RuleSet,
  RULE_SECTIONS,
  ruleOrigin,
  scopeFromTitle,
  scopeLabel,
  SECTION_LABELS,
  rulesProposal,
  slotKitsFor,
  templateSlotProblems,
  type TeamRules,
} from "@/lib/rules/team-rules";
import { isGuardrailRule, isTeamRuleId, RULE_STATE_LABELS, RULE_STATES, ruleLabel, type RuleState, type RuleStates } from "@/lib/rules/rule-states";
import { checkExampleProblems } from "@/lib/rules/team-checks";
import { desc, eq } from "drizzle-orm";
import { requireRole } from "@/server/auth";
import { db } from "@/server/db";
import { settings, teamRulesVersions, users, workstreams } from "@/server/db/schema";
import { getConfig } from "@/server/config";
import { confluenceConfig, listKnowledgePages } from "@/server/knowledge/confluence";
import { clears, covers, propose, ruleContentOf, type RuleImport, sameAsInUse, setOf, withOptionalFrom } from "@/server/rules/reading";
import { allowedLink } from "@/server/rules/check-tables";
import { pageFromConfluence, pageFromPdf } from "@/server/rules/sources";
import { rulesImpact, type RulesImpact } from "@/server/rules/impact";
import { logEvent } from "@/server/workflow/engine";

/**
 * Importing the team's rules: a page is read into a proposal (by the AI, and
 * for the voice, visual guidance, examples, lists, checks and limits from its
 * headings and tables),
 * an admin reviews it beside what the app has, and only a saved proposal changes
 * anything. A page replaces only the sections it covers, for the products it
 * is for: its title names them ("Knowledge base (Pass)") and the admin confirms.
 */

const MAX_PDF_BYTES = 5_000_000;

export async function readTeamRules(): Promise<TeamRules> {
  await requireRole("admin");
  return (await getConfig()).teamRules;
}

/** A page exported from Confluence as a PDF. */
export async function proposeRulesFromPdf(formData: FormData): Promise<RuleImport> {
  await requireRole("admin");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a PDF to read." };
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return { ok: false, error: "That file is not a PDF." };
  if (file.size > MAX_PDF_BYTES) return { ok: false, error: "Keep the PDF under 5 MB." };
  return propose(pageFromPdf(file.name, Buffer.from(await file.arrayBuffer())));
}

/** The same page read straight from Confluence, once the app can reach it. */
export async function proposeRulesFromConfluence(pasted: string): Promise<RuleImport> {
  await requireRole("admin");
  const config = confluenceConfig();
  if (!config) return { ok: false, error: "Confluence isn't connected yet. Export the page as a PDF and upload that instead." };
  if ("error" in config) return { ok: false, error: config.error };
  const page = await pageFromConfluence(pasted);
  if ("error" in page) return { ok: false, error: page.error };
  return propose(page);
}

const saveInput = z.object({ title: z.string().min(1), origin: ruleOrigin, proposal: rulesProposal, scope: z.string().min(1) });

const products = () => db.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug, templateKit: workstreams.templateKit }).from(workstreams);

const withSet = (rules: TeamRules, scope: RuleScope, set: RuleSet): TeamRules =>
  scope === "all" ? { ...rules, all: set } : { ...rules, products: { ...rules.products, [scope]: set } };

/** The rules themselves: where they came from and when is not a change. */
const ruleContent = (rules: TeamRules): string => ruleContentOf({ all: rules.all, products: rules.products, ruleStates: rules.ruleStates });

export type RulesSaved = { ok: true; version: number | null } | { ok: false; error: string };

class RulesRefused extends Error {}

const UNREADABLE = "The rules the app has stored can't be read, so saving would lose them. Ask the tool team to look at the teamRules setting.";

/**
 * The one way the team rules are written. `change` is applied to the rules as
 * stored, read inside the same synchronous transaction as the write, so two
 * saves at once each build on the other. A change to the rules is kept as a
 * new version, with the rules from before history was kept as version 1; a
 * save that changes no rule (the same page read again) updates where they
 * came from and keeps no version.
 */
function writeRules(userId: string, summary: string, change: (current: TeamRules) => TeamRules): { version: number | null } | { error: string } {
  try {
    return db.transaction((tx) => {
      const row = tx.select().from(settings).where(eq(settings.key, "teamRules")).get();
      const known = tx.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug }).from(workstreams).all();
      const current = parseTeamRules(row?.value, known);
      if (!current) throw new RulesRefused(UNREADABLE);
      const next = change(current);
      if (row) tx.update(settings).set({ value: next as never, versionNo: row.versionNo + 1, updatedBy: userId, updatedAt: new Date() }).where(eq(settings.key, "teamRules")).run();
      else tx.insert(settings).values({ key: "teamRules", value: next as never, updatedBy: userId }).run();
      if (ruleContent(current) === ruleContent(next)) return { version: null };
      let last = tx.select({ n: teamRulesVersions.versionNo }).from(teamRulesVersions).orderBy(desc(teamRulesVersions.versionNo)).limit(1).get()?.n ?? 0;
      if (last === 0 && ruleContent(current) !== ruleContent(NO_RULES)) {
        tx.insert(teamRulesVersions).values({ versionNo: 1, rules: current as never, summary: "The rules as they were before their history was kept.", createdBy: null }).run();
        last = 1;
      }
      tx.insert(teamRulesVersions).values({ versionNo: last + 1, rules: next as never, summary, createdBy: userId }).run();
      return { version: last + 1 };
    });
  } catch (e) {
    if (e instanceof RulesRefused) return { error: e.message };
    throw e;
  }
}

/** "all", or a product the new-campaign picker lists. */
async function knownScope(scope: string): Promise<boolean> {
  return scope === "all" || (await products()).some((p) => p.id === scope);
}

/** The rules with a page's proposal in place of the sections it covers, and none for the sections it clears, for its products. */
function withProposal(current: TeamRules, scope: RuleScope, proposal: RuleSet, source: Omit<RuleSource, "section" | "scope">): TeamRules {
  const covered = covers(proposal);
  const cleared = clears(proposal);
  const had = setOf(current, scope);
  const kept = <S extends RuleSection>(section: S): RuleSet[S] => (cleared.includes(section) ? null : had[section]);
  return {
    ...withSet(current, scope, {
      naming: covered.includes("naming") && proposal.naming ? withOptionalFrom(proposal.naming, had.naming) : had.naming,
      footerBlocks: covered.includes("footerBlocks") ? proposal.footerBlocks : had.footerBlocks,
      buttonColours: covered.includes("buttonColours") ? proposal.buttonColours : had.buttonColours,
      voice: covered.includes("voice") ? proposal.voice : had.voice,
      visualGuidance: covered.includes("visualGuidance") ? proposal.visualGuidance : had.visualGuidance,
      examples: covered.includes("examples") ? proposal.examples : had.examples,
      templateSlots: covered.includes("templateSlots") ? proposal.templateSlots : had.templateSlots,
      bannedPhrases: covered.includes("bannedPhrases") ? proposal.bannedPhrases : kept("bannedPhrases"),
      warningPhrases: covered.includes("warningPhrases") ? proposal.warningPhrases : kept("warningPhrases"),
      allowedLinks: covered.includes("allowedLinks") ? proposal.allowedLinks : kept("allowedLinks"),
      disclaimerWording: covered.includes("disclaimerWording") ? proposal.disclaimerWording : kept("disclaimerWording"),
      checks: covered.includes("checks") ? proposal.checks : kept("checks"),
      limits: covered.includes("limits") ? proposal.limits : had.limits,
    }),
    sources: [
      ...current.sources.filter((s) => s.scope !== scope || (!covered.includes(s.section) && !cleared.includes(s.section))),
      ...covered.map((section) => ({ section, scope, ...source })),
    ],
  };
}

/** Puts a reviewed proposal in place of the sections it covers. */
export async function saveTeamRules(input: unknown): Promise<RulesSaved> {
  const user = await requireRole("admin");
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "The proposal is not in the rules format. Read the page again." };
  const { title, origin, proposal, scope } = parsed.data;
  // The page was checked when it was read; what arrives here is checked again, as it is what gets saved.
  const problems = [
    ...(proposal.naming ? namingProblems(proposal.naming) : []),
    ...(proposal.checks ?? []).flatMap(checkExampleProblems),
    ...(proposal.allowedLinks ?? []).flatMap((link) => {
      const read = allowedLink(link);
      return "problem" in read ? [read.problem] : [];
    }),
  ];
  if (problems.length) return { ok: false, error: problems.join(" ") };

  if (!(await knownScope(scope))) return { ok: false, error: "That product is no longer in the list. Reload the page and choose again." };
  // Checked here, against the product chosen, because the same page can be saved for another product than its title names.
  const slotProblems = proposal.templateSlots ? templateSlotProblems(proposal.templateSlots, slotKitsFor(scope, await products())) : [];
  if (slotProblems.length) return { ok: false, error: slotProblems.join(" ") };
  const covered = covers(proposal);
  const cleared = clears(proposal);
  const importedAt = new Date().toISOString();
  const summary = `"${title}": ${[...covered.map((s) => SECTION_LABELS[s].toLowerCase()), ...cleared.map((s) => `${SECTION_LABELS[s].toLowerCase()} cleared`)].join(", ")} for ${scopeLabel(scope, await products())}.`;
  const [settingsLimits, known] = await Promise.all([getConfig().then((c) => c.limits), products()]);
  const written = writeRules(user.id, summary, (current) => {
    const next = withProposal(current, scope, proposal, { title, origin, importedAt, importedBy: user.name });
    // Each page keeps its own limits in order; together with the other pages' and Settings' they must stay so. One already out of order before this save is not this page's to answer for.
    if (covered.includes("limits")) {
      const before = limitConflicts(current, settingsLimits, known, scope);
      const conflicts = limitConflicts(next, settingsLimits, known, scope).filter((c) => !before.includes(c));
      if (conflicts.length) throw new RulesRefused(conflicts.join(" "));
    }
    return next;
  });
  if ("error" in written) return { ok: false, error: written.error };
  const { version } = written;
  if (origin.kind === "confluence") await recordPageCheck(origin.pageId, { title, version: origin.version });
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamRules", sections: covered, ...(cleared.length ? { cleared } : {}), scope, title, version } });
  revalidatePath("/admin");
  return { ok: true, version };
}

const optionalInput = z.object({ scope: z.string().min(1), parts: z.array(z.object({ label: z.string(), optional: z.boolean() })) });

/**
 * Marks which naming parts may be left out, keeping everything else as
 * imported. The parts are named with their labels in order, so a page
 * imported since the admin opened the screen is not edited by position.
 */
export async function saveNamingOptional(input: unknown): Promise<RulesSaved> {
  const user = await requireRole("admin");
  const parsed = optionalInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Those choices are not in the expected form. Reload the page and try again." };
  const { scope, parts } = parsed.data;
  const optional = parts.filter((p) => p.optional).map((p) => p.label);
  const summary = `Optional naming parts for ${scopeLabel(scope, await products())}: ${optional.join(", ") || "none"}.`;
  const written = writeRules(user.id, summary, (current) => {
    const had = setOf(current, scope).naming;
    if (!had) throw new RulesRefused("No naming rules are imported for these products yet.");
    const labels = had.parts.map((p) => p.label);
    if (parts.length !== labels.length || parts.some((p, i) => p.label !== labels[i]))
      throw new RulesRefused("The naming rules changed since this page loaded. Reload it and choose again.");
    const naming: NamingRules = { ...had, parts: had.parts.map((p, i) => ({ ...p, optional: parts[i].optional })) };
    const problems = namingProblems(naming);
    if (problems.length) throw new RulesRefused(problems.join(" "));
    return withSet(current, scope, { ...setOf(current, scope), naming });
  });
  if ("error" in written) return { ok: false, error: written.error };
  const { version } = written;
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamRules", sections: ["naming"], scope, optional, version } });
  revalidatePath("/admin");
  return { ok: true, version };
}

/** The rules with one scope's states replaced as a whole. */
function withStates(rules: TeamRules, scope: RuleScope, states: Record<string, RuleState>): TeamRules {
  if (scope === "all") return { ...rules, ruleStates: { ...rules.ruleStates, all: states } };
  // A product with no states of its own is left out, as a product with no imported rules is.
  const others = Object.fromEntries(Object.entries(rules.ruleStates.products).filter(([id]) => id !== scope));
  return { ...rules, ruleStates: { ...rules.ruleStates, products: Object.keys(states).length ? { ...others, [scope]: states } : others } };
}

const statesInput = z.object({ scope: z.string().min(1), states: z.record(z.string(), z.enum(RULE_STATES)) });

/**
 * Sets the guardrail rule states for one scope, as a whole: a rule left out
 * goes back to what all products say, or to its default. Any rule may take any
 * state; a blocking finding can still be overridden on a campaign, so no
 * state set here stops a campaign for good. Applies to copy saved or
 * re-checked from now on. A team check is one of the rules, by its id, once
 * a page gives it.
 */
export async function saveRuleStates(input: unknown): Promise<RulesSaved> {
  const user = await requireRole("admin");
  const parsed = statesInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Those rule states are not in the expected form. Reload the page and try again." };
  const { scope, states } = parsed.data;
  const current = (await getConfig()).teamRules;
  const had = (scope === "all" ? current.ruleStates.all : current.ruleStates.products[scope]) ?? {};
  // A state kept for a check no page lists now is sent back as it was, and stays.
  const teamChecks = new Set([current.all, ...Object.values(current.products)].flatMap((set) => (set.checks ?? []).map((c) => c.id)));
  const unknown = Object.keys(states).filter((id) => !isGuardrailRule(id) && !teamChecks.has(id) && !(isTeamRuleId(id) && had[id] === states[id]));
  if (unknown.length) return { ok: false, error: `The app has no rule ${unknown.join(", ")}. Reload the page and try again.` };
  if (!(await knownScope(scope))) return { ok: false, error: "That product is no longer in the list. Reload the page and choose again." };

  const changes = [...new Set([...Object.keys(had), ...Object.keys(states)])]
    .filter((rule) => had[rule] !== states[rule])
    .map((rule) => ({ rule, from: had[rule] ?? null, to: states[rule] ?? null }));
  if (changes.length === 0) return { ok: true, version: null };
  const summary = `Rule states for ${scopeLabel(scope, await products())}: ${changes
    .map((c) => `${ruleLabel(c.rule)} ${c.to ? RULE_STATE_LABELS[c.to].toLowerCase() : scope === "all" ? "back to its default" : "as for all products"}`)
    .join("; ")}.`;
  const written = writeRules(user.id, summary, (rules) => withStates(rules, scope, states));
  if ("error" in written) return { ok: false, error: written.error };
  const { version } = written;
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamRules", ruleStates: changes, scope, version } });
  revalidatePath("/admin");
  return { ok: true, version };
}

export type RulesVersion = { versionNo: number; summary: string; createdAt: string; createdBy: string | null };

/** The newest versions first. */
export async function listTeamRulesVersions(limit = 30): Promise<RulesVersion[]> {
  await requireRole("admin");
  const rows = await db
    .select({ versionNo: teamRulesVersions.versionNo, summary: teamRulesVersions.summary, createdAt: teamRulesVersions.createdAt, createdBy: users.name })
    .from(teamRulesVersions)
    .leftJoin(users, eq(users.id, teamRulesVersions.createdBy))
    .orderBy(desc(teamRulesVersions.versionNo))
    .limit(limit);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/** An earlier version's rules, as Restore would put them back. */
async function versionRules(versionNo: unknown): Promise<{ versionNo: number; rules: TeamRules } | { error: string }> {
  const n = z.number().int().positive().safeParse(versionNo);
  if (!n.success) return { error: "That is not a version number." };
  const [row] = await db.select().from(teamRulesVersions).where(eq(teamRulesVersions.versionNo, n.data)).limit(1);
  if (!row) return { error: `There is no version ${n.data}.` };
  const rules = parseTeamRules(row.rules, await products());
  if (!rules) return { error: `Version ${n.data} can't be read, so it can't be restored.` };
  return { versionNo: n.data, rules };
}

/** Puts an earlier version's rules back, as a new version, so the restore can itself be undone. */
export async function restoreTeamRules(versionNo: unknown): Promise<RulesSaved> {
  const user = await requireRole("admin");
  const read = await versionRules(versionNo);
  if ("error" in read) return { ok: false, error: read.error };
  const written = writeRules(user.id, `Restored version ${read.versionNo}.`, () => read.rules);
  if ("error" in written) return { ok: false, error: written.error };
  const { version } = written;
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamRules", restored: read.versionNo, version } });
  revalidatePath("/admin");
  return { ok: true, version };
}

/** A change to the rules not yet saved: a page's proposal, one scope's states, or an earlier version put back. */
const changeInput = z.discriminatedUnion("kind", [
  saveInput.extend({ kind: z.literal("import") }),
  statesInput.extend({ kind: z.literal("states") }),
  z.object({ kind: z.literal("restore"), versionNo: z.number() }),
]);
export type RulesChange =
  | ({ kind: "import" } & z.input<typeof saveInput>)
  | { kind: "states"; scope: RuleScope; states: RuleStates }
  | { kind: "restore"; versionNo: number };

export type RulesPreview = { ok: true; impact: RulesImpact } | { ok: false; error: string };

/**
 * What a change would do to the open campaigns and the gold examples, worked
 * out from the rules as they are now with the change applied as its save
 * would apply it. Nothing is written; the save never waits on this.
 */
export async function previewRulesChange(input: unknown): Promise<RulesPreview> {
  await requireRole("admin");
  const parsed = changeInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That change is not in the expected form. Reload the page and try again." };
  const change = parsed.data;
  const current = (await getConfig()).teamRules;
  let proposed: TeamRules;
  if (change.kind === "restore") {
    const read = await versionRules(change.versionNo);
    if ("error" in read) return { ok: false, error: read.error };
    proposed = read.rules;
  } else if (change.kind === "states") {
    proposed = withStates(current, change.scope, change.states);
  } else {
    proposed = withProposal(current, change.scope, change.proposal, { title: change.title, origin: change.origin, importedAt: "", importedBy: "" });
  }
  return { ok: true, impact: await rulesImpact(proposed) };
}

/**
 * Every rule the pages gave gone, to build them again from the pages. Kept as
 * a version, so Restore brings them back; the pages count as unread, so the
 * next check reads each one again. The rule states stay: an admin set them in
 * the app, and no page import could bring them back.
 */
export async function removeAllTeamRules(): Promise<RulesSaved> {
  const user = await requireRole("admin");
  const written = writeRules(user.id, "Removed all rules.", (current) => ({ ...NO_RULES, ruleStates: current.ruleStates }));
  if ("error" in written) return { ok: false, error: written.error };
  await db.delete(settings).where(eq(settings.key, PAGE_CHECKS));
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamRules", removedAll: true, version: written.version } });
  revalidatePath("/admin");
  return { ok: true, version: written.version };
}

/* -------------------------------------------------- checking every page */

const PAGE_CHECKS = "teamRulesPageChecks";
/**
 * The sections a check read for: a page checked before the app read a section
 * is read again for it. A section the app has since stopped reading is ignored.
 */
const READ_FOR = RULE_SECTIONS.join(",");
const readForAll = (readFor: string | undefined) => RULE_SECTIONS.every((s) => (readFor ?? "").split(",").includes(s));
const pageChecks = z.record(
  z.string(),
  z.object({ title: z.string(), version: z.number().nullable(), checkedAt: z.string(), readFor: z.string().default("") }),
);
type PageChecks = z.infer<typeof pageChecks>;

/** The Confluence version of each page whose rules are already settled: in use, or none to take. */
async function readPageChecks(): Promise<PageChecks> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, PAGE_CHECKS) });
  return pageChecks.catch({}).parse(row?.value ?? {});
}

async function recordPageCheck(pageId: string, page: { title: string; version: number | null }): Promise<void> {
  const checks = { ...(await readPageChecks()), [pageId]: { ...page, checkedAt: new Date().toISOString(), readFor: READ_FOR } };
  const row = await db.query.settings.findFirst({ where: eq(settings.key, PAGE_CHECKS) });
  if (row) await db.update(settings).set({ value: checks as never, updatedAt: new Date() }).where(eq(settings.key, PAGE_CHECKS));
  else await db.insert(settings).values({ key: PAGE_CHECKS, value: checks as never });
}

export type PageCheck = { id: string; title: string; version: number | null } & (
  | { status: "unchanged" | "no-rules" | "same" }
  | { status: "error"; detail: string }
  | { status: "proposal"; proposal: Extract<RuleImport, { ok: true }> }
);

/**
 * Reads every page under the knowledge base page whose Confluence version moved
 * since its rules were last settled, and returns what would change. Nothing is
 * saved here: a changed reading is a proposal the admin saves or discards.
 */
export async function checkAllRulePages(): Promise<{ ok: true; pages: PageCheck[] } | { ok: false; error: string }> {
  await requireRole("admin");
  const listed = await listKnowledgePages();
  if ("error" in listed) return { ok: false, error: listed.error };
  const [checks, current, known] = await Promise.all([readPageChecks(), getConfig().then((c) => c.teamRules), products()]);

  const pages: PageCheck[] = [];
  for (const page of listed) {
    if (page.version !== null && checks[page.id]?.version === page.version && readForAll(checks[page.id]?.readFor)) {
      pages.push({ ...page, status: "unchanged" });
      continue;
    }
    const read = await pageFromConfluence(page.id);
    const proposal = "error" in read ? { ok: false as const, error: read.error } : await propose(read);
    if (!proposal.ok) {
      if ("noRules" in proposal) await recordPageCheck(page.id, page);
      pages.push(proposal.noRules ? { ...page, status: "no-rules" } : { ...page, status: "error", detail: proposal.error });
      continue;
    }
    const scope = scopeFromTitle(page.title, known);
    const inUse = scope ? setOf(current, scope) : null;
    // A page with something to fix is never settled, or its problems would not be shown again.
    const same =
      inUse &&
      proposal.problems.length === 0 &&
      [...covers(proposal.proposal), ...clears(proposal.proposal)].every((s) => sameAsInUse(inUse, proposal.proposal, s));
    if (same) {
      await recordPageCheck(page.id, page);
      pages.push({ ...page, status: "same" });
    } else pages.push({ ...page, status: "proposal", proposal });
  }
  return { ok: true, pages };
}
