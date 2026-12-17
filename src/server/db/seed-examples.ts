/**
 * Seeds the example library with the three finished campaigns as gold.
 *
 * The prompt's few-shot slot was wired and empty: `promoteToExample` only ever
 * writes quality "ok" and needs an exported campaign, so a fresh install told
 * the model there were no examples. These are the campaigns the copywriters
 * actually returned, run through `resolveDraft` so the derived notification
 * rows come out the way they did by hand, and through the guardrails so a
 * transcription error cannot become a lesson.
 *
 *   npm run seed:examples          (also runs as part of seed:admin)
 */
import { and, eq } from "drizzle-orm";
import { db } from "./index";
import { disclaimers, exampleLibrary, workstreams } from "./schema";
import type { BriefPayload } from "@/lib/schemas/brief";
import { resolveDraft } from "@/server/copy/resolve-draft";
import { runGuardrails } from "@/server/guardrails";
import { expectedDaysFor, factsFor, knownDayCounts } from "@/server/guardrails/facts-for";
import { itemLabel } from "@/server/copy/expected-cells";
import { parseCellKey } from "@/lib/schemas/variant-key";
import { touchpointsFor } from "@/lib/schemas/brief";
import { templateFor } from "@/server/templates/registry";
import type { GoldCell } from "./examples/types";
import { earlyRenewalBrief, earlyRenewalCells } from "./examples/early-renewal";
import { upgradeBrief, upgradeCells } from "./examples/upgrade";
import { heypoloBrief, heypoloCells } from "./examples/heypolo";

export const GOLD_CAMPAIGNS: Array<{ brief: () => BriefPayload; cells: GoldCell[]; tags: string[] }> = [
  { brief: earlyRenewalBrief, cells: earlyRenewalCells, tags: ["early-renewal", "retention-flow", "verticals", "pricing-dp"] },
  { brief: upgradeBrief, cells: upgradeCells, tags: ["upgrade", "retention-flow", "pricing-dp"] },
  { brief: heypoloBrief, cells: heypoloCells, tags: ["x-sell", "partner", "angles", "reminders"] },
];

/**
 * Resolves one campaign's gold cells to stored payloads and checks them. Pure
 * apart from the disclaimer ids, so the test can call it without a database.
 */
export function resolveGold(
  campaign: (typeof GOLD_CAMPAIGNS)[number],
  knownDisclaimerIds: string[],
): Array<{ cellKey: string; touchpointKey: string; variantKey: string; block: string; payload: ReturnType<typeof resolveDraft>["byCell"] extends Map<string, infer P> ? P : never; label: string }> {
  const brief = campaign.brief();
  const resolved = resolveDraft(brief, {
    cells: campaign.cells.map((c) => ({
      touchpointId: c.touchpointKey,
      axisValues: c.axisValues,
      angle: "",
      email: c.email ? { ...c.email, body: { ...c.email.body } } : null,
      notifications: {
        modalBody: "", slideUpBody: "", pushTitle: "", pushBody: "", modalTitle: "",
        modalCtaLabel: "", contentCardTitle: "", contentCardBody: "",
        ...c.notifications,
      },
      notes: [],
    })),
    rationale: "",
    changeNotes: [],
  });

  const out = [];
  for (const [key, payload] of resolved.byCell) {
    const ref = parseCellKey(key)!;
    const cell = { touchpointKey: ref.touchpointKey, variantKey: ref.variantKey };
    const tp = touchpointsFor(brief).find((t) => t.key === ref.touchpointKey);
    const templateKey = tp?.templateKey || brief.templateKey;
    const lint = runGuardrails(
      payload,
      factsFor(brief, cell),
      {
        expectedDays: expectedDaysFor(brief, cell),
        knownDays: knownDayCounts(brief),
        templateSupportsBullets: templateFor(templateKey)?.supportsBullets,
      },
      { knownDisclaimerIds },
    );
    const label = itemLabel({ touchpointKey: ref.touchpointKey, channel: ref.block, variantKey: ref.variantKey }, brief);
    const blocking = lint.filter((l) => l.level === "fail");
    if (blocking.length)
      throw new Error(
        `Gold example "${brief.campaignName} · ${label}" fails its own guardrails:\n` +
          blocking.map((b) => `  ${b.rule}: ${b.detail}`).join("\n"),
      );
    out.push({ cellKey: key, ...ref, payload, label: `${brief.campaignName} · ${label}` });
  }
  return out;
}

export async function seedExamples(workstreamId?: string): Promise<{ created: number; skipped: number }> {
  const ws =
    (workstreamId ? await db.query.workstreams.findFirst({ where: eq(workstreams.id, workstreamId) }) : null) ??
    (await db.query.workstreams.findFirst({ where: eq(workstreams.slug, "nordvpn-retention") })) ??
    (await db.query.workstreams.findFirst());
  if (!ws) throw new Error("no workstream yet — run `npm run seed:admin` first");
  const known = (await db.query.disclaimers.findMany({ where: eq(disclaimers.active, true) })).map((d) => d.id);

  let created = 0;
  let skipped = 0;
  for (const campaign of GOLD_CAMPAIGNS) {
    for (const row of resolveGold(campaign, known)) {
      const existing = await db.query.exampleLibrary.findFirst({
        where: and(eq(exampleLibrary.label, row.label), eq(exampleLibrary.workstreamId, ws.id)),
      });
      if (existing) {
        skipped++;
        continue;
      }
      await db.insert(exampleLibrary).values({
        workstreamId: ws.id,
        label: row.label,
        tags: campaign.tags,
        briefPayload: campaign.brief(),
        approvedCopyPayload: row.payload,
        touchpointKey: row.touchpointKey,
        variantKey: row.variantKey,
        block: row.block,
        quality: "gold",
        source: "manual",
        active: true,
      });
      created++;
    }
  }
  return { created, skipped };
}

if (process.argv[1] && /seed-examples\.ts$/.test(process.argv[1]))
  seedExamples()
    .then((r) => console.log(`[examples] ${r.created} gold example(s) added, ${r.skipped} already present`))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
