/**
 * The inbox test's vocabulary and sums, shared by the Output panel and the
 * server so the limit and the counts can't differ between them.
 */

/** The most emails one test sends. */
export const MAX_TEST_EMAILS = 60;

export const SEND_STATES = ["queued", "sending", "accepted", "failed", "unknown"] as const;
export type SendState = (typeof SEND_STATES)[number];

export const PLACEMENTS = ["not_checked", "primary", "promotions", "spam", "not_received"] as const;
export type Placement = (typeof PLACEMENTS)[number];

export const PLACEMENT_LABELS: Record<Placement, string> = {
  not_checked: "Not checked",
  primary: "Primary",
  promotions: "Promotions",
  spam: "Spam",
  not_received: "Not received",
};

/** Where a message landed can be recorded only when Braze took it, or may have. */
export const placeable = (state: SendState): boolean => state === "accepted" || state === "unknown";

/** Why this many emails can't be sent in one test; null when they can. */
export const countRefusal = (count: number): string | null =>
  count < 1
    ? "Pick at least one subject, one preheader and one inbox."
    : count > MAX_TEST_EMAILS
      ? `That is ${count} emails. One test sends at most ${MAX_TEST_EMAILS}. Pick fewer subjects, preheaders or inboxes.`
      : null;

type Message = { subject: string; preheader: string; state: SendState; placement: Placement };

export type TallyRow = {
  subject: string;
  /** null on the row that sums a subject over its preheaders. */
  preheader: string | null;
  counts: Record<Placement, number>;
  /** Braze refused these, so they are in no placement's count. */
  failed: number;
};

/** Counts only, in the order the messages come: the team reads them and decides. */
export function tally(messages: Message[]): { bySubject: TallyRow[]; byPair: TallyRow[] } {
  const bySubject = new Map<string, TallyRow>();
  const byPair = new Map<string, TallyRow>();
  const rowIn = (rows: Map<string, TallyRow>, subject: string, preheader: string | null): TallyRow => {
    const key = JSON.stringify([subject, preheader]);
    const row = rows.get(key) ?? {
      subject,
      preheader,
      counts: { not_checked: 0, primary: 0, promotions: 0, spam: 0, not_received: 0 },
      failed: 0,
    };
    rows.set(key, row);
    return row;
  };
  for (const m of messages)
    for (const row of [rowIn(bySubject, m.subject, null), rowIn(byPair, m.subject, m.preheader)]) {
      if (m.state === "failed") row.failed += 1;
      else if (placeable(m.state)) row.counts[m.placement] += 1;
    }
  return { bySubject: [...bySubject.values()], byPair: [...byPair.values()] };
}

/** How many of the picked emails Braze already accepted in an earlier test: the same subject, preheader and inbox. */
export function alreadyAccepted(
  earlier: Array<{ subject: string; preheader: string; externalId: string; state: SendState }>,
  picked: { subjects: string[]; preheaders: string[]; externalIds: string[] },
): number {
  const seen = new Set(
    earlier
      .filter(
        (m) =>
          m.state === "accepted" &&
          picked.subjects.includes(m.subject) &&
          picked.preheaders.includes(m.preheader) &&
          picked.externalIds.includes(m.externalId),
      )
      .map((m) => JSON.stringify([m.subject, m.preheader, m.externalId])),
  );
  return seen.size;
}
