import type { JiraEpic } from "@/lib/jira-epic";

/** One ticket as the extractor reads it: the epic first, then its tasks. `text` is the only text a quote may come from. */
export type JiraSource = { key: string; kind: "epic" | "task"; summary: string; status: string; url: string; text: string };
export type JiraComment = { created: string; text: string };
export type JiraTask = { key: string; url: string; summary: string; status: string; created: string; description: string; comments: JiraComment[] };
export type JiraSources = {
  sources: JiraSource[];
  /** Tasks left out because the total budget ran out. */
  skipped: string[];
  /** Tasks (or the epic) read only in part because one source is capped. */
  truncated: string[];
};

export const PER_SOURCE_CHARS = 8_000;
export const TOTAL_CHARS = 60_000;
const MIN_USEFUL_CHARS = 200;
/** Lines shorter than this ("Yes", "Context") are never treated as repeats. */
const MIN_REPEAT_CHARS = 25;

/** Tasks that set up or word the send say what actually shipped, so they are read before the rest. */
const PRIORITY = /set ?up|copy|email|template|deal|coupon|price|pricing|flow|launch/i;

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function epicText(epic: JiraEpic): string {
  return [
    `Summary: ${epic.summary}`,
    epic.dueDate && `Due: ${epic.dueDate}`,
    epic.activityEndDate && `Activity end: ${epic.activityEndDate}`,
    epic.labels.length > 0 && `Labels: ${epic.labels.join(", ")}`,
    epic.description,
  ]
    .filter(Boolean)
    .join("\n");
}

const commentText = (c: JiraComment) => {
  const [first = "", ...rest] = c.text.split("\n");
  return [`Comment (${c.created.slice(0, 10)}): ${first}`, ...rest].join("\n");
};

/**
 * Tasks repeat the epic's template and context paragraph. A line already seen
 * in an earlier source is dropped, so the model reads it once and a quote of
 * it is credited to the ticket it first appeared in.
 */
function withoutRepeats(text: string, seen: Set<string>): { text: string; lines: string[] } {
  const kept: string[] = [];
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const key = squash(line);
    if (key.length >= MIN_REPEAT_CHARS) {
      if (seen.has(key)) continue;
      lines.push(key);
    }
    kept.push(line);
  }
  return { text: kept.join("\n").trim(), lines };
}

export function assembleSources(epic: JiraEpic, epicComments: JiraComment[], tasks: JiraTask[]): JiraSources {
  const ordered = tasks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => Number(PRIORITY.test(b.t.summary)) - Number(PRIORITY.test(a.t.summary)) || a.t.created.localeCompare(b.t.created) || a.i - b.i)
    .map(({ t }) => t);
  const raw: Array<Omit<JiraSource, "text"> & { text: string }> = [
    { key: epic.key, kind: "epic", summary: epic.summary, status: epic.status.name, url: epic.url, text: [epicText(epic), ...epicComments.map(commentText)].join("\n") },
    ...ordered.map((t) => ({
      key: t.key,
      kind: "task" as const,
      summary: t.summary,
      status: t.status,
      url: t.url,
      text: [`Summary: ${t.summary}`, t.description, ...t.comments.map(commentText)].filter(Boolean).join("\n"),
    })),
  ];

  const seen = new Set<string>();
  const out: JiraSources = { sources: [], skipped: [], truncated: [] };
  let budget = TOTAL_CHARS;
  for (const source of raw) {
    const { text, lines } = withoutRepeats(source.text, seen);
    if (budget < MIN_USEFUL_CHARS) {
      out.skipped.push(source.key);
      continue;
    }
    const room = Math.min(PER_SOURCE_CHARS, budget);
    const cut = text.length > room;
    if (cut) out.truncated.push(source.key);
    const kept = cut ? text.slice(0, room) : text;
    budget -= kept.length;
    lines.forEach((l) => seen.add(l));
    out.sources.push({ ...source, text: kept });
  }
  return out;
}
