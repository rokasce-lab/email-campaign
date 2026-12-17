"use server";

import type { JiraRead } from "@/lib/jira-epic";
import type { Extracted } from "@/lib/jira-fill";
import { requireUser } from "@/server/auth";
import { fetchJiraEpicSources, fetchJiraIssue } from "@/server/jira/client";
import { jiraExtractor } from "@/server/jira/fill";

/** The campaign's epic, for step 1's panel. Read-only, so anyone signed in. */
export async function jiraEpic(key: string): Promise<JiraRead> {
  await requireUser();
  return fetchJiraIssue(key);
}

export type JiraFillRead =
  | { ok: true; key: string; extracted: Extracted; read: { tasks: number; skipped: number; truncated: number } }
  | { ok: false; error: string };

/**
 * What the epic and its tasks state, in the form's terms. Reads Jira (GET
 * only) and asks the AI; it changes nothing. The client plans the fill
 * against the live form.
 */
export async function fillFromJira(key: string): Promise<JiraFillRead> {
  await requireUser();
  const read = await fetchJiraEpicSources(key);
  if (!read.ok) return read;
  const result = await jiraExtractor()(read.sources);
  if (!result.ok) return result;
  return {
    ok: true,
    key: read.sources[0].key,
    extracted: result.extracted,
    read: { tasks: read.sources.length - 1, skipped: read.skipped.length, truncated: read.truncated.length },
  };
}
