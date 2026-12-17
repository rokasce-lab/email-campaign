/**
 * The subject and preheader inbox test: builds each picked combination of one
 * assembled email, checks everything, writes the test and all its messages
 * down, and only then sends them one at a time.
 *
 * A message is sent by whoever moves it from `queued` to `sending`, and
 * nothing moves it back. So a second click, a second tab, a timeout or a
 * restart can leave a message unsent or unknown, and never sends it again.
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { BrazeTestUser } from "@/lib/braze-test-users";
import { countRefusal, type Placement, type SendState } from "@/lib/inbox-placement";
import type { UserRole } from "@/lib/schemas/types";
import { db, type Tx } from "@/server/db";
import { campaigns, contentItems, contentVersions, inboxTestMessages, inboxTestRuns, users } from "@/server/db/schema";
import { currentBrief } from "@/server/actions/copy";
import { rendersForCampaign } from "@/server/actions/render";
import { getConfig } from "@/server/config";
import { inboxTestEmails, inboxTestPairs } from "@/server/export/inbox-test";
import { buildSend } from "@/server/render/build-send";
import { assemblyContext, emailItemsOf, resolveSend, sendsOf } from "@/server/render/send-inputs";
import { chosenSubject } from "@/server/templates/assemble";
import { insertEvent } from "@/server/workflow/event-row";
import { can, refusal } from "@/server/workflow/rights";
import { exportable, STATE_LABELS, type CampaignPosition } from "@/server/workflow/states";
import { findTransition } from "@/server/workflow/transitions";
import { recipientsRefusal, sendTestEmail, testSendConfig, uploadConnectionFor, type TestSendConfig } from "./test-send";
import { checkContentBlocks, emailsNotReady, hostImages, swapImages, unhostedImages } from "./upload";

/** A test with no sign of life for this long was cut off: one message waits 15 seconds at most. */
const INTERRUPTED_AFTER_MS = 2 * 60_000;

/** Takes the write lock before the first read, so what it read still holds when it writes. */
const WRITE = { behavior: "immediate" } as const;

export type InboxTestRequest = {
  requestId: string;
  renderId: string;
  subjects: string[];
  preheaders: string[];
  externalIds: string[];
};

export type InboxTestMessage = {
  id: string;
  subject: string;
  preheader: string;
  inbox: string;
  externalId: string;
  email: string;
  state: SendState;
  reason: string | null;
  placement: Placement;
  note: string;
  placedBy: string | null;
};

export type InboxTestRun = {
  id: string;
  contentItemId: string;
  emailLabel: string;
  workspace: string;
  sentBy: string;
  at: string;
  finished: boolean;
  messages: InboxTestMessage[];
};

export type InboxTestOutcome = { ok: false; message: string } | { ok: true; repeated: boolean; run: InboxTestRun };

type Render = Awaited<ReturnType<typeof rendersForCampaign>>[number];

/** Each assembled email with the subjects and preheaders a test of it may use. */
async function testableEmails(campaignId: string) {
  const [renders, brief] = await Promise.all([rendersForCampaign(campaignId), currentBrief(campaignId)]);
  return inboxTestPairs(await inboxTestEmails(renders, brief)).map((e) => ({
    render: e.render,
    label: [e.send, e.variant].filter(Boolean).join(" · ") || "Email",
    subjects: [...new Set(e.subjects)],
    preheaders: e.preheaders,
  }));
}

/* ----------------------------------------------------------------- sending */

export async function runInboxTest(
  campaignId: string,
  userId: string,
  config: TestSendConfig,
  request: InboxTestRequest,
): Promise<InboxTestOutcome> {
  const refuse = (message: string): InboxTestOutcome => ({ ok: false, message });
  const repeated = async (): Promise<InboxTestOutcome | null> => {
    const known = await db.query.inboxTestRuns.findFirst({ where: eq(inboxTestRuns.requestId, request.requestId) });
    if (!known) return null;
    const run = (await inboxTestRunsOf(campaignId)).find((r) => r.id === known.id);
    return run ? { ok: true, repeated: true, run } : refuse("Reload the page and try again.");
  };
  const before = await repeated();
  if (before) return before;

  const subjects = [...new Set(request.subjects)];
  const preheaders = [...new Set(request.preheaders)];
  const externalIds = [...new Set(request.externalIds)];
  const [emails, { brazeTestUsers }] = await Promise.all([testableEmails(campaignId), getConfig()]);
  const picked = emails.find((e) => e.render.id === request.renderId);
  if (!picked) return refuse("This email was assembled again since you opened the page. Reload and try again.");
  const unknownSubject = subjects.find((s) => !picked.subjects.includes(s));
  if (unknownSubject !== undefined) return refuse(`“${unknownSubject}” is not one of this email's subjects. Reload and try again.`);
  const unknownPreheader = preheaders.find((p) => !picked.preheaders.includes(p));
  if (unknownPreheader !== undefined)
    return refuse(`“${unknownPreheader || "(no preheader)"}” is not one of this email's preheaders. Reload and try again.`);
  const inboxes = brazeTestUsers.filter((u) => externalIds.includes(u.externalId));
  if (inboxes.length !== externalIds.length)
    return refuse("One of the picked inboxes is not on the list of test inboxes. Reload and try again.");
  const tooMany = countRefusal(subjects.length * preheaders.length * inboxes.length);
  if (tooMany) return refuse(tooMany);

  const notReady = emailsNotReady([picked.render], "test");
  if (notReady) return refuse(notReady);
  const upload = uploadConnectionFor(config);
  if ("error" in upload) return refuse(upload.error);
  const built = await buildCombinations(campaignId, picked.render, subjects, preheaders);
  if ("error" in built) return refuse(built.error);
  const blocks = await checkContentBlocks(upload, built.combinations, built.linkToken);
  if ("error" in blocks) return refuse(blocks.error);

  const wrongInbox = await recipientsRefusal(config, inboxes);
  if (wrongInbox) return refuse(wrongInbox);

  const hosted = await hostImages(upload, campaignId, built.combinations.map((c) => c.html));
  if ("error" in hosted) return refuse(hosted.error);
  const ready = built.combinations.map((c) => ({ ...c, html: swapImages(c.html, hosted.swaps) }));
  const unhosted = [...new Set(ready.flatMap((c) => unhostedImages(c.html)))];
  if (unhosted.length)
    return refuse(
      `${unhosted.map((src) => src.split("/").pop() || src).join(", ")} ${unhosted.length === 1 ? "is" : "are"} not on a public https address, so the test would show a broken image. Approve the image on the Visuals step, then assemble again.`,
    );

  const messages = ready.flatMap((c) => inboxes.map((inbox) => ({ ...c, inbox })));
  const saved = saveRun({
    campaignId,
    userId,
    requestId: request.requestId,
    contentItemId: picked.render.contentItemId,
    emailLabel: picked.label,
    htmlHash: picked.render.htmlHash,
    workspace: config.workspace,
    messages,
  });
  if (saved === "repeated") return (await repeated())!;
  if (saved === "busy") return refuse("A test of this campaign is already being sent. Wait until it finishes.");

  for (const [i, message] of messages.entries()) {
    const id = saved.messageIds[i];
    if (!claim(id)) return { ok: true, repeated: false, run: await runById(campaignId, saved.runId) };
    const outcome = await sendTestEmail(config, message.inbox.externalId, {
      subject: message.brazeSubject,
      html: message.html,
      plainText: message.plainText,
    });
    db.update(inboxTestMessages)
      .set(outcome)
      .where(and(eq(inboxTestMessages.id, id), eq(inboxTestMessages.state, "sending")))
      .run();
  }
  db.transaction((tx) => finish(tx, saved.runId, userId, false), WRITE);
  return { ok: true, repeated: false, run: await runById(campaignId, saved.runId) };
}

type Combination = {
  subject: string;
  preheader: string;
  /** The subject as Braze gets it, with its Liquid and translation tag. */
  brazeSubject: string;
  html: string;
  plainText: string;
  tokens: string[];
};

/** The picked email once per subject and preheader, each passing validation. The campaign's copy and renders stay as they are. */
async function buildCombinations(
  campaignId: string,
  render: Render,
  subjects: string[],
  preheaders: string[],
): Promise<{ error: string } | { combinations: Combination[]; linkToken: string }> {
  const [campaign, ctx, items] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    assemblyContext(campaignId),
    emailItemsOf(campaignId),
  ]);
  const changed = { error: "This email changed after it was assembled. Assemble again, then test." };
  const send = ctx && sendsOf(ctx.spec, items).find((s) => s.main.id === render.contentItemId);
  if (!campaign || !ctx || !send) return changed;
  const inputs = await resolveSend(ctx, send);
  if (!inputs.main || inputs.fingerprint !== render.inputsHash) return changed;
  const { copy } = inputs.main;

  const combinations: Combination[] = [];
  for (const subject of subjects)
    for (const preheader of preheaders) {
      const option = copy.subjectOptions.find((o) => o.text.trim() === subject) ?? copy.subjectOptions[0];
      const { result, report } = buildSend(ctx, campaign.slug, send, {
        templateKey: inputs.templateKey,
        copy: {
          ...copy,
          subjectOptions: [{ ...option, text: subject }],
          subjectChosen: 0,
          preheader: { ...copy.preheader, text: preheader },
        },
        dpCopy: inputs.dp?.copy ?? null,
        disclaimer: inputs.disclaimer,
      });
      if (!report.ok)
        return {
          error: `The email with the subject “${subject}” and ${preheader ? `the preheader “${preheader}”` : "no preheader"} fails validation: ${report.errors[0].detail}`,
        };
      combinations.push({
        subject,
        preheader,
        brazeSubject: result.subject,
        html: result.html,
        plainText: result.plainText,
        tokens: result.braze?.tokens ?? [],
      });
    }
  return { combinations, linkToken: ctx.plan?.linkSuffix ?? "" };
}

/** Writes the whole test down before anything is sent, unless this request already did or another test is still open. */
function saveRun(args: {
  campaignId: string;
  userId: string;
  requestId: string;
  contentItemId: string;
  emailLabel: string;
  htmlHash: string;
  workspace: string;
  messages: Array<{ subject: string; preheader: string; inbox: BrazeTestUser }>;
}): "repeated" | "busy" | { runId: string; messageIds: string[] } {
  const { userId, messages, ...run } = args;
  return db.transaction((tx) => {
    if (tx.select().from(inboxTestRuns).where(eq(inboxTestRuns.requestId, args.requestId)).get()) return "repeated";
    settleInterrupted(tx, args.campaignId);
    if (openRun(tx, args.campaignId)) return "busy";
    const { id: runId } = tx
      .insert(inboxTestRuns)
      .values({ ...run, sentBy: userId })
      .returning({ id: inboxTestRuns.id })
      .get();
    const messageIds = messages.map(
      (m, position) =>
        tx
          .insert(inboxTestMessages)
          .values({
            runId,
            position,
            subject: m.subject,
            preheader: m.preheader,
            recipientLabel: m.inbox.label,
            externalId: m.inbox.externalId,
            email: m.inbox.email,
          })
          .returning({ id: inboxTestMessages.id })
          .get().id,
    );
    insertEvent(tx, {
      campaignId: args.campaignId,
      actorId: userId,
      type: "braze.test_send_started",
      payload: { runId, email: args.emailLabel, workspace: args.workspace, messages: messages.length },
    });
    return { runId, messageIds };
  }, WRITE);
}

/** True for the one caller that may send this message. */
const claim = (messageId: string): boolean =>
  db
    .update(inboxTestMessages)
    .set({ state: "sending", attemptedAt: new Date() })
    .where(and(eq(inboxTestMessages.id, messageId), eq(inboxTestMessages.state, "queued")))
    .run().changes === 1;

const openRun = (tx: Tx, campaignId: string) =>
  tx
    .select()
    .from(inboxTestRuns)
    .where(and(eq(inboxTestRuns.campaignId, campaignId), isNull(inboxTestRuns.finishedAt)))
    .get();

function finish(tx: Tx, runId: string, actorId: string, interrupted: boolean): void {
  const [run] = tx
    .update(inboxTestRuns)
    .set({ finishedAt: new Date() })
    .where(and(eq(inboxTestRuns.id, runId), isNull(inboxTestRuns.finishedAt)))
    .returning()
    .all();
  if (!run) return;
  const states = tx.select({ state: inboxTestMessages.state }).from(inboxTestMessages).where(eq(inboxTestMessages.runId, runId)).all();
  const count = (state: SendState) => states.filter((m) => m.state === state).length;
  insertEvent(tx, {
    campaignId: run.campaignId,
    actorId,
    type: "braze.test_send_finished",
    payload: {
      runId,
      email: run.emailLabel,
      workspace: run.workspace,
      accepted: count("accepted"),
      failed: count("failed"),
      unknown: count("unknown"),
      ...(interrupted && { interrupted }),
    },
  });
}

/** Closes a test the app stopped in the middle of. What was not sent stays unsent. */
function settleInterrupted(tx: Tx, campaignId: string): void {
  const run = openRun(tx, campaignId);
  if (!run) return;
  const messages = tx.select().from(inboxTestMessages).where(eq(inboxTestMessages.runId, run.id)).all();
  const lastSign = Math.max(run.createdAt.getTime(), ...messages.map((m) => m.attemptedAt?.getTime() ?? 0));
  if (Date.now() - lastSign <= INTERRUPTED_AFTER_MS) return;
  const settle = (from: SendState, to: SendState, reason: string) =>
    tx
      .update(inboxTestMessages)
      .set({ state: to, reason })
      .where(and(eq(inboxTestMessages.runId, run.id), eq(inboxTestMessages.state, from)))
      .run();
  settle("sending", "unknown", "The app stopped while sending this one. It may have been sent.");
  settle("queued", "failed", "The app stopped before this one. It was not sent.");
  finish(tx, run.id, run.sentBy, true);
}

/* ----------------------------------------------------------------- reading */

/** A campaign's tests, newest first. */
export async function inboxTestRunsOf(campaignId: string): Promise<InboxTestRun[]> {
  const runs = await db
    .select({ run: inboxTestRuns, sentBy: users.name })
    .from(inboxTestRuns)
    .innerJoin(users, eq(users.id, inboxTestRuns.sentBy))
    .where(eq(inboxTestRuns.campaignId, campaignId))
    // created_at is to the second, so two tests could tie on it.
    .orderBy(desc(sql`${inboxTestRuns}.rowid`));
  if (runs.length === 0) return [];
  const placer = alias(users, "placer");
  const messages = await db
    .select({ message: inboxTestMessages, placedBy: placer.name })
    .from(inboxTestMessages)
    .leftJoin(placer, eq(placer.id, inboxTestMessages.placedBy))
    .where(inArray(inboxTestMessages.runId, runs.map((r) => r.run.id)))
    .orderBy(asc(inboxTestMessages.position));
  return runs.map(({ run, sentBy }) => ({
    id: run.id,
    contentItemId: run.contentItemId,
    emailLabel: run.emailLabel,
    workspace: run.workspace,
    sentBy,
    at: run.createdAt.toISOString(),
    finished: run.finishedAt !== null,
    messages: messages
      .filter((m) => m.message.runId === run.id)
      .map(({ message: m, placedBy }) => ({
        id: m.id,
        subject: m.subject,
        preheader: m.preheader,
        inbox: m.recipientLabel,
        externalId: m.externalId,
        email: m.email,
        state: m.state,
        reason: m.reason,
        placement: m.placement,
        note: m.note ?? "",
        placedBy,
      })),
  }));
}

const runById = async (campaignId: string, runId: string): Promise<InboxTestRun> =>
  (await inboxTestRunsOf(campaignId)).find((r) => r.id === runId)!;

/** What "Use this subject" does for this person now. */
export type SubjectPlan =
  | { kind: "refused"; reason: string }
  /** `pick` changes the copy; `ask` leaves the copy editor a comment. `reopens` sends the campaign back to the copy first. */
  | { kind: "pick" | "ask"; reopens: boolean };

export function planUseSubject(at: CampaignPosition, role: UserRole): SubjectPlan {
  const reopens = at.status === "OUTPUT" && Boolean(findTransition(at, "COPY_REVIEW", role));
  const then: CampaignPosition = reopens ? { status: "COPY_REVIEW", paused: false } : at;
  if (can(then, role, "edit")) return { kind: "pick", reopens };
  if (can(then, role, "comment")) return { kind: "ask", reopens };
  return { kind: "refused", reason: refusal(at, "edit", role) };
}

export type InboxTestView = {
  /** For the next test. A new one comes with every load of the page. */
  requestId: string;
  /** Why no test can be sent now; null when one can. */
  closed: string | null;
  workspace: string | null;
  sender: string | null;
  emails: Array<{ renderId: string; label: string; subjects: string[]; preheaders: string[]; notReady: string | null }>;
  inboxes: BrazeTestUser[];
  runs: InboxTestRun[];
  /** The subject each email's copy has picked now, by item. */
  chosen: Record<string, string>;
  useSubject: SubjectPlan;
};

/** Everything the Output panel shows; null when there is nothing to show. Calls nothing in Braze. */
export async function inboxTestView(campaignId: string, at: CampaignPosition, role: UserRole): Promise<InboxTestView | null> {
  db.transaction((tx) => settleInterrupted(tx, campaignId), WRITE);
  const runs = await inboxTestRunsOf(campaignId);
  if (!exportable(at) && runs.length === 0) return null;
  const [emails, { brazeTestUsers }, versions] = await Promise.all([
    testableEmails(campaignId),
    getConfig(),
    db
      .select({ itemId: contentItems.id, payload: contentVersions.payload })
      .from(contentItems)
      .innerJoin(contentVersions, eq(contentVersions.id, contentItems.currentVersionId))
      .where(and(eq(contentItems.campaignId, campaignId), eq(contentItems.channel, "email"))),
  ]);
  const config = testSendConfig();
  const upload = "error" in config ? config : uploadConnectionFor(config);
  const closed = !exportable(at)
    ? at.paused
      ? "The campaign is paused. Resume it to send a test."
      : `The campaign is at ${STATE_LABELS[at.status]}. A test can be sent at the Output step.`
    : "error" in upload
      ? upload.error
      : brazeTestUsers.length === 0
        ? "There are no test inboxes yet. An admin can add them under Admin, Braze."
        : emails.length === 0
          ? "Assemble the emails first."
          : null;
  return {
    requestId: crypto.randomUUID(),
    closed,
    workspace: "error" in config ? null : config.workspace,
    sender: "error" in config ? null : config.from,
    emails: emails.map((e) => ({
      renderId: e.render.id,
      label: e.label,
      subjects: e.subjects,
      preheaders: e.preheaders,
      notReady: emailsNotReady([e.render], "test"),
    })),
    inboxes: brazeTestUsers,
    runs,
    chosen: Object.fromEntries(
      versions.flatMap((v) => (v.payload.channel === "email" ? [[v.itemId, chosenSubject(v.payload).trim()]] : [])),
    ),
    useSubject: planUseSubject(at, role),
  };
}
