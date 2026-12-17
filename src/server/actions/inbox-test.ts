"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { errorMessage } from "@/lib/error-message";
import { PLACEMENTS, SEND_STATES, placeable } from "@/lib/inbox-placement";
import type { EmailCopy } from "@/lib/schemas/copy";
import { requireUser } from "@/server/auth";
import { allowedAtOutput, brazeRoleRefusal } from "@/server/braze/allowed";
import { planUseSubject, runInboxTest, type InboxTestOutcome } from "@/server/braze/inbox-test";
import { testSendConfig } from "@/server/braze/test-send";
import { db } from "@/server/db";
import { campaigns, comments, contentItems, contentVersions, inboxTestMessages, inboxTestRuns } from "@/server/db/schema";
import { logEvent } from "@/server/workflow/engine";
import { insertEvent } from "@/server/workflow/event-row";
import { positionOf } from "@/server/workflow/states";
import { tryMoveCampaign } from "./campaigns";
import { addComment } from "./comments";
import { saveCopyVersion } from "./copy";

const request = z.object({
  requestId: z.string().min(1).max(100),
  renderId: z.string().min(1),
  subjects: z.array(z.string()).max(100),
  preheaders: z.array(z.string()).max(100),
  externalIds: z.array(z.string()).max(100),
});

/** Sends the picked subjects and preheaders of one assembled email to the picked test inboxes, each once. */
export async function sendInboxTest(campaignId: string, input: z.input<typeof request>): Promise<InboxTestOutcome> {
  const config = testSendConfig();
  const who = await allowedAtOutput(campaignId, "send an inbox test");
  if ("refused" in who) return { ok: false, message: "error" in config ? config.error : who.refused };
  const parsed = request.safeParse(input);
  const outcome: InboxTestOutcome =
    "error" in config
      ? { ok: false, message: config.error }
      : parsed.success
        ? await runInboxTest(campaignId, who.userId, config, parsed.data)
        : { ok: false, message: "That request isn't valid. Reload the page and try again." };
  if (!outcome.ok)
    await logEvent({ campaignId, actorId: who.userId, type: "braze.test_send_refused", payload: { message: outcome.message } });
  return outcome;
}

const result = z.object({ placement: z.enum(PLACEMENTS), note: z.string().trim().max(500, "Keep the note under 500 characters.") });

export type Done = { ok: true } | { ok: false; message: string };

/** Where one test email landed, as someone saw it in the inbox. */
export async function recordPlacement(messageId: string, input: z.input<typeof result>): Promise<Done> {
  const user = await requireUser();
  const refused = brazeRoleRefusal(user, "record where a test email landed");
  if (refused) return { ok: false, message: refused };
  const parsed = result.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "That result isn't valid." };
  const { placement, note } = parsed.data;
  return db.transaction((tx): Done => {
    const found = tx
      .select({ message: inboxTestMessages, campaignId: inboxTestRuns.campaignId, email: inboxTestRuns.emailLabel })
      .from(inboxTestMessages)
      .innerJoin(inboxTestRuns, eq(inboxTestRuns.id, inboxTestMessages.runId))
      .where(eq(inboxTestMessages.id, messageId))
      .get();
    if (!found) return { ok: false, message: "That test email is not here any more. Reload the page." };
    const { changes } = tx
      .update(inboxTestMessages)
      .set({ placement, note: note || null, placedBy: user.id, placedAt: new Date() })
      .where(and(eq(inboxTestMessages.id, messageId), inArray(inboxTestMessages.state, SEND_STATES.filter(placeable))))
      .run();
    if (changes !== 1) return { ok: false, message: "This email was not sent, so there is nowhere it could have landed." };
    insertEvent(tx, {
      campaignId: found.campaignId,
      actorId: user.id,
      type: "braze.test_placement_recorded",
      payload: { messageId, email: found.email, inbox: found.message.recipientLabel, placement, hasNote: note !== "" },
    });
    return { ok: true };
  });
}

export type UseSubjectOutcome = { ok: boolean; message: string };

/**
 * Makes a tested subject the email's subject. The copy is read only at
 * Output, so this takes the team's own way round: it reopens the copy, then
 * picks the subject, or asks the copy editor to where this person can't.
 */
export async function useTestedSubject(campaignId: string, contentItemId: string, subject: string): Promise<UseSubjectOutcome> {
  const user = await requireUser();
  const no = (message: string): UseSubjectOutcome => ({ ok: false, message });
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!campaign) return no("Campaign not found.");
  const item = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, contentItemId), eq(contentItems.campaignId, campaignId)),
  });
  const version = item?.currentVersionId
    ? await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, item.currentVersionId) })
    : null;
  if (!item || version?.payload.channel !== "email") return no("This email is no longer part of the campaign.");
  const copy: EmailCopy = version.payload;
  const isIt = (text: string | undefined) => text?.trim() === subject.trim();
  if (isIt(copy.subjectOptions[copy.subjectChosen]?.text)) return { ok: true, message: "This is already the subject of this email. Nothing changed." };
  const option = copy.subjectOptions.findIndex((o) => isIt(o.text));
  if (option < 0) return no("This subject is no longer an option in the copy, so it can't be picked. Nothing changed.");

  const plan = planUseSubject(positionOf(campaign), user.role);
  if (plan.kind === "refused") return no(plan.reason);
  if (plan.reopens) {
    const move = await tryMoveCampaign(campaignId, "COPY_REVIEW", `Use the subject “${subject}” after the inbox test`);
    if (!move.ok) return no(move.reason);
  }
  const reopened = plan.reopens ? "The copy is reopened. " : "";
  try {
    if (plan.kind === "pick") {
      await saveCopyVersion({
        contentItemId,
        payload: { ...copy, subjectChosen: option },
        changeSummary: "Picked the subject after the inbox test",
      });
      return { ok: true, message: `${reopened}“${subject}” is now the subject. Sign off the copy and assemble again before sending.` };
    }
    const body = `Please pick this subject: “${subject}”. We chose it after the inbox test.`;
    const fieldPath = `subjectOptions.${option}`;
    const asked = await db.query.comments.findFirst({
      where: and(eq(comments.targetId, version.id), eq(comments.fieldPath, fieldPath), eq(comments.body, body), isNull(comments.resolvedAt)),
    });
    if (asked) return { ok: true, message: `${reopened}The copy editor already has a comment asking for this subject.` };
    await addComment({ campaignId, targetType: "content_version", targetId: version.id, fieldPath, body });
    return { ok: true, message: `${reopened}A comment asks the copy editor to pick “${subject}”. They pick it, resolve the comment and sign off the copy.` };
  } catch (e) {
    return no(
      plan.reopens
        ? `The copy is reopened, but the subject was not changed: ${errorMessage(e)} Pick “${subject}” on the Copywriter review step, or ask the copy editor to.`
        : `The subject was not changed: ${errorMessage(e)}`,
    );
  }
}
