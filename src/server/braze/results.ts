import { and, desc, eq, sql } from "drizzle-orm";
import { headline, type ChannelStats, type ResultsHeadline, type ResultsSummary, type RowResults } from "@/lib/braze-results";
import { db } from "@/server/db";
import { brazeCanvases, brazeResults, campaigns } from "@/server/db/schema";
import { envFlag, envNumber } from "@/server/env";
import { enqueue } from "@/server/jobs/queue";
import { BRAZE_TARGETS, brazeCall, brazeConfig, brazeError, type BrazeConfig } from "./client";

/**
 * Results flowing back: how the Canvas a campaign became has performed, read
 * from Braze's Canvas summary and kept as a dated row per read.
 *
 * Only a launched Canvas linked to the campaign is read, and only its totals:
 * entries and conversions for the Canvas and each variant, and each step's
 * message counts per channel. Braze's summary has nothing about a person and
 * nothing else is asked for. A read that fails, or that Braze answers with
 * anything but a whole summary, writes nothing, so the last good row stays
 * the campaign's numbers, with its date.
 *
 * Off unless BRAZE_RESULTS is on. Nothing here sends, schedules or changes
 * anything in Braze: the two calls are reads.
 */

export const brazeResultsEnabled = (): boolean => {
  try {
    return envFlag("BRAZE_RESULTS", false);
  } catch {
    return false;
  }
};

const DAY = 86_400_000;
/** Braze's limit on one summary: `length` is 1 to 14 days. */
const WINDOW_DAYS = 14;
/** How far back a long-running Canvas is read: six summaries, 84 days. */
const MAX_WINDOWS = 6;
/** A Canvas nobody has entered for this long is finished: the schedule stops reading it. */
const FINISHED_AFTER = 30 * DAY;
const DEFAULT_INTERVAL_SECONDS = 21_600;
const MIN_INTERVAL_SECONDS = 3_600;

/** How often the schedule reads a launched Canvas again, from BRAZE_RESULTS_INTERVAL_SECONDS. */
export function resultsIntervalMs(): number {
  let seconds = DEFAULT_INTERVAL_SECONDS;
  try {
    seconds = envNumber("BRAZE_RESULTS_INTERVAL_SECONDS") ?? DEFAULT_INTERVAL_SECONDS;
  } catch (e) {
    console.error(`[results] ${e instanceof Error ? e.message : e} Reading every six hours.`);
  }
  return Math.max(MIN_INTERVAL_SECONDS, seconds) * 1000;
}

/* ----------------------------------------------------------- Braze's answer */

/** One summary as Braze gave it, before summaries are added up. */
type Part = Omit<ResultsSummary, "from" | "to" | "windows" | "lastEntry">;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Adds every number in `from` into `into`. Anything that is not a count is left out. */
function addCounts(into: ChannelStats, from: unknown): ChannelStats {
  for (const [k, v] of Object.entries(obj(from))) if (typeof v === "number" && Number.isFinite(v)) into[k] = (into[k] ?? 0) + v;
  return into;
}

/**
 * Braze's `messages` is keyed by channel, each a list with one entry per
 * message in the step (or, in older answers, one object). The entries are
 * added into one set of counts per channel.
 */
function channelCounts(messages: unknown): Record<string, ChannelStats> {
  const out: Record<string, ChannelStats> = {};
  for (const [channel, list] of Object.entries(obj(messages)))
    out[channel] = (Array.isArray(list) ? list : [list]).reduce<ChannelStats>((acc, m) => addCounts(acc, m), {});
  return out;
}

/**
 * Reads one answer of GET /canvas/data_summary. An answer without the
 * summary, or one Braze did not mark a success, is an error: half a summary
 * must not replace a whole one.
 */
export function parseCanvasSummary(body: Record<string, unknown>): { part: Part } | { error: string } {
  if (body.message !== undefined && body.message !== "success")
    return { error: `Braze answered "${String(body.message).slice(0, 200)}"` };
  const data = obj(body.data);
  if (!body.data || !data.total_stats) return { error: "Braze's answer had no summary in it" };
  const total = obj(data.total_stats);
  return {
    part: {
      canvasName: typeof data.name === "string" ? data.name : "",
      total: { entries: num(total.entries), conversions: num(total.conversions) },
      variants: Object.entries(obj(data.variant_stats)).map(([id, raw]) => {
        const v = obj(raw);
        return { id, name: typeof v.name === "string" ? v.name : id, entries: num(v.entries), conversions: num(v.conversions) };
      }),
      steps: Object.entries(obj(data.step_stats)).map(([id, raw]) => {
        const s = obj(raw);
        return { id, name: typeof s.name === "string" ? s.name : id, conversions: num(s.conversions), messages: channelCounts(s.messages) };
      }),
    },
  };
}

/**
 * Adds summaries of consecutive spans into one, oldest first in `parts`.
 * Variants and steps are matched by Braze's id; the newest name wins.
 */
export function addParts(parts: Part[]): Part {
  const variants = new Map<string, ResultsSummary["variants"][number]>();
  const steps = new Map<string, ResultsSummary["steps"][number]>();
  for (const p of parts) {
    for (const v of p.variants) {
      const had = variants.get(v.id);
      variants.set(v.id, { id: v.id, name: v.name, entries: (had?.entries ?? 0) + v.entries, conversions: (had?.conversions ?? 0) + v.conversions });
    }
    for (const s of p.steps) {
      const had = steps.get(s.id);
      const messages: Record<string, ChannelStats> = {};
      for (const [channel, counts] of [...Object.entries(had?.messages ?? {}), ...Object.entries(s.messages)])
        messages[channel] = addCounts(messages[channel] ?? {}, counts);
      steps.set(s.id, { id: s.id, name: s.name, conversions: (had?.conversions ?? 0) + s.conversions, messages });
    }
  }
  return {
    canvasName: parts.at(-1)?.canvasName ?? "",
    total: {
      entries: parts.reduce((a, p) => a + p.total.entries, 0),
      conversions: parts.reduce((a, p) => a + p.total.conversions, 0),
    },
    variants: [...variants.values()],
    steps: [...steps.values()],
  };
}

/**
 * The spans to ask for, newest first: each ends where the next newer one
 * starts and is at most 14 days, back to `start` or to the oldest Braze is
 * asked for.
 */
export function windowsFor(start: Date, end: Date): Array<{ endingAt: Date; length: number }> {
  const out: Array<{ endingAt: Date; length: number }> = [];
  let at = end.getTime();
  while (at > start.getTime() && out.length < MAX_WINDOWS) {
    const length = Math.min(WINDOW_DAYS, Math.max(1, Math.ceil((at - start.getTime()) / DAY)));
    out.push({ endingAt: new Date(at), length });
    at -= length * DAY;
  }
  return out;
}

type Read =
  | { ok: true; summary: ResultsSummary }
  | { ok: false; reason: "not-launched" | "no-entries" | "failed"; message: string };

/** The Canvas's totals from its first entry to `now`. */
export async function readCanvasResults(config: BrazeConfig, canvasId: string, now: Date): Promise<Read> {
  const details = await brazeCall(config, "GET", "/canvas/details", { query: { canvas_id: canvasId } });
  if (details.status !== 200) return { ok: false, reason: "failed", message: `Couldn't read the Canvas in ${config.workspace}: ${brazeError(details)}` };
  if (details.body.draft !== false)
    return { ok: false, reason: "not-launched", message: "The Canvas hasn't been launched, so it has no results yet." };
  const firstEntry = typeof details.body.first_entry === "string" ? new Date(details.body.first_entry) : null;
  if (!firstEntry || Number.isNaN(firstEntry.getTime()) || firstEntry >= now)
    return { ok: false, reason: "no-entries", message: "Nobody has entered the Canvas yet, so it has no results." };
  const lastEntry = typeof details.body.last_entry === "string" ? details.body.last_entry : null;

  const windows = windowsFor(firstEntry, now);
  const parts: Part[] = [];
  for (const w of windows) {
    const reply = await brazeCall(config, "GET", "/canvas/data_summary", {
      query: {
        canvas_id: canvasId,
        ending_at: w.endingAt.toISOString(),
        length: w.length,
        include_variant_breakdown: "true",
        include_step_breakdown: "true",
      },
    });
    if (reply.status !== 200) return { ok: false, reason: "failed", message: `Couldn't read the results in ${config.workspace}: ${brazeError(reply)}` };
    const parsed = parseCanvasSummary(reply.body);
    if ("error" in parsed) return { ok: false, reason: "failed", message: `Couldn't read the results in ${config.workspace}: ${parsed.error}` };
    parts.unshift(parsed.part);
  }
  const oldest = windows.at(-1)!;
  const from = new Date(Math.max(firstEntry.getTime(), oldest.endingAt.getTime() - oldest.length * DAY));
  const added = addParts(parts);
  return {
    ok: true,
    summary: {
      ...added,
      canvasName: added.canvasName || (typeof details.body.name === "string" ? details.body.name : canvasId),
      from: from.toISOString(),
      to: now.toISOString(),
      windows: windows.length,
      lastEntry,
    },
  };
}

/* ------------------------------------------------------- reads, by campaign */

/**
 * The Canvas whose numbers are the campaign's: production's when it is linked
 * there, as for the reporting link, otherwise the test workspace's.
 */
async function linkedCanvasOf(campaignId: string): Promise<{ config: BrazeConfig; canvasId: string } | null> {
  for (const target of [...BRAZE_TARGETS].reverse()) {
    const config = brazeConfig(target);
    if (!config || "error" in config) continue;
    const row = await db.query.brazeCanvases.findFirst({
      where: and(eq(brazeCanvases.campaignId, campaignId), eq(brazeCanvases.workspace, config.workspaceId)),
    });
    if (row) return { config, canvasId: row.canvasId };
  }
  return null;
}

export type RefreshOutcome =
  | { ok: true; readAt: string; workspace: string; headline: ResultsHeadline }
  | { ok: false; reason: "off" | "no-canvas" | "not-launched" | "no-entries" | "failed"; message: string };

/** Reads the campaign's results once and keeps them. Without a linked Canvas nothing is asked of Braze. */
export async function refreshResults(campaignId: string, now = new Date()): Promise<RefreshOutcome> {
  if (!brazeResultsEnabled()) return { ok: false, reason: "off", message: "Reading results is switched off. Set BRAZE_RESULTS to turn it on." };
  const linked = await linkedCanvasOf(campaignId);
  if (!linked) return { ok: false, reason: "no-canvas", message: "No Canvas is linked to this campaign, so there are no results to read." };
  const read = await readCanvasResults(linked.config, linked.canvasId, now);
  if (!read.ok) return read;
  await db.insert(brazeResults).values({
    campaignId,
    workspace: linked.config.workspaceId,
    workspaceName: linked.config.workspace,
    canvasId: linked.canvasId,
    readAt: now,
    summary: read.summary,
  });
  return { ok: true, readAt: now.toISOString(), workspace: linked.config.workspace, headline: headline(read.summary) };
}

/** Every read kept for the campaign, newest first. */
export async function resultsHistory(campaignId: string) {
  return db.query.brazeResults.findMany({
    where: eq(brazeResults.campaignId, campaignId),
    // Two reads within one second store the same time; the later insert is the newer.
    orderBy: [desc(brazeResults.readAt), desc(sql`rowid`)],
  });
}

export type ResultsView = {
  latest: {
    readAt: string;
    workspace: string;
    canvasId: string;
    summary: ResultsSummary;
    headline: ResultsHeadline;
  } | null;
  /** How many reads are kept, the latest included. */
  reads: number;
  /** Whether a Canvas is linked in a workspace that is set up, so there is something to read. */
  linked: boolean;
};

/** The latest read, for the Output step. From the database only: Braze is not called. */
export async function resultsView(campaignId: string): Promise<ResultsView> {
  const [history, linked] = await Promise.all([resultsHistory(campaignId), linkedCanvasOf(campaignId)]);
  const row = history[0];
  return {
    latest: row
      ? { readAt: row.readAt.toISOString(), workspace: row.workspaceName, canvasId: row.canvasId, summary: row.summary, headline: headline(row.summary) }
      : null,
    reads: history.length,
    linked: linked !== null,
  };
}

/* ------------------------------------------------------------- the schedule */

export type SweepOutcome =
  | { ok: true; read: string[]; skipped: Array<{ campaignId: string; why: string }>; failed: Array<{ campaignId: string; message: string }> }
  | { ok: false; error: string };

/**
 * Reads every linked campaign whose latest read is older than the interval,
 * except those whose Canvas nobody has entered for 30 days: their numbers no
 * longer move. A Canvas still a draft is asked about and skipped.
 */
export async function refreshDueResults(now = new Date()): Promise<SweepOutcome> {
  if (!brazeResultsEnabled()) return { ok: false, error: "Reading results is switched off (BRAZE_RESULTS)." };
  // A little short of the interval, so a read taken just after the last sweep is not skipped for a whole round.
  const freshFor = resultsIntervalMs() * 0.9;
  const linked = [...new Set((await db.select({ id: brazeCanvases.campaignId }).from(brazeCanvases)).map((r) => r.id))];
  const out = { ok: true as const, read: [] as string[], skipped: [] as Array<{ campaignId: string; why: string }>, failed: [] as Array<{ campaignId: string; message: string }> };
  for (const campaignId of linked) {
    const [latest] = await resultsHistory(campaignId);
    if (latest && now.getTime() - latest.readAt.getTime() < freshFor) {
      out.skipped.push({ campaignId, why: "read recently" });
      continue;
    }
    const lastEntry = latest?.summary.lastEntry ? new Date(latest.summary.lastEntry).getTime() : null;
    if (latest && lastEntry !== null && latest.readAt.getTime() - lastEntry > FINISHED_AFTER) {
      out.skipped.push({ campaignId, why: "finished" });
      continue;
    }
    const r = await refreshResults(campaignId, now);
    if (r.ok) out.read.push(campaignId);
    else if (r.reason === "failed") out.failed.push({ campaignId, message: r.message });
    else out.skipped.push({ campaignId, why: r.message });
  }
  if (out.failed.length) console.warn(`[results] ${out.failed.length} read(s) failed: ${out.failed.map((f) => f.message).join("; ")}`);
  return out;
}

let timer: ReturnType<typeof setInterval> | undefined;

/**
 * Queues a read of the due campaigns for the job runner every interval. The
 * job's key keeps one in the queue at a time, so a stopped runner does not
 * pile them up.
 */
export function startResultsSchedule(): void {
  if (timer || !brazeResultsEnabled()) return;
  const ms = resultsIntervalMs();
  const queue = () =>
    enqueue({ type: "braze_results", payload: { reason: "schedule" }, idempotencyKey: "braze_results" }).catch((e) =>
      console.error(`[results] couldn't queue a read: ${e instanceof Error ? e.message : e}`),
    );
  timer = setInterval(queue, ms);
  timer.unref?.();
  setTimeout(queue, 60_000).unref?.();
  console.log(`[results] reading launched Canvases every ${ms / 1000}s`);
}

/* --------------------------------------------------------- example library */

/**
 * The latest results of the campaign each example row came from, by row id.
 * A promoted row's label starts with its campaign's name; rows imported from
 * elsewhere, and rows whose name two campaigns share, have none.
 */
export async function resultsForExamples(rows: Array<{ id: string; label: string; source: string }>): Promise<Map<string, RowResults>> {
  const out = new Map<string, RowResults>();
  if (!brazeResultsEnabled()) return out;
  const reads = await db
    .select({ campaignId: brazeResults.campaignId, name: campaigns.name, readAt: brazeResults.readAt, summary: brazeResults.summary })
    .from(brazeResults)
    .innerJoin(campaigns, eq(campaigns.id, brazeResults.campaignId))
    .orderBy(desc(brazeResults.readAt), desc(sql`${brazeResults}.rowid`));
  const latest = new Map<string, (typeof reads)[number]>();
  for (const r of reads) if (!latest.has(r.campaignId)) latest.set(r.campaignId, r);
  const named = [...latest.values()];
  for (const row of rows) {
    if (row.source !== "promoted_from_campaign") continue;
    const matches = named.filter((c) => row.label.startsWith(`${c.name} · `));
    const longest = Math.max(...matches.map((c) => c.name.length));
    const best = matches.filter((c) => c.name.length === longest);
    if (best.length !== 1) continue;
    const h = headline(best[0].summary);
    out.set(row.id, { conversionRate: h.conversionRate, clickRate: h.clickRate, openRate: h.openRate, readAt: best[0].readAt.toISOString() });
  }
  return out;
}
