/**
 * Keeping derived notification copy in step with the email it came from.
 *
 * This is the other half of "pre-filled and overridable". `subjectOptions`
 * holds up to three options and `subjectChosen` is picked *after* generation,
 * so deriving the push title once from option 0 and never again means a
 * copywriter who selects option 2 ships a push notification quoting the option
 * they rejected. Nothing in the UI would tell them.
 *
 * Only fields that are still derived move: `source === "derived"`, not locked,
 * and pointing at a path that actually changed. A field the copywriter has
 * edited has had its `derivedFrom` cleared by `applyHumanLocks`, which is
 * exactly the record that they meant to override it.
 *
 * Versions are written eagerly rather than resolved lazily at read time,
 * because approvals pin exact version ids and the QA diff compares bytes. A
 * notification whose rendered text changed without a new version would break
 * that contract silently.
 */
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/server/db";
import { contentItems, contentVersions } from "@/server/db/schema";
import { walkFields, type CopyPayload } from "@/lib/schemas/copy";
import { axesFor, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import type { BlockKind } from "@/lib/schemas/blocks";
import { draftNotifications } from "@/lib/schemas/copy-draft";
import { DEFAULT_BLOCK_LIMITS } from "@/lib/schemas/field-registry";
import { deriveNotification } from "@/lib/schemas/inflate";
import { decodeVariantKey, encodeVariantKey, variantTuples } from "@/lib/schemas/variant-key";
import { covers } from "./resolve-draft";
import { writeCopyVersion } from "./write-version";

export type Rederived = {
  contentItemId: string;
  block: string;
  fieldPath: string;
  from: string;
  text: string;
};

/** Reads a dotted path out of a payload's fields. */
const textAt = (payload: CopyPayload, path: string): string | undefined =>
  walkFields(payload).find((f) => f.path === path)?.field.text;

/**
 * Recomputes every still-derived field on the notification siblings of one
 * email item, and writes a new version for each sibling that changed.
 *
 * Returns what moved, so the caller can say so rather than leaving the
 * copywriter to notice.
 */
export async function rederiveSiblings(args: {
  emailItemId: string;
  actorId: string;
  brief: BriefPayload;
}): Promise<Rederived[]> {
  const email = await db.query.contentItems.findFirst({
    where: eq(contentItems.id, args.emailItemId),
  });
  if (!email || email.channel !== "email" || !email.currentVersionId) return [];

  const emailVersion = await db.query.contentVersions.findFirst({
    where: eq(contentVersions.id, email.currentVersionId),
  });
  if (!emailVersion) return [];
  const source = emailVersion.payload;
  if (source.channel !== "email") return [];

  // The chosen subject is what a push title derives from, and switching it is
  // the whole reason this function exists.
  const chosen = source.subjectChosen ?? 0;

  const siblings = await db.query.contentItems.findMany({
    where: and(
      eq(contentItems.campaignId, email.campaignId),
      eq(contentItems.touchpointKey, email.touchpointKey),
      ne(contentItems.channel, "email"),
    ),
  });

  const moved: Rederived[] = [];
  const touchpoint = touchpointsFor(args.brief).find((t) => t.key === email.touchpointKey);
  const tuples = variantTuples(axesFor(args.brief));

  for (const sibling of siblings) {
    // A notification block may split on fewer axes than the email. Several
    // emails then cover it, Main and DP among them; it inherits from the first
    // in declared order, never from whichever was saved last.
    const parent = tuples.find((t) => covers(t, decodeVariantKey(sibling.variantKey)));
    if (!parent || encodeVariantKey(parent) !== email.variantKey) continue;

    // Nothing written yet: an email written by hand, with no AI draft to fill
    // the other channels. They start from the email the same way a draft's do.
    if (!sibling.currentVersionId) {
      const block = sibling.channel as Exclude<BlockKind, "email">;
      const config = touchpoint?.blocks.find((b) => b.kind === block);
      const first = deriveNotification({
        block,
        email: source,
        notif: draftNotifications.parse({}),
        limits: {
          titleLimit: config?.titleLimit ?? DEFAULT_BLOCK_LIMITS[block].titleLimit,
          bodyLimit: config?.bodyLimit ?? DEFAULT_BLOCK_LIMITS[block].bodyLimit,
        },
        urlRef: touchpoint?.urlRef || undefined,
      });
      // A slide-up has nothing to take from the email. An empty version would
      // read as copy someone wrote, so it stays unwritten.
      if (walkFields(first).every((f) => f.field.text.trim() === "")) continue;
      await writeCopyVersion({
        contentItemId: sibling.id,
        payload: first,
        brief: args.brief,
        authorType: "ai",
        authorUserId: null,
        actorId: args.actorId,
        changeSummary: "Started from the email",
      });
      for (const { path, field } of walkFields(first))
        if (field.source === "derived" && field.derivedFrom)
          moved.push({ contentItemId: sibling.id, block: sibling.channel, fieldPath: path, from: field.derivedFrom, text: field.text });
      continue;
    }

    const current = await db.query.contentVersions.findFirst({
      where: eq(contentVersions.id, sibling.currentVersionId),
    });
    if (!current) continue;

    const next = structuredClone(current.payload) as CopyPayload;
    const changes: Rederived[] = [];

    for (const { path, field } of walkFields(next)) {
      if (field.source !== "derived" || field.locked || !field.derivedFrom)
        continue;

      // `subjectOptions.N` re-points at whichever option is chosen now.
      const from = field.derivedFrom.startsWith("subjectOptions.")
        ? `subjectOptions.${chosen}`
        : field.derivedFrom;

      const fresh = textAt(source, from);
      if (fresh === undefined || fresh === field.text) continue;

      field.text = fresh;
      field.derivedFrom = from;
      changes.push({
        contentItemId: sibling.id,
        block: sibling.channel,
        fieldPath: path,
        from,
        text: fresh,
      });
    }

    if (changes.length === 0) continue;

    await writeCopyVersion({
      contentItemId: sibling.id,
      payload: next,
      brief: args.brief,
      authorType: "ai",
      authorUserId: null,
      actorId: args.actorId,
      changeSummary: `Re-derived from the email (${changes
        .map((c) => c.fieldPath)
        .join(", ")})`,
    });
    moved.push(...changes);
  }

  return moved;
}
