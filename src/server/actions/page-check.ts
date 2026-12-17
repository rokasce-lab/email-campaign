"use server";

import { requireRole } from "@/server/auth";
import { getConfig } from "@/server/config";
import { db } from "@/server/db";
import { workstreams } from "@/server/db/schema";
import { listKnowledgePages } from "@/server/knowledge/confluence";
import { pageReport, type PageReport } from "@/server/rules/page-check";
import { propose, type RuleImport } from "@/server/rules/reading";
import { pageFromConfluence } from "@/server/rules/sources";

/**
 * Lets the people who write the knowledge-base pages see what the app makes
 * of one. It only reads: saving rules stays with admins, in Settings.
 */

/** Each reading costs an AI call, so a page version already read is not read again while the server runs. */
const readings = new Map<string, Promise<RuleImport>>();

export async function listPagesToCheck(): Promise<{ ok: true; pages: { id: string; title: string }[] } | { ok: false; error: string }> {
  await requireRole("retention", "copywriter");
  const pages = await listKnowledgePages();
  if ("error" in pages) return { ok: false, error: pages.error };
  return { ok: true, pages: pages.map(({ id, title }) => ({ id, title })) };
}

export async function checkKnowledgePage(id: string): Promise<{ ok: true; report: PageReport } | { ok: false; error: string }> {
  await requireRole("retention", "copywriter");
  const page = await pageFromConfluence(String(id));
  if ("error" in page) return { ok: false, error: page.error };
  if (page.origin.kind !== "confluence" || page.content.type !== "html") return { ok: false, error: "That page can't be checked." };

  const key = `${page.origin.pageId}@${page.origin.version}`;
  const pending = readings.get(key) ?? propose(page);
  if (page.origin.version !== null) readings.set(key, pending);
  const reading = await pending.catch((e) => {
    readings.delete(key);
    throw e;
  });
  if (!reading.ok && !reading.noRules) {
    readings.delete(key);
    return { ok: false, error: reading.error };
  }

  const [{ teamRules }, products] = await Promise.all([
    getConfig(),
    db.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug, templateKit: workstreams.templateKit }).from(workstreams),
  ]);
  const found = reading.ok ? reading : { proposal: { naming: null, footerBlocks: null, buttonColours: null, templateSlots: null }, problems: [] };
  return { ok: true, report: pageReport({ title: page.title, html: page.content.html, origin: page.origin }, found, teamRules, products) };
}
