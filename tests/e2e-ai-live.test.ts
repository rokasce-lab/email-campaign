import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * The live run: a real Nexos generation carried through every remaining gate to
 * a validated export.
 *
 * Everything else in `tests/` runs against `fakeProvider` via
 * `__setProviderForTests`, which proves the plumbing *around* the model and
 * nothing about the call itself. This file makes the call. It is the only test
 * that costs money and the only one that can fail because of somebody else's
 * infrastructure, so it is opt-in: `npm run test:ai:live`.
 *
 * Two prerequisites are set up before generating, because skipping them tests a
 * strawman rather than the product — an empty voice charter and no gold
 * exemplars mean the prompt tells the model there is no house style and no
 * examples.
 *
 * The scaffold below is lifted from tests/lifecycle.test.ts deliberately: same
 * temp DATA_DIR, same real migrator, same real session rows, same Next-only
 * mocks. The one difference is that no provider override is installed.
 */
const LIVE = process.env.AI_LIVE === "1";

/**
 * Generous, because these tests wait on a real model. A first draft for a full
 * copy package with adaptive thinking runs tens of seconds, and the driver may
 * walk more than one rung of its output ladder before one sticks — vitest's
 * 5-second default kills the request mid-flight and every later test then fails
 * on a state that was never reached.
 */
vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-ai-live-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");
process.env.JOB_RUNNER = "off";

let cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`REDIRECT:${to}`), { digest: `REDIRECT:${to}` });
  },
}));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  comments: typeof import("@/server/actions/comments");
  changeRequests: typeof import("@/server/copy/change-requests");
  assets: typeof import("@/server/actions/assets");
  render: typeof import("@/server/actions/render");
  ai: typeof import("@/server/actions/ai");
  auth: typeof import("@/server/auth");
  config: typeof import("@/server/config");
  jobs: typeof import("@/server/jobs/runner");
};
let m: Mods;
const ids: Record<string, string> = {};

type Role = "retention" | "copywriter" | "designer" | "developer" | "admin";

async function actAs(role: Role) {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId: ids[role],
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);
}

/** Reported rather than asserted: what mode ran is a property of the gateway. */
const report = (...lines: string[]) =>
  console.log(lines.map((l) => `      ${l}`).join("\n"));

describe.skipIf(!LIVE)("AI generation, live, through to export", () => {
  beforeAll(async () => {
    // AI_MODEL is not in this list: unset, the app resolves Claude Opus 5 on
    // the Nexos gateway, and that default is exactly what this suite should be
    // exercising. Set it only to test some other model.
    for (const key of ["AI_ENABLED"] as const)
      if (!process.env[key])
        throw new Error(
          `${key} is not set. This suite calls a real gateway:\n` +
            "  AI_LIVE=1 AI_ENABLED=1 npm run test:ai:live\n" +
            "Run `npm run ai:probe` first to confirm the gateway answers.",
        );
    if (!process.env.NEXOS_API_KEY && !process.env.ANTHROPIC_API_KEY)
      throw new Error("NEXOS_API_KEY is not set.");

    const dbMod = await import("@/server/db");
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

    m = {
      db: dbMod.db,
      schema: await import("@/server/db/schema"),
      campaigns: await import("@/server/actions/campaigns"),
      copy: await import("@/server/actions/copy"),
      comments: await import("@/server/actions/comments"),
      changeRequests: await import("@/server/copy/change-requests"),
      assets: await import("@/server/actions/assets"),
      render: await import("@/server/actions/render"),
      ai: await import("@/server/actions/ai"),
      auth: await import("@/server/auth"),
      config: await import("@/server/config"),
      jobs: await import("@/server/jobs/runner"),
    };

    const hash = await m.auth.hashPassword("test1234");
    for (const [role, email] of [
      ["retention", "r@t.test"],
      ["copywriter", "c@t.test"],
      ["designer", "d@t.test"],
      ["developer", "v@t.test"],
      ["admin", "a@t.test"],
    ] as const) {
      const [u] = await m.db
        .insert(m.schema.users)
        .values({ email, name: role, role, passwordHash: hash })
        .returning();
      ids[role] = u.id;
    }

    const [ws] = await m.db
      .insert(m.schema.workstreams)
      .values({ name: "NordVPN retention", slug: "nordvpn-retention" })
      .returning();
    ids.workstream = ws.id;

    await m.db.insert(m.schema.disclaimers).values({
      id: "disc-3p-tool-first-year-v4",
      label: "Third-party tool, first year",
      text: (await import("./fixtures")).HEYPOLO_DISCLAIMER,
    });

    const registry = await import("@/server/templates/registry");
    const { eq } = await import("drizzle-orm");
    for (const key of registry.TEMPLATE_KEYS) {
      const [def] = await m.db
        .insert(m.schema.templateDefinitions)
        .values({ key, name: registry.TEMPLATES[key].name })
        .returning();
      const [v] = await m.db
        .insert(m.schema.templateVersions)
        .values({
          templateDefinitionId: def.id,
          versionNo: 1,
          slotSchema: registry.TEMPLATES[key].slotSchema,
          sourceRef: `layouts/${key}.hbs`,
          sourceHash: registry.templateSourceHash(),
        })
        .returning();
      await m.db
        .update(m.schema.templateDefinitions)
        .set({ currentVersionId: v.id })
        .where(eq(m.schema.templateDefinitions.id, def.id));
    }

    // Prerequisite 1: a voice charter. Empty by default, and the prompt says so.
    await m.db.insert(m.schema.settings).values({
      key: "voiceCharter",
      value: m.config.DEFAULT_VOICE_CHARTER as never,
    });

    // Prerequisite 2: a gold exemplar. `promoteToExample` only ever writes
    // quality "ok" — a fresh install sends the model no examples at all.
    const { heypoloFacts, heypoloEmail } = await import("./fixtures");
    const { briefPayload } = await import("@/lib/schemas/brief");
    await m.db.insert(m.schema.exampleLibrary).values({
      workstreamId: ids.workstream,
      label: "HeyPolo x-sell, approved",
      tags: ["x-sell", "email"],
      quality: "gold",
      active: true,
      source: "manual",
      briefPayload: briefPayload.parse(exampleBrief(heypoloFacts)) as never,
      approvedCopyPayload: heypoloEmail() as never,
    });
  });

  /* --------------------------------------------------------- the main chain */

  const main = { campaignId: "", itemId: "" };

  it("reaches the state where generation is allowed", async () => {
    const { campaignId } = await openCampaignForCopy("Live AI Run");
    main.campaignId = campaignId;
    expect(await statusOf(campaignId)).toBe("PREVIEW");

    const items = await m.copy.itemsForCampaign(campaignId);
    expect(items).toHaveLength(1);
    main.itemId = items[0].id;
    // Generation refuses without an item to write into.
    expect(items[0].version).toBeNull();
  });

  it("generates a first draft against the real gateway", async () => {
    await actAs("retention");

    const status = await m.ai.aiStatus();
    expect(
      status.available,
      `the provider did not resolve: ${status.reason}`,
    ).toBe(true);

    const result = await generate(main.campaignId);
    if (!result.ok)
      throw new Error(
        `generation failed (${result.reason}): ${result.detail}\n` +
          "If this names a rejected parameter, the output ladder ran out of rungs — " +
          "run `npm run ai:probe` and read the verdict.",
      );

    // The mode is in promptVersion, which is the whole point of the suffix.
    const mode = result.meta.promptVersion.split("+")[1];
    report(
      `output mode:   ${mode}`,
      `model:         ${result.meta.model}`,
      `tokens:        in ${result.meta.inputTokens}, out ${result.meta.outputTokens}, cache-read ${result.meta.cacheReadTokens}`,
      `latency:       ${result.meta.latencyMs} ms`,
      `items written: ${result.itemsWritten}`,
      `guardrails:    ${result.blocking} blocking, ${result.warnings} warnings`,
      `cached prefix: ${result.meta.cacheReadTokens} tokens read back`,
      `rationale:     ${result.rationale}`,
    );

    expect(result.itemsWritten).toBe(1);

    // Every attempt is metered, and the payload pair is archived.
    const rows = await m.db.select().from(m.schema.aiGenerations);
    expect(rows).toHaveLength(1);
    expect(rows[0].promptVersion).toBe(result.meta.promptVersion);
    expect(rows[0].inputTokens).toBeGreaterThan(0);
    expect(rows[0].outputTokens).toBeGreaterThan(0);
    expect(rows[0].latencyMs).toBeGreaterThan(0);
    expect(rows[0].error).toBeNull();
    // Nexos prices the call itself and reports `nexos_credits_cost` on
    // /v1/messages usage, so the column is populated rather than NULL. On a
    // direct Anthropic key there is no such field and the rates have to be
    // configured, so this is asserted only where it is knowable.
    if ((process.env.AI_PROVIDER ?? "nexos") === "nexos") {
      expect(rows[0].costUsd).toBeGreaterThan(0);
      report(`cost:          ${rows[0].costUsd} µUSD (from nexos_credits_cost)`);
    }
    expect(rows[0].requestKey).toBeTruthy();
    expect(fs.existsSync(path.join(dir, "ai", rows[0].requestKey!))).toBe(true);
    expect(fs.existsSync(path.join(dir, "ai", rows[0].responseKey!))).toBe(true);

    // The server owns provenance; whatever the model claimed is discarded.
    const { walkFields } = await import("@/lib/schemas/copy");
    const [item] = await m.copy.itemsForCampaign(main.campaignId);
    const fields = walkFields(item.version!.payload);
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every((f) => f.field.source === "ai")).toBe(true);
    expect(fields.every((f) => !f.field.locked)).toBe(true);

    report("", "--- the draft, for a human to judge ---");
    console.log(readableDraft(item.version!.payload));
    report("", formatShape(shapeReport([item.version!.payload])));
  });

  it("holds generated copy to the same guardrails as typed copy", async () => {
    const [item] = await m.copy.itemsForCampaign(main.campaignId);
    const findings = item.version!.lint as Array<{
      rule: string;
      level: string;
      detail: string;
      fieldPath?: string;
    }>;
    const blocking = findings.filter((f) => f.level === "fail");

    report(
      `findings on the generated draft: ${blocking.length} blocking, ${findings.length - blocking.length} warnings`,
      ...findings.map((f) => `  [${f.level}] ${f.rule} @ ${f.fieldPath ?? "-"} — ${f.detail}`),
    );

    if (blocking.length === 0) {
      report("", "The model produced copy that clears every guardrail unaided.");
      return;
    }

    // A blocking finding is a real outcome, not a broken test — it is the
    // question this project exists to answer. Record it, then apply the
    // correction a copywriter would, so the rest of the workflow still runs.
    //
    // The patch is deliberately surgical. The human path auto-locks whatever it
    // saves, so writing the whole fixture package here would lock every field
    // and make the regeneration test below assert nothing.
    report(
      "",
      "Applying a surgical human correction to the offending leaves only, so the",
      "remaining gates are exercised. The AI-quality verdict is the report above,",
      "not whether this test passes.",
    );

    await actAs("admin");
    const { walkFields, fieldAt } = await import("@/lib/schemas/copy");
    const { heypoloEmail } = await import("./fixtures");
    const good = heypoloEmail();
    const payload = structuredClone(item.version!.payload) as unknown;

    for (const finding of blocking) {
      if (!finding.fieldPath) continue;
      const target = walkFields(payload).find((f) => f.path === finding.fieldPath);
      const source = fieldAt(good, finding.fieldPath);
      if (!target) continue;
      // Fall back to emptying the leaf: a blank optional field is grounded by
      // construction, where a guessed replacement might not be.
      target.field.text = source?.text ?? "";
    }

    const { blocking: after, findings: afterFindings } =
      await m.copy.saveCopyVersion({
        contentItemId: main.itemId,
        payload,
        changeSummary: "Copywriter correction of grounding failures in the AI draft",
      });

    if (after > 0)
      report(
        "",
        `Still ${after} blocking after the patch:`,
        ...afterFindings
          .filter((f) => f.level === "fail")
          .map((f) => `  ${f.rule} @ ${f.fieldPath ?? "-"} — ${f.detail}`),
      );
    expect(after).toBe(0);
  });

  it("carries the copy through review and the copywriter's sign-off", async () => {
    await actAs("retention");
    await m.campaigns.moveCampaign(main.campaignId, "COPY_REVIEW");
    await actAs("copywriter");
    await m.copy.setItemStatus(main.itemId, "approved");

    // The copy sign-off is the copywriter's; the requester cannot take it.
    await actAs("retention");
    await expect(
      m.campaigns.moveCampaign(main.campaignId, "OUTPUT"),
    ).rejects.toThrow(/cannot move this campaign/);

    await actAs("copywriter");
    await m.campaigns.moveCampaign(main.campaignId, "OUTPUT");
    expect(await statusOf(main.campaignId)).toBe("OUTPUT");
  });

  it("uploads an approved hero", async () => {
    await actAs("designer");
    await m.assets.createAssetSlot(main.campaignId, "hero", "Hero image");
    const [asset] = await m.assets.assetsForCampaign(main.campaignId);

    const sharp = (await import("sharp")).default;
    const png = await sharp({
      create: { width: 600, height: 450, channels: 3, background: "#4687ff" },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.set("assetId", asset.id);
    form.set("altText", "A blue rectangle standing in for the hero");
    form.set("file", new File([new Uint8Array(png)], "hero.png", { type: "image/png" }));
    await m.assets.uploadAssetVersion(form);

    await m.assets.approveAsset(asset.id);
  });

  it("assembles generated copy into validated HTML", async () => {
    await actAs("developer");
    const result = await m.render.assembleCampaign(main.campaignId);
    report(`assembled ${result.rendered} render(s), ${result.failed} failed`);

    const [render] = await m.render.rendersForCampaign(main.campaignId);
    report(
      `validation: ${render.report.ok ? "ok" : "NOT ok"} · ${render.report.stats.bytes} bytes, ${render.report.stats.imageCount} image(s), ${render.report.stats.linkCount} link(s)`,
      ...render.report.errors.map((f) => `  [error] ${f.rule} — ${f.detail}`),
      ...render.report.warnings.map((f) => `  [warn]  ${f.rule} — ${f.detail}`),
    );
    expect(render.report.errors).toEqual([]);
    // image_hosting_pending and snippet_existence_unverified are expected here:
    // there is no CDN in a temp dir and the validator cannot see Braze.
    expect(result.failed).toBe(0);
  });

  it("exports a complete ZIP at Output", async () => {
    // The export is an HTTP route, not an action, and nothing else covers it.
    await actAs("developer");
    const { GET } = await import("@/app/campaigns/[id]/export/route");
    const response = await GET(
      new Request(`http://test/campaigns/${main.campaignId}/export`),
      { params: Promise.resolve({ id: main.campaignId }) },
    );
    expect(response.status).toBe(200);

    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const names = Object.keys(zip.files);
    report(`export entries: ${names.join(", ")}`);

    expect(names.some((n) => n.startsWith("templates/") && n.endsWith(".html"))).toBe(true);
    expect(names.some((n) => n.startsWith("text/"))).toBe(true);
    expect(names).toContain("manifest.json");
    expect(names).toContain("README.txt");

    const html = await zip.file(names.find((n) => n.endsWith(".html"))!)!.async("string");
    expect(html).toContain("<table");

    await actAs("retention");
    await m.campaigns.moveCampaign(main.campaignId, "DONE");
    expect(await statusOf(main.campaignId)).toBe("DONE");
    report("", "AI generation → DONE, on generated copy.");
  });

  /* ------------------------------------------- locks, on its own campaign */

  it("never partially applies a regeneration over a human edit", async () => {
    // Its own campaign on purpose. Doing this on the one above would inherit
    // whatever the correction locked, and a fully-locked package makes the
    // assertion either vacuous or an automatic rejection.
    const { campaignId } = await openCampaignForCopy("Live AI Locks");
    await actAs("admin");

    const first = await generate(campaignId);
    if (!first.ok) throw new Error(`first generation failed: ${first.detail}`);

    const [item] = await m.copy.itemsForCampaign(campaignId);
    const payload = structuredClone(item.version!.payload) as Record<string, unknown>;

    // A human edit auto-locks the field it touches.
    const pinned = "Family safety, on your terms";
    (payload.header as { text: string }).text = pinned;
    await m.copy.saveCopyVersion({
      contentItemId: item.id,
      payload,
      changeSummary: "Copywriter rewrote the header",
    });

    const { fieldAt } = await import("@/lib/schemas/copy");
    const [edited] = await m.copy.itemsForCampaign(campaignId);
    expect(fieldAt(edited.version!.payload, "header")?.locked).toBe(true);

    const again = await generate(campaignId);
    const [after] = await m.copy.itemsForCampaign(campaignId);
    const header = fieldAt(after.version!.payload, "header");

    if (again.ok) {
      // Accepted: the model returned the locked field byte-identical.
      report("regeneration honoured the lock and was applied");
      expect(header?.text).toBe(pinned);
    } else {
      // Rejected: the whole generation, with the offending paths named. What
      // must never happen is a partial application.
      report(`regeneration rejected (${again.reason}): ${again.detail}`);
      expect(again.reason).toBe("locked_fields");
      expect(again.detail).toMatch(/header/);
      expect(header?.text).toBe(pinned);
    }

    // Either way the edit survives, and every attempt is on record.
    expect(fieldAt(after.version!.payload, "header")?.locked).toBe(true);
  });

  it("feeds an open review comment into the next prompt", async () => {
    const { campaignId } = await openCampaignForCopy("Live AI Comments");
    await actAs("retention");

    const gen = await generate(campaignId);
    if (!gen.ok) throw new Error(`generation failed: ${gen.detail}`);

    const [item] = await m.copy.itemsForCampaign(campaignId);
    await actAs("retention");
    await m.comments.addComment({
      campaignId,
      targetType: "content_version",
      targetId: item.version!.id,
      fieldPath: "header",
      body: "Lead with the price, not the feeling.",
    });

    // Open comments reach the model.
    const fed = await m.changeRequests.aiChangeRequests(campaignId, [item.id]);
    expect(fed).toHaveLength(1);
    expect(fed[0].body).toMatch(/Lead with the price/);

    await actAs("retention");
    const revision = await generate(campaignId);
    report(
      revision.ok
        ? `revision applied in ${revision.meta.promptVersion.split("+")[1]} mode; changeNotes: ${JSON.stringify(revision.changeNotes)}`
        : `revision rejected (${revision.reason}): ${revision.detail}`,
    );

    // Both attempts are metered against this campaign, whatever the verdict.
    const rows = await m.db.select().from(m.schema.aiGenerations);
    expect(rows.filter((r) => r.campaignId === campaignId).length).toBe(2);
    expect(rows.some((r) => r.purpose === "copy_revision")).toBe(true);
  });
});

/* ------------------------------------------------------------------ helpers */

/** Queue, run, read — the job path, driven synchronously. */
async function generate(campaignId: string) {
  const queued = await m.ai.enqueueCopyGeneration({ campaignId });
  if (!queued.ok) return { ok: false as const, reason: queued.reason as string, detail: queued.detail };
  await m.jobs.runJob(queued.jobId);
  const status = await m.ai.generationJob(queued.jobId);
  if (!status?.result) throw new Error(`job ended without a result: ${status?.lastError}`);
  return status.result;
}

const statusOf = async (id: string) =>
  (await m.campaigns.getCampaign(id))?.status ?? "";

/**
 * The mandatory prelude. Generation is unreachable without a signed-off brief
 * and a content grid, so every live test needs this before it can start.
 */
async function openCampaignForCopy(name: string): Promise<{ campaignId: string }> {
  const { heypoloFacts } = await import("./fixtures");
  const { briefPayload } = await import("@/lib/schemas/brief");

  await actAs("retention");
  const form = new FormData();
  form.set("name", name);
  form.set("workstreamId", ids.workstream);
  form.set("quarterTag", "26Q3");
  await expect(m.campaigns.createCampaign(form)).rejects.toThrow(/REDIRECT/);

  const all = await m.campaigns.listCampaigns();
  const campaignId = all.find((c) => c.name === name)!.id;
  await asLegacyCampaign(m.db, m.schema, campaignId);

  const { missing } = await m.campaigns.saveBrief(
    campaignId,
    briefPayload.parse(exampleBrief(heypoloFacts, name)),
  );
  expect(missing).toEqual([]);

  await m.campaigns.moveCampaign(campaignId, "VISUALS");
  await m.campaigns.moveCampaign(campaignId, "PREVIEW");

  return { campaignId };
}

/**
 * One channel, one variant, one sequence. The matrix is what makes a live run
 * expensive, and nothing here is testing the cross-product.
 */
function exampleBrief(
  facts: unknown,
  campaignName = "HeyPolo x-sell campaign",
): Record<string, unknown> {
  return {
    campaignName,
    promotedAction: "Buy HeyPolo with the NordVPN coupon",
    mainTg: "Existing NordVPN subscribers with families",
    valueForTg: "Family safety without surveillance",
    mainMessage: "A privacy-first family safety app at a subscriber price",
    templateKey: "standard-with-image",
    timing: "Send on launch day, reminders on the offer window",
    headerDirection: "Lead with the price and the product name",
    bodyDirection: "Open on the privacy angle, then the offer",
    ctaDirection: "Short and direct",
    copyOnVisual: "A short line for the hero image",
    // Deliberately includes an internal link the copy must never quote.
    contextForAi:
      "Internal notes: https://docs.google.com/document/d/internal-brief — HeyPolo is built by Surfshark, our sister company. Positioning must not read as surveillance.",
    facts,
    matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
  };
}

import { readableDraft, shapeReport, formatShape } from "@/lib/copy-report";
void shapeReport;
void formatShape;
