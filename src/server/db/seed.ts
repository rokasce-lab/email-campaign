/**
 * Seeds the minimum a fresh install needs: one admin, one workstream, the
 * disclaimer library, the template registry rows and the config-as-content
 * defaults. Safe to re-run — every insert is guarded.
 *
 *   npm run seed:admin
 */
import { eq } from "drizzle-orm";
import { db } from "./index";
import {
  disclaimers,
  settings,
  templateDefinitions,
  templateVersions,
  users,
  workstreams,
} from "./schema";
import { hashPassword } from "@/server/auth";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { DEFAULT_VOICE_CHARTER } from "@/server/config";
import { DEFAULT_TOKEN_ALLOWLIST } from "@/server/guardrails/grounding";
import { DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import {
  LAYOUT_SOURCE_REF,
  TEMPLATES,
  TEMPLATE_KEYS,
  templateSourceHash,
} from "@/server/templates/registry";

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? "admin@nordsec.com";
// TODO: refuse to seed in production without ADMIN_PASSWORD, and stop printing
// the password. Today the CI/CD variables always set it, so the fallback and the
// log line below only ever run locally.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "changeme-now";

export async function seed(): Promise<void> {
  /* admin ---------------------------------------------------------------- */
  const existingAdmin = await db.query.users.findFirst({
    where: eq(users.email, ADMIN_EMAIL),
  });
  if (!existingAdmin) {
    await db.insert(users).values({
      email: ADMIN_EMAIL,
      name: "Administrator",
      role: "admin",
      passwordHash: await hashPassword(ADMIN_PASSWORD),
    });
    console.log(`[seed] admin created: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
    if (ADMIN_PASSWORD === "changeme-now")
      console.log("[seed] CHANGE THIS PASSWORD before anyone else logs in.");
  }

  /* workstream ------------------------------------------------------------ */
  let ws = await db.query.workstreams.findFirst({
    where: eq(workstreams.slug, "nordvpn-retention"),
  });
  if (!ws) {
    [ws] = await db
      .insert(workstreams)
      .values({ name: "NordVPN retention", slug: "nordvpn-retention" })
      .returning();
    console.log("[seed] workstream created");
  }

  /* disclaimer library ---------------------------------------------------- */
  // Text taken verbatim from the approved HeyPolo campaign. Everything else in
  // the real library still needs to come from legal — see docs/RUNBOOK.md.
  const seedDisclaimers = [
    {
      id: "disc-3p-tool-first-year-v4",
      label: "Third-party tool, first-year price",
      text: "This price applies to the first year only. Services are subscription based and will automatically renew unless canceled. HeyPolo is a third-party tool. Please review HeyPolo's Terms and Privacy Policy before your purchase.",
    },
    {
      id: "disc-auto-renew-v1",
      label: "Standard auto-renewal",
      text: "Services are subscription based and will automatically renew unless canceled.",
    },
  ];
  for (const d of seedDisclaimers) {
    const found = await db.query.disclaimers.findFirst({
      where: eq(disclaimers.id, d.id),
    });
    if (!found) await db.insert(disclaimers).values({ ...d, workstreamId: null });
  }

  /* templates ------------------------------------------------------------- */
  for (const key of TEMPLATE_KEYS) {
    const def = TEMPLATES[key];
    let row = await db.query.templateDefinitions.findFirst({
      where: eq(templateDefinitions.key, key),
    });
    if (!row) {
      [row] = await db
        .insert(templateDefinitions)
        .values({ key, name: def.name })
        .returning();
    }
    const hash = templateSourceHash();
    const versions = await db.query.templateVersions.findMany({
      where: eq(templateVersions.templateDefinitionId, row.id),
    });
    if (!versions.some((v) => v.sourceHash === hash)) {
      const [version] = await db
        .insert(templateVersions)
        .values({
          templateDefinitionId: row.id,
          versionNo: versions.length + 1,
          slotSchema: def.slotSchema,
          sourceRef: LAYOUT_SOURCE_REF,
          sourceHash: hash,
        })
        .returning();
      await db
        .update(templateDefinitions)
        .set({ currentVersionId: version.id })
        .where(eq(templateDefinitions.id, row.id));
      console.log(`[seed] template registered: ${key} @ ${hash}`);
    }
  }

  /* config-as-content ------------------------------------------------------ */
  const defaults: Array<[string, unknown]> = [
    ["limits", DEFAULT_LIMITS],
    ["lexicons", DEFAULT_LEXICONS],
    ["tokenAllowlist", DEFAULT_TOKEN_ALLOWLIST],
    ["footerSnippet", DEFAULT_FOOTER_SNIPPET],
    ["publicAssetBaseUrl", ""],
    ["voiceCharter", DEFAULT_VOICE_CHARTER],
  ];
  for (const [key, value] of defaults) {
    const found = await db.query.settings.findFirst({
      where: eq(settings.key, key),
    });
    if (!found)
      await db.insert(settings).values({ key, value: value as never });
  }

  /* the example library ------------------------------------------------- */
  // The three finished campaigns, as gold. Without them the prompt tells the
  // model there are no examples and every draft comes back the wrong shape.
  const { seedExamples } = await import("./seed-examples");
  const examples = await seedExamples(ws.id);
  if (examples.created > 0)
    console.log(`[seed] ${examples.created} gold example(s) added to the library`);

  console.log("[seed] done");
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
