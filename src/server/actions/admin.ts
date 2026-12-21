"use server";

import { revalidatePath } from "next/cache";
import { userError } from "@/server/user-error";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/server/db";
import {
  campaigns,
  disclaimers,
  exampleLibrary,
  workstreams,
} from "@/server/db/schema";
import { requireRole } from "@/server/auth";
import { addApprovedExamples } from "@/server/examples/promote";
import { getConfig, setConfig, type AppConfig } from "@/server/config";
import { limitConflicts } from "@/lib/rules/team-rules";
import type { Limits } from "@/server/guardrails/lint";
import { logEvent } from "@/server/workflow/engine";
import { brazeTestUsers } from "@/lib/braze-test-users";
import { canvasTemplates } from "@/lib/canvas-templates";
import { SHELL_BLOCKS } from "@/server/templates/blocks";
import { isEmailIconId } from "@/lib/email-icons";
import { fetchBrazeImage } from "@/server/assets/braze-image-url";
import { resultsForExamples } from "@/server/braze/results";

/**
 * The admin surface.
 *
 * Everything here was previously writable only by the seed script, which meant
 * changing a disclaimer, a length limit or the voice charter needed a deploy.
 * That is the wrong owner: the copy editor owns the charter and the lexicons,
 * and legal owns the disclaimer text.
 *
 * `settings` rows are versioned by `setConfig`, so a charter change is an
 * auditable event rather than a silent overwrite.
 */
const SETTING_KEYS = [
  "voiceCharter",
  "visualRules",
  "limits",
  "lexicons",
  "tokenAllowlist",
  "footerSnippet",
  "publicAssetBaseUrl",
  "canvasTemplates",
  "brazeTestUsers",
  "shellBlocksOff",
  "teamIconUrls",
] as const satisfies ReadonlyArray<keyof AppConfig>;

export type SettingKey = (typeof SETTING_KEYS)[number];
const TEXT_KEYS: readonly string[] = ["voiceCharter", "visualRules", "footerSnippet", "publicAssetBaseUrl"];
const JSON_KEYS: readonly string[] = ["limits", "lexicons", "tokenAllowlist"];

export async function readConfig(): Promise<AppConfig> {
  await requireRole("admin");
  return getConfig();
}

/** Plain-text settings (the charter, the base URL, the footer snippet). */
export async function updateTextSetting(
  key: Extract<SettingKey, "voiceCharter" | "visualRules" | "footerSnippet" | "publicAssetBaseUrl">,
  value: string,
): Promise<void> {
  // A server action's arguments come from the browser: the type does not hold there.
  if (!TEXT_KEYS.includes(key)) throw userError("That setting cannot be changed here.");
  // The charter is the copy editor's document; the rest is infrastructure.
  const user =
    key === "voiceCharter" ? await requireRole("admin", "copywriter") : await requireRole("admin");
  await setConfig(key, value, user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key } });
  revalidatePath("/admin");
}

/** The template Canvases a campaign's Canvas can be copied from, by template type. */
export async function updateCanvasTemplates(rows: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole("admin");
  const parsed = canvasTemplates.safeParse(rows);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "The list is not valid." };
  await setConfig("canvasTemplates", parsed.data, user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "canvasTemplates" } });
  revalidatePath("/admin");
  return { ok: true };
}

/** The only inboxes the inbox test may send to. The log keeps no address. */
export async function updateBrazeTestUsers(rows: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole("admin");
  const parsed = brazeTestUsers.safeParse(rows);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "The list is not valid." };
  await setConfig("brazeTestUsers", parsed.data, user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "brazeTestUsers" } });
  revalidatePath("/admin");
  return { ok: true };
}

/** Which of the email shell's content blocks every email leaves out. */
export async function updateShellBlocksOff(names: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole("admin");
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string" || !SHELL_BLOCKS.includes(n)))
    return { ok: false, error: "Only the shell's own content blocks can be switched off." };
  await setConfig("shellBlocksOff", [...new Set(names as string[])], user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "shellBlocksOff", off: names } });
  revalidatePath("/admin");
  return { ok: true };
}

/**
 * Where one team icon already sits in the Braze media library, checked by
 * fetching it; empty forgets it. Icons picked from then on point there, so
 * the Braze upload does not add another copy.
 */
export async function updateTeamIconUrl(iconId: string, url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole("admin");
  if (!isEmailIconId(iconId)) return { ok: false, error: "That icon is not in the team's set." };
  const { teamIconUrls } = await getConfig();
  const next = { ...teamIconUrls };
  if (url.trim()) {
    try {
      next[iconId] = (await fetchBrazeImage(url, 5_000_000)).url;
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  } else delete next[iconId];
  await setConfig("teamIconUrls", next, user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "teamIconUrls", iconId } });
  revalidatePath("/admin");
  return { ok: true };
}

/**
 * JSON settings (limits, lexicons, the token allowlist).
 *
 * Parsed here rather than in the client: a malformed limits object would make
 * every guardrail throw on the next save, and the failure would surface far
 * from its cause.
 */
export async function updateJsonSetting(
  key: Extract<SettingKey, "limits" | "lexicons" | "tokenAllowlist">,
  json: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requireRole("admin");
  if (!JSON_KEYS.includes(key)) return { ok: false, error: "That setting cannot be changed here." };

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${(e as Error).message}` };
  }

  const current = await getConfig();
  if (key === "tokenAllowlist") {
    if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== "string"))
      return { ok: false, error: "The token allowlist must be an array of strings." };
  } else {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { ok: false, error: `${key} must be a JSON object.` };
    // Every key the code reads must still be present, or the guardrails break.
    const missing = Object.keys(current[key] as Record<string, unknown>).filter(
      (k) => !(k in (parsed as Record<string, unknown>)),
    );
    if (missing.length > 0)
      return {
        ok: false,
        error: `Missing required field(s): ${missing.join(", ")}. Edit the existing object rather than replacing it.`,
      };
    // A limit the team's pages leave to Settings must stay in order with the ones they set.
    if (key === "limits") {
      const products = await db.select({ id: workstreams.id, name: workstreams.name, slug: workstreams.slug }).from(workstreams);
      const before = limitConflicts(current.teamRules, current.limits, products);
      const conflicts = limitConflicts(current.teamRules, parsed as Limits, products).filter((c) => !before.includes(c));
      if (conflicts.length > 0) return { ok: false, error: conflicts.join(" ") };
    }
  }

  await setConfig(key, parsed, user.id);
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key } });
  revalidatePath("/admin");
  return { ok: true };
}

/* ------------------------------------------------------------- disclaimers */

/**
 * Disclaimers are content, not copy: they exist as library rows with stable ids
 * and are referenced by id everywhere, so generation physically cannot write
 * legal text. Editing the text of one affects future renders only — the
 * validator re-checks byte-equality, so an existing render fails validation
 * rather than silently drifting.
 */
export async function upsertDisclaimer(formData: FormData): Promise<void> {
  const user = await requireRole("admin");
  const id = String(formData.get("id") ?? "").trim();
  const label = String(formData.get("label") ?? "").trim();
  const text = String(formData.get("text") ?? "").trim();

  if (!id || !label || !text)
    throw userError("An id, a label and the text are all required");
  if (!/^[a-z0-9-]+$/.test(id))
    throw userError("The id must be lowercase letters, numbers and hyphens");

  const existing = await db.query.disclaimers.findFirst({
    where: eq(disclaimers.id, id),
  });

  if (existing) {
    // Editing text in place bumps the version. For a *material* legal change,
    // mint a new id instead (the library convention is `…-v4`): renders pin to
    // the id, and rewriting the text under a live id makes every earlier
    // approval describe wording that no longer exists.
    await db
      .update(disclaimers)
      .set({ label, text, versionNo: existing.versionNo + 1 })
      .where(eq(disclaimers.id, id));
  } else {
    await db.insert(disclaimers).values({ id, label, text });
  }

  await logEvent({
    actorId: user.id,
    type: existing ? "disclaimer.updated" : "disclaimer.created",
    payload: { id },
  });
  revalidatePath("/admin");
}

export async function setDisclaimerActive(
  id: string,
  active: boolean,
): Promise<void> {
  const user = await requireRole("admin");
  await db.update(disclaimers).set({ active }).where(eq(disclaimers.id, id));
  await logEvent({
    actorId: user.id,
    type: "disclaimer.active_changed",
    payload: { id, active },
  });
  revalidatePath("/admin");
}

export async function listDisclaimers() {
  await requireRole("admin");
  return db.query.disclaimers.findMany({ orderBy: (d, { asc }) => [asc(d.id)] });
}

/* ---------------------------------------------------------- gold exemplars */

/**
 * Promotes a finished campaign into the example library. Copy sign-off does
 * the same automatically; this is the button for campaigns signed off before.
 *
 * Only humans mark gold, and only human-approved packages are eligible — per
 * DESIGN.md §11's feedback-contamination rule. Promoting AI output that nobody
 * edited would teach the model from itself.
 */
export async function promoteToExample(campaignId: string): Promise<{
  created: number;
}> {
  const user = await requireRole("copywriter", "retention", "admin");
  const { created, updated } = await addApprovedExamples(campaignId);
  await logEvent({
    campaignId,
    actorId: user.id,
    type: "example.promoted",
    payload: { created, updated },
  });
  revalidatePath("/admin");
  return { created };
}

export async function setExampleQuality(
  id: string,
  quality: "gold" | "ok",
): Promise<void> {
  const user = await requireRole("copywriter", "admin");
  await db
    .update(exampleLibrary)
    .set({ quality })
    .where(eq(exampleLibrary.id, id));
  await logEvent({
    actorId: user.id,
    type: "example.quality_changed",
    payload: { id, quality },
  });
  revalidatePath("/admin");
}

export async function setExampleActive(
  id: string,
  active: boolean,
): Promise<void> {
  const user = await requireRole("copywriter", "admin");
  await db.update(exampleLibrary).set({ active }).where(eq(exampleLibrary.id, id));
  await logEvent({
    actorId: user.id,
    type: "example.active_changed",
    payload: { id, active },
  });
  revalidatePath("/admin");
}

export async function listExamples() {
  await requireRole("copywriter", "retention", "admin");
  const rows = await db
    .select({
      id: exampleLibrary.id,
      label: exampleLibrary.label,
      quality: exampleLibrary.quality,
      source: exampleLibrary.source,
      active: exampleLibrary.active,
      tags: exampleLibrary.tags,
      touchpointKey: exampleLibrary.touchpointKey,
      variantKey: exampleLibrary.variantKey,
      block: exampleLibrary.block,
      workstreamName: workstreams.name,
      createdAt: exampleLibrary.createdAt,
    })
    .from(exampleLibrary)
    .leftJoin(workstreams, eq(workstreams.id, exampleLibrary.workstreamId))
    .orderBy(desc(exampleLibrary.createdAt));
  // How the campaign each row came from did in Braze, for choosing gold. None while BRAZE_RESULTS is off.
  const results = await resultsForExamples(rows);
  return rows.map((r) => ({ ...r, results: results.get(r.id) ?? null }));
}

/** Campaigns whose approved copy could seed the library. */
export async function promotableCampaigns() {
  await requireRole("copywriter", "retention", "admin");
  return db.query.campaigns.findMany({
    where: eq(campaigns.status, "DONE"),
    orderBy: (c, { desc: d }) => [d(c.createdAt)],
    limit: 25,
  });
}
