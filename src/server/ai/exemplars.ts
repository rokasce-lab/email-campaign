/**
 * The few-shot corpus: finished campaigns, printed whole.
 *
 * The example library holds one row per approved cell. The prompt wants
 * campaigns, not rows — an escalation is only visible when send 1 and send 4
 * sit next to each other — so rows are grouped by campaign, ranked by how much
 * they resemble the brief in hand, and rendered in send order with a footer
 * that states the shape they have in common. That footer is what stops the
 * model reading three short examples and still writing 120 words.
 *
 * Selection is deterministic per campaign so every chunk of a run, and every
 * rerun on the same campaign, sends the same cached bytes.
 */
import { and, asc, eq } from "drizzle-orm";
import { canonicalTemplateKey } from "@/lib/email-layout";
import type { DB } from "@/server/db";
import { exampleLibrary } from "@/server/db/schema";
import {
  axesFor,
  touchpointsFor,
  type BriefPayload,
} from "@/lib/schemas/brief";
import { BLOCK_KINDS, type BlockKind } from "@/lib/schemas/blocks";
import { walkFields, type CopyPayload } from "@/lib/schemas/copy";
import { toWire } from "@/lib/schemas/inflate";
import { decodeVariantKey, variantDisplayLabel, variantTuples, encodeVariantKey } from "@/lib/schemas/variant-key";
import { words } from "@/server/guardrails/lint";
import type { CondensedBrief, ExemplarCampaign, ExemplarCell } from "./provider";

export function condenseBrief(brief: BriefPayload): CondensedBrief {
  return {
    campaignName: brief.campaignName,
    promotedAction: brief.promotedAction,
    mainTg: brief.mainTg,
    valueForTg: brief.valueForTg,
    mainMessage: brief.mainMessage,
    otherElements: brief.contextForAi,
    templateKey: brief.templateKey,
    axes: Object.fromEntries(
      axesFor(brief).map((a) => [
        a.key,
        Object.fromEntries(a.values.map((v) => [v.key, v.instruction || v.label])),
      ]),
    ),
    touchpoints: touchpointsFor(brief).map((t) => ({
      key: t.key,
      name: t.name,
      timing: t.timing,
      templateKey: t.templateKey || brief.templateKey,
    })),
  };
}

/** Examples stored before the two template choices carry the old key; it matches its new name. */
const templateTag = (key: string) => `template:${canonicalTemplateKey(key)}`;

/** Coarse features a brief shares with an example: axis keys, template, name words. */
export function briefTags(brief: BriefPayload): string[] {
  const tags = new Set<string>();
  for (const a of axesFor(brief)) tags.add(`axis:${a.key}`);
  tags.add(templateTag(brief.templateKey));
  for (const w of brief.campaignName.toLowerCase().split(/[^a-z]+/))
    if (w.length > 3) tags.add(w);
  return [...tags];
}

type Row = typeof exampleLibrary.$inferSelect;

export async function selectExemplars(
  db: DB,
  opts: { workstreamId: string | null; brief: BriefPayload; maxCampaigns?: number; maxChars?: number },
): Promise<ExemplarCampaign[]> {
  const maxCampaigns = opts.maxCampaigns ?? 3;
  const maxChars = opts.maxChars ?? 40_000;

  const rowsOf = (quality: "gold" | "ok", workstreamId: string | null) =>
    db.query.exampleLibrary.findMany({
      where: and(
        eq(exampleLibrary.active, true),
        eq(exampleLibrary.quality, quality),
        ...(workstreamId ? [eq(exampleLibrary.workstreamId, workstreamId)] : []),
      ),
      orderBy: [asc(exampleLibrary.createdAt), asc(exampleLibrary.id)],
    });

  const want = new Set(briefTags(opts.brief));
  const rank = (rows: Row[]) =>
    groupByCampaign(rows)
      .map((c) => ({ c, overlap: c.tags.filter((t) => want.has(t.startsWith("template:") ? templateTag(t.slice(9)) : t)).length }))
      .sort((a, b) => b.overlap - a.overlap || a.c.firstCreated - b.c.firstCreated)
      .map((r) => r.c);

  // The workstream's gold first. Short of three, its signed-off campaigns fill
  // in, but only cells a person wrote or edited: AI copy approved untouched
  // would teach the model from itself (DESIGN.md §11). Only a workstream with
  // neither borrows other workstreams' gold.
  let goldRanked = rank(await rowsOf("gold", opts.workstreamId));
  const goldNames = new Set(goldRanked.map((c) => c.campaignName));
  const okRanked =
    goldRanked.length >= maxCampaigns || !opts.workstreamId
      ? []
      : rank((await rowsOf("ok", opts.workstreamId)).filter((r) => personWrote(r.approvedCopyPayload))).filter(
          (c) => !goldNames.has(c.campaignName),
        );
  if (goldRanked.length === 0 && okRanked.length === 0 && opts.workstreamId)
    goldRanked = rank(await rowsOf("gold", null));

  const ranked = [...goldRanked, ...okRanked];
  if (ranked.length === 0) return [];

  const out: ExemplarCampaign[] = [];
  let chars = 0;
  for (const c of ranked) {
    if (out.length >= maxCampaigns) break;
    const size = JSON.stringify(c.exemplar).length;
    if (out.length > 0 && chars + size > maxChars) break;
    out.push(c.exemplar);
    chars += size;
  }
  return out;
}

/** A cell with at least one field whose final words a person wrote. */
const personWrote = (payload: CopyPayload): boolean =>
  walkFields(payload).some((f) => f.field.source === "human" && f.field.text.trim() !== "");

function groupByCampaign(rows: Row[]) {
  const byName = new Map<string, Row[]>();
  for (const r of rows) {
    const name = r.briefPayload.campaignName || r.label.split(" · ")[0];
    byName.set(name, [...(byName.get(name) ?? []), r]);
  }
  return [...byName.entries()].map(([campaignName, list]) => {
    const brief = list[0].briefPayload;
    const tags = [...new Set([...briefTags(brief), ...list.flatMap((r) => r.tags)])];
    return {
      campaignName,
      tags,
      firstCreated: Math.min(...list.map((r) => r.createdAt.getTime())),
      exemplar: {
        campaignName,
        tags,
        brief: condenseBrief(brief),
        cells: orderCells(brief, list),
      } satisfies ExemplarCampaign,
    };
  });
}

/** Send order, then declared variant order, then block order. */
function orderCells(brief: BriefPayload, rows: Row[]): ExemplarCell[] {
  const tps = touchpointsFor(brief);
  const tpIndex = new Map(tps.map((t, i) => [t.key, i]));
  const axes = axesFor(brief);
  const variantIndex = new Map(variantTuples(axes).map((t, i) => [encodeVariantKey(t), i]));
  const rank = (r: Row) => {
    const tp = tpIndex.get(r.touchpointKey ?? "") ?? 99;
    const vk = r.variantKey ?? "-";
    // A coarser cell (vertical only) sorts with the first full tuple that covers it.
    const v =
      variantIndex.get(vk) ??
      variantTuples(axes).findIndex((t) =>
        Object.entries(decodeVariantKey(vk)).every(([a, val]) => t[a] === val),
      );
    const b = BLOCK_KINDS.indexOf((r.block ?? r.approvedCopyPayload.channel) as BlockKind);
    return tp * 10_000 + (v < 0 ? 99 : v) * 100 + (b < 0 ? 99 : b);
  };
  return [...rows]
    .sort((a, b) => rank(a) - rank(b))
    .map((r) => {
      const tp = tps.find((t) => t.key === r.touchpointKey);
      return {
        touchpointKey: r.touchpointKey ?? "",
        touchpointName: tp?.name ?? r.touchpointKey ?? "",
        timing: tp?.timing ?? "",
        variantLabel: r.variantKey ? variantDisplayLabel(axes, r.variantKey) : "",
        block: (r.block ?? r.approvedCopyPayload.channel) as BlockKind,
        copy: toWire(r.approvedCopyPayload),
      };
    });
}

/* --------------------------------------------------------------- rendering */

export const NO_EXEMPLARS =
  "No approved examples have been marked gold yet. Follow the voice charter closely.";

export function renderExemplarBlock(campaigns: ExemplarCampaign[]): string {
  if (campaigns.length === 0) return NO_EXEMPLARS;
  const blocks = campaigns.map((c, i) => {
    const lines = [
      `--- APPROVED CAMPAIGN ${i + 1} of ${campaigns.length} — ${c.campaignName} ---`,
      `BRIEF (condensed): ${JSON.stringify(c.brief)}`,
      "APPROVED COPY, in send order:",
    ];
    let lastHeading = "";
    for (const cell of c.cells) {
      const heading = `### ${cell.touchpointKey} · ${[cell.touchpointName, cell.timing].filter(Boolean).join(" · ")}${cell.variantLabel ? ` · ${cell.variantLabel}` : ""}`;
      if (heading !== lastHeading) {
        lines.push("", heading);
        lastHeading = heading;
      }
      lines.push(`${cell.block}: ${JSON.stringify(cell.copy)}`);
    }
    return lines.join("\n");
  });
  return [...blocks, "", shapeFooter(campaigns)].join("\n\n");
}

/** The shape the examples have in common, stated so it is imitated. */
export function shapeFooter(campaigns: ExemplarCampaign[]): string {
  const emails = campaigns.flatMap((c) => c.cells.filter((x) => x.block === "email"));
  if (emails.length === 0) return "";
  const stats = emails.map((e) => emailShape(e.copy));
  const bodies = stats.map((s) => s.bodyWords).sort((a, b) => a - b);
  const median = bodies[Math.floor(bodies.length / 2)];
  const withBullets = stats.filter((s) => s.bullets > 0).length;
  const subj = stats.flatMap((s) => s.subjectChars);
  const pre = stats.map((s) => s.preheaderChars).filter((n) => n > 0);
  const cta = stats.map((s) => s.ctaWords).filter((n) => n > 0);
  const range = (xs: number[]) => (xs.length ? `${Math.min(...xs)}–${Math.max(...xs)}` : "—");
  return [
    "Shape of the approved copy above — match it:",
    `- Email body: median ${median} words (range ${range(bodies)}).${withBullets === 0 ? " No bullets anywhere." : ` Bullets in ${withBullets} of ${emails.length} emails, only where the template has a slot.`}`,
    `- Subjects: ${range(subj)} characters. Pre-headers: ${range(pre)} characters. CTA: ${range(cta)} words.`,
    "- Reminders escalate and never repeat an earlier send's subject or header.",
  ].join("\n");
}

function emailShape(copy: unknown) {
  const e = copy as {
    subjectOptions?: string[];
    preheader?: string;
    body?: { opening?: string; paragraphs?: string[]; bullets?: Array<{ lead: string; text: string }>; offerLine?: string; closing?: string };
    ctaLabel?: string;
  };
  const bodyText = [
    e.body?.opening ?? "",
    ...(e.body?.paragraphs ?? []),
    ...(e.body?.bullets ?? []).map((b) => `${b.lead} ${b.text}`),
    e.body?.offerLine ?? "",
    e.body?.closing ?? "",
  ].join(" ");
  return {
    bodyWords: words(bodyText),
    bullets: e.body?.bullets?.length ?? 0,
    subjectChars: (e.subjectOptions ?? []).map((s) => s.length),
    preheaderChars: (e.preheader ?? "").length,
    ctaWords: words(e.ctaLabel ?? ""),
  };
}

/** Exposed for the seed and the shape test: the wire form of a stored payload. */
export const wireOf = (payload: CopyPayload): unknown => toWire(payload);
