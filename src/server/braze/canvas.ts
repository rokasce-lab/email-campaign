import { rulesFor } from "@/lib/rules/team-rules";
import { and, eq } from "drizzle-orm";
import { getConfig } from "@/server/config";
import { nameLimits } from "@/lib/spec/rules";
import { builtChannelsOf, CHANNEL_LABELS, type Channel } from "@/lib/spec/schema";
import { db } from "@/server/db";
import { brazeBlocks, brazeCanvases, brazeTemplates, campaigns } from "@/server/db/schema";
import { currentSpec } from "@/server/actions/copy";
import { envFlag } from "@/server/env";
import { brazeCall, brazeError, requireBraze, type BrazeConfig, type BrazeTarget } from "./client";

/**
 * Ties a campaign to the Braze Canvas that sends it.
 *
 * Braze's API cannot build a Canvas or change a step's message. It can list
 * and read them, and copy one. So the app records which Canvas a campaign
 * became (the id reporting is filtered by), shows what that Canvas holds
 * beside what the campaign asked for, and can start it as a copy of a base
 * Canvas. A copy must come back as a draft; one that does not is reported
 * loudly, because a launched Canvas can send.
 */

export type CanvasSummary = { id: string; name: string; lastEdited: string | null };

export type CanvasView = {
  id: string;
  name: string;
  /** Not launched yet. */
  draft: boolean;
  archived: boolean;
  steps: Array<{ name: string; channels: string[] }>;
  /** Channels the campaign has that no step of the Canvas sends. */
  missing: string[];
};

export type CanvasOutcome =
  | { ok: false; message: string }
  | {
      ok: true;
      workspace: string;
      canvas: CanvasView;
      copied: boolean;
      warnings: string[];
      /** What the step check found right, such as every email step sending one of the campaign's emails. */
      notes: string[];
    };

/** One message of one step, as Braze returns it. Stays on the server: email bodies are large. */
type StepContent = { step: string; channel: string; subject: string | null; body: string };

const PAGE = 100;
const MAX_PAGES = 20;

/** Copying is a write that makes something launchable, so it is opt-in. */
export const canvasCopyEnabled = (): boolean => {
  try {
    return envFlag("BRAZE_CANVAS_DUPLICATE", false);
  } catch {
    return false;
  }
};

export async function listCanvases(target: BrazeTarget): Promise<{ canvases: CanvasSummary[] } | { error: string }> {
  const config = requireBraze(target);
  if ("error" in config) return config;
  const canvases: CanvasSummary[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const reply = await brazeCall(config, "GET", "/canvas/list", {
      query: { page, include_archived: "false", sort_direction: "desc" },
    });
    if (reply.status !== 200) return { error: brazeError(reply) };
    const rows = (reply.body.canvases as Array<Record<string, unknown>> | undefined) ?? [];
    for (const row of rows)
      if (typeof row.id === "string" && typeof row.name === "string")
        canvases.push({ id: row.id, name: row.name, lastEdited: typeof row.last_edited === "string" ? row.last_edited : null });
    if (rows.length < PAGE) break;
  }
  return { canvases };
}

/** What Braze calls the channel of a step, for each channel the app writes. The UCP banner is not sent by Braze. */
const SENT_BY: Partial<Record<Channel, RegExp>> = {
  email: /email/i,
  push: /push/i,
  modal: /in_?app/i,
  slide_up: /in_?app/i,
  content_card: /content_?card/i,
};

async function readCanvas(
  config: BrazeConfig,
  canvasId: string,
  channels: Channel[],
): Promise<{ view: CanvasView; contents: StepContent[] } | { error: string }> {
  const reply = await brazeCall(config, "GET", "/canvas/details", { query: { canvas_id: canvasId } });
  if (reply.status !== 200) return { error: brazeError(reply) };
  const raw = (reply.body.steps as Array<Record<string, unknown>> | undefined) ?? [];
  const steps = raw.map((s) => ({
    name: typeof s.name === "string" ? s.name : "Step",
    channels: Array.isArray(s.channels) ? s.channels.filter((c): c is string => typeof c === "string") : [],
  }));
  // A step's messages come keyed by message variation id.
  const contents = raw.flatMap((s, i) =>
    Object.values((s.messages as Record<string, Record<string, unknown>> | undefined) ?? {}).map((m) => ({
      step: steps[i].name,
      channel: typeof m.channel === "string" ? m.channel : "",
      subject: typeof m.subject === "string" ? m.subject : null,
      body: typeof m.body === "string" ? m.body : "",
    })),
  );
  const sent = steps.flatMap((s) => s.channels);
  return {
    view: {
      id: canvasId,
      name: typeof reply.body.name === "string" ? reply.body.name : canvasId,
      draft: reply.body.draft === true,
      archived: reply.body.archived === true,
      steps,
      missing: channels.filter((c) => SENT_BY[c] && !sent.some((s) => SENT_BY[c]!.test(s))).map((c) => CHANNEL_LABELS[c]),
    },
    contents,
  };
}

const blocksIn = (text: string): string[] => [...new Set([...text.matchAll(/content_blocks\.\$\{([^}]+)\}/g)].map((m) => m[1]))];
/** Braze may reflow an email when it is placed in a step; compare the words and tags, not the whitespace. */
const sameEmail = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Checks each step against the emails this campaign uploaded to the
 * workspace, as Braze holds them: an email step that sends something else is
 * a leftover from the template; an uploaded email no step sends is not wired
 * up yet; a content block nothing of this campaign uses is likely the
 * template's too.
 */
async function checkSteps(
  config: BrazeConfig,
  campaignId: string,
  contents: StepContent[],
): Promise<{ warnings: string[]; notes: string[] }> {
  const [uploaded, appBlock] = await Promise.all([
    db.query.brazeTemplates.findMany({
      where: and(eq(brazeTemplates.campaignId, campaignId), eq(brazeTemplates.workspace, config.workspaceId)),
    }),
    db.query.brazeBlocks.findFirst({
      where: and(eq(brazeBlocks.campaignId, campaignId), eq(brazeBlocks.workspace, config.workspaceId)),
    }),
  ]);
  if (uploaded.length === 0)
    return { warnings: [], notes: [`Upload this campaign's emails to ${config.workspace}, then press Check to compare the Canvas steps with them.`] };

  const ours: Array<{ name: string; body: string }> = [];
  for (const t of uploaded) {
    const reply = await brazeCall(config, "GET", "/templates/email/info", { query: { email_template_id: t.templateId } });
    if (reply.status !== 200)
      return { warnings: [`Couldn't read the uploaded email "${t.templateName}" back from ${config.workspace}: ${brazeError(reply)}`], notes: [] };
    ours.push({ name: t.templateName, body: typeof reply.body.body === "string" ? reply.body.body : "" });
  }
  const byBody = new Map(ours.map((o) => [sameEmail(o.body), o.name]));
  const allowed = new Set([...ours.flatMap((o) => blocksIn(o.body)), ...(appBlock ? [appBlock.blockName] : [])]);

  const warnings: string[] = [];
  const used = new Set<string>();
  for (const c of contents) {
    if (/email/i.test(c.channel)) {
      const name = byBody.get(sameEmail(c.body));
      if (name) used.add(name);
      else
        warnings.push(
          `Step "${c.step}" sends an email that isn't one of this campaign's${c.subject ? ` (subject "${c.subject.slice(0, 60)}")` : ""}. Pick the uploaded template in Braze.`,
        );
      continue;
    }
    for (const block of blocksIn(c.body).filter((b) => !allowed.has(b)))
      warnings.push(`Step "${c.step}" names the content block ${block}, which this campaign doesn't use.`);
  }
  for (const o of ours.filter((o) => !used.has(o.name))) warnings.push(`The uploaded email "${o.name}" isn't sent by any step yet.`);

  return {
    warnings,
    notes: warnings.length ? [] : [`Every email step sends one of this campaign's ${ours.length} uploaded emails, and each is used.`],
  };
}

async function channelsOf(campaignId: string): Promise<Channel[]> {
  const spec = await currentSpec(campaignId);
  return spec ? builtChannelsOf(spec) : ["email"];
}

async function remember(campaignId: string, config: BrazeConfig, canvas: CanvasView): Promise<void> {
  const where = and(eq(brazeCanvases.campaignId, campaignId), eq(brazeCanvases.workspace, config.workspaceId));
  const linkedAt = new Date();
  if (await db.query.brazeCanvases.findFirst({ where }))
    await db.update(brazeCanvases).set({ canvasId: canvas.id, canvasName: canvas.name, linkedAt }).where(where);
  else
    await db.insert(brazeCanvases).values({ campaignId, workspace: config.workspaceId, canvasId: canvas.id, canvasName: canvas.name, linkedAt });
}

const warningsFor = (canvas: CanvasView): string[] => [
  ...(canvas.archived ? ["This Canvas is archived in Braze."] : []),
  ...(canvas.missing.length ? [`No step of this Canvas sends: ${canvas.missing.join(", ")}.`] : []),
];

/** Records an existing Canvas as this campaign's, after reading it from Braze. */
export async function linkCanvas(campaignId: string, target: BrazeTarget, canvasId: string): Promise<CanvasOutcome> {
  const config = requireBraze(target);
  if ("error" in config) return { ok: false, message: config.error };
  const id = canvasId.trim();
  if (!id) return { ok: false, message: "Choose a Canvas, or paste its id." };
  const read = await readCanvas(config, id, await channelsOf(campaignId));
  if ("error" in read) return { ok: false, message: `Couldn't read that Canvas in ${config.workspace}: ${read.error}` };
  const canvas = read.view;
  await remember(campaignId, config, canvas);
  const checked = await checkSteps(config, campaignId, read.contents);
  return { ok: true, workspace: config.workspace, canvas, copied: false, warnings: [...warningsFor(canvas), ...checked.warnings], notes: checked.notes };
}

/** The linked Canvas as Braze holds it now, or null when none is linked. */
export async function linkedCanvas(campaignId: string, target: BrazeTarget): Promise<CanvasOutcome | null> {
  const config = requireBraze(target);
  if ("error" in config) return null;
  const row = await db.query.brazeCanvases.findFirst({
    where: and(eq(brazeCanvases.campaignId, campaignId), eq(brazeCanvases.workspace, config.workspaceId)),
  });
  return row ? linkCanvas(campaignId, target, row.canvasId) : null;
}

/** How long to wait between looks for a copy Braze makes in the background. Tests set it to 0. */
export const copyWait = { ms: 2_000, tries: 6 };

/**
 * Starts the campaign's Canvas as a copy of a base one, named after the
 * campaign, and links it. The steps of the copy still hold the base's
 * messages: someone opens each and picks the uploaded template.
 */
export async function copyCanvas(
  campaignId: string,
  target: BrazeTarget,
  baseCanvasId: string,
  /** The copy's name as the person confirmed it; the campaign name when absent. */
  requestedName?: string,
): Promise<CanvasOutcome> {
  const fail = (message: string): CanvasOutcome => ({ ok: false, message });
  if (!canvasCopyEnabled()) return fail("Copying a Canvas is switched off. Set BRAZE_CANVAS_DUPLICATE once the copy has been checked in the test workspace.");
  const config = requireBraze(target);
  if ("error" in config) return fail(config.error);
  const [campaign, spec] = await Promise.all([
    db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) }),
    currentSpec(campaignId),
  ]);
  if (!campaign) return fail("Campaign not found.");
  const name = requestedName?.trim() || spec?.details.campaignName.trim() || campaign.name;
  const issue = nameLimits(name, rulesFor((await getConfig()).teamRules, campaign.workstreamId).naming)[0];
  if (issue) return fail(`The Canvas can't be named "${name}": ${issue.message}`);

  const reply = await brazeCall(config, "POST", "/canvas/duplicate", {
    body: { canvas_id: baseCanvasId.trim(), name, description: `Started by Content Factory for ${name}.` },
  });
  if (reply.status >= 300) return fail(`Braze didn't copy the Canvas: ${brazeError(reply)}`);

  let newId = [reply.body.canvas_id, reply.body.id].find((v): v is string => typeof v === "string");
  for (let i = 0; !newId && i < copyWait.tries; i++) {
    await new Promise((r) => setTimeout(r, copyWait.ms));
    const list = await listCanvases(target);
    if (!("error" in list)) newId = list.canvases.find((c) => c.name === name && c.id !== baseCanvasId.trim())?.id;
  }
  if (!newId) return fail(`Braze accepted the copy but "${name}" isn't listed yet. Look for it in ${config.workspace}, then link it here.`);

  const read = await readCanvas(config, newId, await channelsOf(campaignId));
  if ("error" in read) return fail(`The copy was made (${newId}) but couldn't be read: ${read.error}`);
  const canvas = read.view;
  await remember(campaignId, config, canvas);
  const checked = await checkSteps(config, campaignId, read.contents);
  return {
    ok: true,
    workspace: config.workspace,
    canvas,
    copied: true,
    warnings: [
      ...(canvas.draft ? [] : [`The copy is NOT a draft. Open "${canvas.name}" in ${config.workspace} now and stop it: it still holds the base Canvas's messages.`]),
      ...warningsFor(canvas),
      ...checked.warnings,
    ],
    notes: checked.notes,
  };
}
