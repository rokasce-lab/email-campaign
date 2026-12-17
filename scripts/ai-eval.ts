/**
 * Manual eval: does the prompt produce the copywriters' shape on a brief it
 * has not seen?
 *
 *   npm run ai:eval        (needs AI_ENABLED=1 and a NEXOS_API_KEY; ~$0.25)
 *
 * Seeds a temporary database with the Upgrade and HeyPolo gold examples, holds
 * Early Renewal out, generates it live, and prints the shape of what came back
 * beside the shape of what the copywriters wrote — plus the subjects and
 * headers side by side, for a person to judge.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-eval-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "eval.db");
process.env.JOB_RUNNER = "off";

async function main() {
  const { db } = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const schema = await import("@/server/db/schema");
  const { DEFAULT_VOICE_CHARTER } = await import("@/server/config");
  const { GOLD_CAMPAIGNS, resolveGold } = await import("@/server/db/seed-examples");
  const { earlyRenewalBrief } = await import("@/server/db/examples/early-renewal");
  const { expectedCells } = await import("@/server/copy/expected-cells");
  const { generateCopy } = await import("@/server/ai/generate-copy");
  const { shapeReport, formatShape } = await import("@/lib/copy-report");
  const { providerStatus } = await import("@/server/ai");

  const status = providerStatus();
  if (!status.available) throw new Error(`AI is not available: ${status.reason}`);

  const [user] = await db.insert(schema.users).values({ email: "eval@local", name: "eval", role: "admin" }).returning();
  const [ws] = await db.insert(schema.workstreams).values({ name: "NordVPN retention", slug: "nordvpn-retention" }).returning();
  await db.insert(schema.disclaimers).values([
    { id: "disc-auto-renew-v1", label: "Standard auto-renewal", text: "Services are subscription based and will automatically renew unless canceled." },
    { id: "disc-3p-tool-first-year-v4", label: "Third-party tool", text: "This price applies to the first year only." },
  ]);
  await db.insert(schema.settings).values({ key: "voiceCharter", value: DEFAULT_VOICE_CHARTER as never });

  // Gold: everything but the campaign under test.
  const known = ["disc-auto-renew-v1", "disc-3p-tool-first-year-v4"];
  for (const campaign of GOLD_CAMPAIGNS.slice(1))
    for (const row of resolveGold(campaign, known))
      await db.insert(schema.exampleLibrary).values({
        workstreamId: ws.id, label: row.label, tags: campaign.tags, briefPayload: campaign.brief(),
        approvedCopyPayload: row.payload, touchpointKey: row.touchpointKey, variantKey: row.variantKey,
        block: row.block, quality: "gold", source: "manual", active: true,
      });

  const brief = earlyRenewalBrief();
  const [campaign] = await db.insert(schema.campaigns).values({
    workstreamId: ws.id, name: brief.campaignName, slug: "eval-early-renewal", status: "PREVIEW", ownerUserId: user.id,
  }).returning();
  const [b] = await db.insert(schema.briefs).values({ campaignId: campaign.id }).returning();
  const [bv] = await db.insert(schema.briefVersions).values({ briefId: b.id, versionNo: 1, payload: brief, createdBy: user.id }).returning();
  await db.update(schema.briefs).set({ currentVersionId: bv.id }).where((await import("drizzle-orm")).eq(schema.briefs.id, b.id));
  for (const cell of expectedCells(brief))
    await db.insert(schema.contentItems).values({
      campaignId: campaign.id, touchpointKey: cell.touchpointKey, channel: cell.block, variantKey: cell.variantKey,
      templateKey: cell.block === "email" ? cell.templateKey : null, status: "draft",
    });

  console.log("Generating Early Renewal live (4 sends, sequential)…");
  const outcome = await generateCopy({
    campaignId: campaign.id,
    actorId: user.id,
    scope: { kind: "campaign" },
    onProgress: (p) => { if (p.phase === "writing") console.log(`  writing ${p.chunkLabel} (${p.chunkIndex + 1}/${p.chunkCount})`); },
  });
  if (!outcome.ok) throw new Error(`${outcome.reason}: ${outcome.detail}`);
  console.log(`\nwritten ${outcome.itemsWritten} · blocking ${outcome.blocking} · warnings ${outcome.warnings} · cost ${outcome.costMicros != null ? `$${(outcome.costMicros / 1e6).toFixed(2)}` : "?"}`);

  const items = await db.query.contentItems.findMany({ where: (i, { eq }) => eq(i.campaignId, campaign.id) });
  const versions = await db.query.contentVersions.findMany();
  const generated = items
    .filter((i) => i.channel === "email")
    .map((i) => versions.find((v) => v.id === i.currentVersionId)!.payload);
  const gold = resolveGold(GOLD_CAMPAIGNS[0], known).filter((r) => r.block === "email").map((r) => r.payload);

  console.log("\n--- generated ---\n" + formatShape(shapeReport(generated)));
  console.log("\n--- approved (gold, held out) ---\n" + formatShape(shapeReport(gold)));

  console.log("\n--- subjects and headers, generated vs approved ---");
  for (const g of gold) {
    if (g.channel !== "email") continue;
    console.log(`approved:  ${g.subjectOptions[0].text}  |  ${g.header.text}`);
  }
  for (const g of generated) {
    if (g.channel !== "email") continue;
    console.log(`generated: ${g.subjectOptions[g.subjectChosen]?.text}  |  ${g.header.text}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
