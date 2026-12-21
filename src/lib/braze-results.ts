/**
 * How a campaign performed, as Braze counted it, and the few figures read off
 * that for people: the Output step shows them beside the reporting link and
 * the example library sorts by them.
 *
 * Only totals are kept. Braze's Canvas summary is counts per Canvas, per step
 * and per variant; nothing in it, or here, is about a person.
 */

/** One channel's counts, under Braze's own names (`sent`, `delivered`, `unique_opens`…). */
export type ChannelStats = Record<string, number>;

export type ResultsSummary = {
  canvasName: string;
  /** The span the counts cover: the first entry (or the oldest day read) to the read. */
  from: string;
  to: string;
  /**
   * How many summaries were added up. Braze gives at most 14 days per call, so a
   * Canvas that ran longer is read in parts; a person who opened in two parts
   * is then counted in each part's unique opens.
   */
  windows: number;
  /** When someone last entered the Canvas, as Braze said at the read. */
  lastEntry: string | null;
  total: { entries: number; conversions: number };
  /** Braze's variants, keyed by its id. Empty when the Canvas has one path. */
  variants: Array<{ id: string; name: string; entries: number; conversions: number }>;
  steps: Array<{ id: string; name: string; conversions: number; messages: Record<string, ChannelStats> }>;
};

export type ResultsHeadline = {
  entries: number;
  conversions: number;
  /** Every channel's sends. */
  sent: number;
  /** Email only from here down: opens, clicks and unsubscribes are email ideas. Null when no step sent email. */
  delivered: number | null;
  opens: number | null;
  clicks: number | null;
  unsubscribes: number | null;
  conversionRate: number | null;
  openRate: number | null;
  clickRate: number | null;
  /**
   * The variant with the most conversions per entry, when two or more had
   * entries. Braze's REST API names no winner, so this is a comparison of the
   * counts, not a significance test.
   */
  leader: { name: string; rate: number } | null;
};

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const rate = (part: number | null, whole: number | null): number | null =>
  part === null || !whole ? null : part / whole;

/** Adds one field over the channels that pass `which`; null when none of them reported it. */
function field(summary: ResultsSummary, which: (channel: string) => boolean, name: string): number | null {
  const found = summary.steps.flatMap((s) =>
    Object.entries(s.messages)
      .filter(([channel, stats]) => which(channel) && typeof stats[name] === "number")
      .map(([, stats]) => stats[name]),
  );
  return found.length ? sum(found) : null;
}

const isEmail = (channel: string) => /email/i.test(channel);

export function headline(summary: ResultsSummary): ResultsHeadline {
  const sent = field(summary, () => true, "sent") ?? 0;
  const emailSent = field(summary, isEmail, "sent");
  // Unique where Braze gave it: an open rate counts people, not opens.
  const opens = field(summary, isEmail, "unique_opens") ?? field(summary, isEmail, "opens");
  const clicks = field(summary, isEmail, "unique_clicks") ?? field(summary, isEmail, "clicks");
  const delivered = field(summary, isEmail, "delivered");
  const base = delivered ?? emailSent;
  const ranked = summary.variants
    .filter((v) => v.entries > 0)
    .map((v) => ({ name: v.name, rate: v.conversions / v.entries }))
    .sort((a, b) => b.rate - a.rate);
  return {
    entries: summary.total.entries,
    conversions: summary.total.conversions,
    sent,
    delivered,
    opens,
    clicks,
    unsubscribes: field(summary, isEmail, "unsubscribes"),
    conversionRate: rate(summary.total.conversions, summary.total.entries),
    openRate: rate(opens, base),
    clickRate: rate(clicks, base),
    // A tie is not a lead.
    leader: ranked.length >= 2 && ranked[0].rate > ranked[1].rate ? ranked[0] : null,
  };
}

/** "4.2%", or "—" when there is nothing to divide. */
export const percent = (r: number | null): string =>
  r === null ? "—" : `${(r * 100).toFixed(r < 0.1 ? 1 : 0)}%`;

/* ------------------------------------------------------------------ sorting */

export const RESULT_SORTS = {
  newest: "Newest first",
  conversionRate: "Conversion rate",
  clickRate: "Click rate",
  openRate: "Open rate",
} as const;
export type ResultSort = keyof typeof RESULT_SORTS;

/** What a row of the example library carries of its campaign's results. */
export type RowResults = { conversionRate: number | null; clickRate: number | null; openRate: number | null; readAt: string };

/**
 * Highest rate first. Rows without the figure keep their order after those
 * with it; `newest` keeps the order they came in, which is newest first.
 */
export function sortByResults<T extends { results?: RowResults | null }>(rows: T[], by: ResultSort): T[] {
  if (by === "newest") return rows;
  const value = (r: T) => r.results?.[by] ?? null;
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((a, b) => (a.v === null ? (b.v === null ? a.i - b.i : 1) : b.v === null ? -1 : b.v - a.v || a.i - b.i))
    .map((x) => x.row);
}
