import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { OperatorClient, OperatorFailure } from "@/server/braze/operator";
import { campaignAtPreview, goodCopy, type Mods, type Role } from "./exception-campaign";

/**
 * A made-up Braze for the draft-Canvas tests: the REST reads the check uses
 * (Canvas list and details, email templates), held in memory, and a fake
 * Operator that "builds" by writing a Canvas into the same memory, the way the
 * real one changes the real workspace. Nothing here reaches a network.
 */

export type FakeStep = {
  id: string;
  name: string;
  channels: string[];
  next_step_ids: string[];
  messages?: Record<string, { channel: string; subject?: string; body: string; title?: string }>;
};
export type FakeCanvas = {
  name: string;
  draft: boolean;
  archived?: boolean;
  tags: string[];
  variants: Array<{ name: string; id: string; first_step_ids: string[] }>;
  steps: FakeStep[];
};

export const braze = {
  canvases: new Map<string, FakeCanvas>(),
  templates: new Map<string, { body: string }>(),
  calls: [] as string[],
};

export function resetBraze(): void {
  braze.canvases.clear();
  braze.templates.clear();
  braze.calls = [];
}

/** Stands in for `fetch`, answering the REST paths the check reads. */
export function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  braze.calls.push(call);
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  switch (call) {
    case "GET /canvas/list":
      return json({
        canvases: url.searchParams.get("page") === "0" ? [...braze.canvases].map(([id, c]) => ({ id, name: c.name, last_edited: "2026-12-20T10:00:00+00:00" })) : [],
      });
    case "GET /canvas/details": {
      const c = braze.canvases.get(url.searchParams.get("canvas_id") ?? "");
      return c ? json({ ...c, archived: c.archived ?? false, message: "success" }) : json({ message: "Canvas not found" }, 404);
    }
    case "GET /templates/email/info": {
      const t = braze.templates.get(url.searchParams.get("email_template_id") ?? "");
      return t ? json({ body: t.body }) : json({ message: "not found" }, 404);
    }
  }
  return json({ message: `unexpected ${call}` }, 500);
}

/** A one-variant Canvas whose message steps send these email bodies in order, with a Delay step between each. */
export function canvasSending(name: string, bodies: string[], over: Partial<FakeCanvas> = {}): FakeCanvas {
  const steps: FakeStep[] = [];
  bodies.forEach((body, i) => {
    if (i > 0) steps.push({ id: `delay-${i}`, name: `Delay ${i}`, channels: [], next_step_ids: [] });
    steps.push({ id: `msg-${i}`, name: `Send ${i}`, channels: ["email"], next_step_ids: [], messages: { [`v${i}`]: { channel: "email", subject: "Subject", body } } });
  });
  steps.forEach((s, i) => (s.next_step_ids = steps[i + 1] ? [steps[i + 1].id] : []));
  return { name, draft: true, tags: ["NordVPN"], variants: [{ name: "Variant 1", id: "variant-1", first_step_ids: steps.length ? [steps[0].id] : [] }], steps, ...over };
}

/**
 * The fake Operator. `build` decides what the job leaves in Braze when it
 * finishes; `polls` is how many looks it stays running for. A job that never
 * finishes stays running until cancelled.
 */
export const operator = {
  sent: [] as string[],
  cancelled: [] as string[],
  looks: 0,
  polls: 1,
  sendFails: null as OperatorFailure | null,
  never: false,
  build: (_instruction: string): void => {},
};

export function resetOperator(): void {
  Object.assign(operator, { sent: [], cancelled: [], looks: 0, polls: 1, sendFails: null, never: false, build: () => {} });
}

export const fakeOperator: OperatorClient = {
  async send(instruction) {
    if (operator.sendFails) return operator.sendFails;
    operator.sent.push(instruction);
    return { ok: true, jobId: `op-job-${operator.sent.length}` };
  },
  async result(jobId) {
    operator.looks++;
    if (operator.cancelled.includes(jobId)) return { ok: true, state: "cancelled", reply: "Cancelled." };
    if (operator.never || operator.looks <= operator.polls) return { ok: true, state: "running", reply: "Working on the Canvas steps." };
    operator.build(operator.sent[operator.sent.length - 1] ?? "");
    return { ok: true, state: "finished", reply: "I built the Canvas and saved it as a draft. Canvas id: whatever-I-say." };
  },
  async cancel(jobId) {
    operator.cancelled.push(jobId);
    return { ok: true };
  },
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Plants a real session row for one seeded person, as the other action tests do. */
export async function signIn(m: Mods, userId: string, jar: Map<string, string>): Promise<void> {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 864e5),
  });
  jar.clear();
  jar.set("cf_session", token);
}

/**
 * A campaign taken to Output through the real actions, with its one email
 * recorded as uploaded to the workspace and held by the fake Braze: the upload
 * itself has its own tests, and its assembly needs files this copy lacks.
 */
export async function campaignAtOutput(
  m: Mods,
  actAs: (role: Role) => Promise<void>,
  name: string,
  productId: string,
  workspaceId: string,
): Promise<{ id: string; template: string; body: string }> {
  const id = await campaignAtPreview(m, actAs, name, productId);
  await actAs("admin");
  const [item] = await m.copy.itemsForCampaign(id);
  await m.copy.saveCopyVersion({ contentItemId: item.id, payload: goodCopy() });
  await actAs("retention");
  await m.campaigns.moveCampaign(id, "COPY_REVIEW");
  await actAs("copywriter");
  await m.campaigns.moveCampaign(id, "OUTPUT", "Fine.");

  const template = `${name}-Main`;
  const body = `<html>\n  <body><p>Signed-off email of ${name}</p></body>\n</html>`;
  const templateId = `tpl-${name}`;
  braze.templates.set(templateId, { body });
  await m.db.insert(m.schema.brazeTemplates).values({
    campaignId: id,
    contentItemId: item.id,
    workspace: workspaceId,
    templateId,
    templateName: template,
    htmlHash: sha256(body),
    uploadedAt: new Date(),
  });
  return { id, template, body };
}

export const statusOf = async (m: Mods, id: string) =>
  (await m.db.query.campaigns.findFirst({ where: eq(m.schema.campaigns.id, id) }))?.status;
