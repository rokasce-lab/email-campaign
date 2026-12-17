import fs from "node:fs";
import path from "node:path";
import { HUB_SECTIONS, SECTION_LABELS, knowledgeHub, type HubSection, type KnowledgeHub } from "@/lib/knowledge/hub";
import { envNumber } from "@/server/env";
import { confluenceConfig, fetchConfluencePage, type ConfluencePage } from "./confluence";
import { readSection } from "./pages";
import { getHub, knowledgeHubEnabled, writeHub } from "./store";

/**
 * DEMO. Keeps the knowledge hub in step with the pages the team writes.
 *
 * Each section with a page is read, checked and, only if it is good, put in
 * place of what the hub had. A page that cannot be reached, or that says
 * something the app cannot use, changes nothing: the hub keeps its last good
 * copy and records why, so campaigns are always filled from a working
 * version. Confluence is where the team edits; the app is where it is safe
 * to read from.
 *
 * Without Confluence configured, the example pages that ship with the app
 * stand in for it, so the whole round trip can be shown.
 */

const EXAMPLES = path.join(process.cwd(), "src/server/knowledge/examples");

export const examplePage = (section: HubSection): ConfluencePage => ({
  id: section,
  title: `${SECTION_LABELS[section]} (example page)`,
  version: 1,
  html: fs.readFileSync(path.join(EXAMPLES, `${section}.html`), "utf8"),
});

export type SyncLine = { section: HubSection; label: string; outcome: "updated" | "unchanged" | "kept" | "skipped"; detail: string };
export type SyncReport = { from: "confluence" | "examples"; lines: SyncLine[] };

/** Deals and audiences first: a campaign type names them, and must find them. */
const ORDER: HubSection[] = ["deals", "audiences", "blocks", "angles", "style", "visuals", "types"];

/**
 * Deals and audiences read from a page are identified by their names. A type
 * kept by hand points at them by id, so when their ids change it follows them
 * by name instead of being left pointing at nothing.
 */
function repoint(before: KnowledgeHub, after: KnowledgeHub): KnowledgeHub {
  const follow = <T extends { id: string; name: string }>(old: T[], now: T[], id: string) => {
    const name = old.find((o) => o.id === id)?.name;
    return now.find((n) => n.name === name)?.id ?? id;
  };
  return {
    ...after,
    types: after.types.map((t) => ({
      ...t,
      dealId: follow(before.deals, after.deals, t.dealId),
      audienceId: follow(before.audiences, after.audiences, t.audienceId),
    })),
  };
}

const NEVER_READ = { page: "", title: "", version: null, syncedAt: null, error: null };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function syncHub(
  userId: string | null,
  fetchPage: (page: string) => Promise<ConfluencePage | { error: string }> = fetchConfluencePage,
): Promise<SyncReport> {
  const connected = confluenceConfig();
  const from = connected && !("error" in connected) ? "confluence" : "examples";
  let hub = await getHub();
  const lines: SyncLine[] = [];
  const now = new Date().toISOString();

  for (const section of ORDER) {
    const label = SECTION_LABELS[section];
    const source = hub.sources[section];
    if (from === "confluence" && !source?.page.trim()) {
      lines.push({ section, label, outcome: "skipped", detail: "No page set, so it is kept by hand." });
      continue;
    }
    const page = from === "confluence" ? await fetchPage(source!.page) : examplePage(section);
    const read = "error" in page ? { ok: false as const, error: page.error } : readSection(section, page.html, hub);
    if (!read.ok) {
      // The last good copy stays; the reason is kept beside it.
      hub = { ...hub, sources: { ...hub.sources, [section]: { ...(source ?? NEVER_READ), error: read.error } } };
      lines.push({ section, label, outcome: "kept", detail: read.error });
      continue;
    }
    const next = repoint(hub, { ...hub, ...read.value });
    const changed = !same({ ...hub, sources: null }, { ...next, sources: null });
    const title = "error" in page ? "" : page.title;
    const version = "error" in page ? null : page.version;
    hub = { ...next, sources: { ...hub.sources, [section]: { page: source?.page ?? "", title, version, syncedAt: now, error: null } } };
    lines.push({
      section,
      label,
      outcome: changed ? "updated" : "unchanged",
      detail: changed ? `Replaced from "${title}"${version ? `, version ${version}` : ""}.` : "Already says what the page says.",
    });
  }

  await writeHub(knowledgeHub.parse(hub), userId);
  return { from, lines };
}

/* ---------------------------------------------------------------- schedule */

const DEFAULT_INTERVAL_SECONDS = 3_600;
const MIN_INTERVAL_SECONDS = 60;
let timer: ReturnType<typeof setInterval> | undefined;

/** Reads the pages again every so often, once Confluence is connected. A failed run leaves the hub as it was. */
export function startKnowledgeSync(): void {
  if (timer || !knowledgeHubEnabled()) return;
  const connected = confluenceConfig();
  if (!connected || "error" in connected) return;
  let seconds = DEFAULT_INTERVAL_SECONDS;
  try {
    seconds = Math.max(MIN_INTERVAL_SECONDS, envNumber("KNOWLEDGE_SYNC_INTERVAL_SECONDS") ?? DEFAULT_INTERVAL_SECONDS);
  } catch (e) {
    console.error(`[knowledge] ${e instanceof Error ? e.message : e}; reading every hour`);
  }
  const run = () =>
    syncHub(null)
      .then((r) => console.log(`[knowledge] read ${r.lines.filter((l) => l.outcome !== "skipped").length} page(s): ${r.lines.filter((l) => l.outcome === "kept").length} kept as they were`))
      .catch((e) => console.error(`[knowledge] sync failed: ${e instanceof Error ? e.message : e}`));
  timer = setInterval(run, seconds * 1000);
  timer.unref?.();
  setTimeout(run, 10_000).unref?.();
  console.log(`[knowledge] reading Confluence every ${seconds}s`);
}
