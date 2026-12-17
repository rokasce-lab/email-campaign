import {
  axesFor,
  axesForBlock,
  axesForField,
  quotableValues,
  touchpointsFor,
  type BriefPayload,
  type BriefTouchpoint,
} from "@/lib/schemas/brief";
import { BLOCK_LABELS } from "@/lib/schemas/blocks";
import { LANDING_PAGE_KEY } from "@/lib/brief-keys";
import { generatedRows, DEFAULT_BLOCK_LIMITS, type RowKey } from "@/lib/schemas/field-registry";
import { expectedCells, type ExpectedCell } from "@/server/copy/expected-cells";
import { factsFor, expectedDaysFor } from "@/server/guardrails/facts-for";
import { encodeVariantKey, variantTuples } from "@/lib/schemas/variant-key";
import { templateFor } from "@/server/templates/registry";
import { exampleLines } from "./guidance";
import type { GenerateRequest } from "./provider";

/**
 * Prompt assembly, in three versioned layers (charter → exemplars → brief).
 *
 * **The split between the two functions is a caching contract, not a style
 * choice.** `buildSystemPrompt` must contain nothing that varies between
 * requests: it sits above the `cache_control` breakpoint, so one volatile value
 * in here costs a cache read on every call. Anything request-specific — the
 * brief, the target cells, the locked fields — belongs in `buildUserMessage`,
 * which is after the breakpoint. The voice and the team's examples may differ
 * by product, as the exemplars after them do, but never by request.
 *
 * v4 is about shape and sequence. The archived v3 drafts were 100-word
 * promotional emails with bullets for a campaign whose approved copy is 30
 * words and one offer line: the prompt asked for 60–150 words and never said
 * what the template holds, which rows are shared across cells, or what the
 * earlier sends already said. Each of those is now stated.
 */
export const PROMPT_VERSION = "system@v4";

export function buildSystemPrompt(
  request: Pick<GenerateRequest, "voiceCharter" | "limits" | "bannedClaims" | "copyExamples">,
): string {
  const l = request.limits;
  const parts = [
    "You draft first-version marketing copy for retention lifecycle campaigns of NordVPN, NordPass and other products; the brief names the sender. A human copywriter reviews and edits everything you produce; you are the first draft, not the final word.",
    "",
    "## Voice charter",
    request.voiceCharter ||
      "Prioritise value through everyday human situations. Simplicity is the core principle.",
    ...(request.copyExamples?.length
      ? [
          "",
          "## Examples from the team's pages",
          "What the team wants (Good) and does not want (Not this) in this product's copy. Follow the pattern, never copy the wording, and never take a number, price or code from an example.",
          ...exampleLines(request.copyExamples),
        ]
      : []),
    "",
    "## What the copywriters actually produce",
    "The approved examples are the target, not a lower bound. A retention email body is usually one opening sentence that states the situation and the value, one offer line, and at most one closing line — 25–45 words. Feature lists appear only when the brief lists features AND the template has a bullet slot. Never pad to a word count; if the brief is one idea, the email is one idea.",
    "",
    "## How a campaign is shaped",
    "A campaign has sends (touchpoints) — one send moment each, in order — and zero or more variant axes (for example vertical A/B, pricing Main/DP). One CELL is one send combined with one value from every axis that applies to it. You are asked for a set of cells and you return exactly that set, no more and no fewer.",
    "",
    "## Write the email. The notification copy is derived from it.",
    "For each cell you write the email. The system then builds the notification copy from that email:",
    "",
    "    PUSH title   = the chosen email subject",
    "    PUSH body    = the email pre-header",
    "    MODAL title  = the email header",
    "    MODAL CTA    = the email CTA label",
    "    CONTENT CARD = the MODAL values",
    "",
    "You write only the parts that cannot be copied:",
    "- `modalBody` — the email body condensed into one short paragraph. Leave the offer out; it is added for you.",
    "- `slideUpBody` — the shortest useful form, one or two sentences.",
    "",
    "Fill `pushTitle`, `pushBody`, `modalTitle`, `modalCtaLabel`, `contentCardTitle` or `contentCardBody` ONLY when the email field would not work in that place — most often when the subject is longer than the push title limit. A field you leave empty inherits the email's wording, which is usually right. The copywriter can override any of it afterwards, so do not pad.",
    "",
    "## Hard constraints",
    `- Subject: aim for ${l.subjectTarget} characters, never exceed ${l.subjectMax}. Give up to 3 distinct options.`,
    `- Pre-header: ${l.preheaderMin}–${l.preheaderMax} characters.`,
    `- CTA: ${l.ctaWordsMin}–${l.ctaWordsMax} words. Copy on a visual: ${l.copyOnVisualWordsMax} words maximum, and only when the template has an image.`,
    `- Body: ${l.bodyWordsMin}–${l.bodyWordsMax} words in total. Prefer the shorter end unless the examples for this workstream run longer.`,
    `- Bullets only where the send's template lists a bullet slot; at most ${l.bulletsMax}, each lead at most ${l.bulletLeadWordsMax} words. Otherwise \`bullets\` is [].`,
    "- Notification character limits are stated per block in the request. They are targets, not walls: if a limit cannot be met without losing the value, write the shortest true version and say why in `notes`.",
    "",
    "## Notes",
    "Use `notes` for what the copywriter needs to edit fast: a risk, a fact that did not fit, an angle you rejected and why. One or two per cell at most. Never restate the copy.",
  ];

  if (request.bannedClaims.length)
    parts.push(
      "",
      "## Claims you may never make",
      ...request.bannedClaims.map((c) => `- ${c}`),
    );

  parts.push(
    "",
    "## Rules that are checked mechanically after you answer",
    "- Every number, price, percentage and code you write MUST appear verbatim in the fact sheet for THAT CELL. Different cells have different prices and different day counts. Never round, reformat, invent, or carry a value from one cell into another.",
    "- Never write a URL. Reference a URL by its key from the fact sheet.",
    "- Never write legal or disclaimer text. Set `disclaimerId` to an ID the request lists; the system resolves the wording.",
    "- Never write the sign-off. The system appends it.",
    "- The background section is context only. Never quote from it and never take a URL from it.",
    "- Cells that differ on an axis must differ in ANGLE, not in word choice.",
    "- Some fields are marked as written by a human. Return those byte-identical; the whole response is rejected if any differs.",
  );

  return parts.join("\n");
}

/** "vertical=A, pricing=DP" in the brief's own labels. */
function describeTuple(brief: BriefPayload, cell: ExpectedCell): string {
  const axes = axesFor(brief);
  const bits: string[] = [];
  for (const axis of axes) {
    const valueKey = cell.tuple[axis.key];
    if (!valueKey) continue;
    const value = axis.values.find((v) => v.key === valueKey);
    bits.push(`${axis.key}=${value?.label || valueKey}`);
  }
  return bits.length ? bits.join(", ") : "(single variant)";
}

/** What the layout holds, so the model does not write for slots that do not exist. */
export function describeTemplate(key: string, limits: GenerateRequest["limits"]): string {
  const t = templateFor(key);
  if (!t) return `Email template: ${key}`;
  const holds = [
    "header",
    "opening",
    "optional short paragraphs",
    ...(t.supportsIcons
      ? [`a list of icon rows (up to ${limits.bulletsMax}): each is a bullet in \`bullets\`, shown beside an icon, with a lead of a few words`]
      : t.supportsBullets
        ? [`a bullet list (up to ${limits.bulletsMax}, short lead each)`]
        : []),
    "optional offer line",
    "optional closing",
    "CTA button",
  ];
  const extras = [
    t.supportsBullets ? "" : "No bullet slot — `bullets` must be [].",
    t.requiresHero
      ? `A full-width hero image sits under the opening, above the paragraphs — \`copyOnVisual\` is the line on it (${limits.copyOnVisualWordsMax} words maximum).`
      : t.requiresSpot
        ? 'A small spot illustration sits beside the opening, so keep the opening to two or three short lines. The illustration carries no text — `copyOnVisual` must be "".'
        : 'No image — `copyOnVisual` must be "".',
  ].filter(Boolean);
  return `Template \`${key}\` (${t.name}) holds: ${holds.join(", ")}; signature and disclaimer are added by the system. ${extras.join(" ")}`;
}

function describeTouchpoint(
  brief: BriefPayload,
  tp: BriefTouchpoint,
  cells: ExpectedCell[],
  position: { index: number; count: number } | null,
  limits: GenerateRequest["limits"],
): string[] {
  const lines: string[] = [];
  const heading = [tp.name || tp.key, tp.timing].filter(Boolean).join(" — ");
  const where = position
    ? ` — send ${position.index} of ${position.count}`
    : tp.scope === "period"
      ? " — shown for the whole period, not tied to one send"
      : "";
  lines.push(`### Touchpoint \`${tp.key}\` — ${heading}${where}`);

  const blocks = tp.blocks.map((b) => {
    const resolved = {
      titleLimit: b.titleLimit ?? DEFAULT_BLOCK_LIMITS[b.kind].titleLimit,
      bodyLimit: b.bodyLimit ?? DEFAULT_BLOCK_LIMITS[b.kind].bodyLimit,
    };
    const caps = [
      resolved.titleLimit != null ? `title ≤${resolved.titleLimit}` : null,
      resolved.bodyLimit != null ? `body ≤${resolved.bodyLimit}` : null,
    ].filter(Boolean);
    const rows = generatedRows(b.kind).map((r) => r.key);
    return `${BLOCK_LABELS[b.kind]}${caps.length ? ` (${caps.join(", ")})` : ""} → ${rows.join(", ")}`;
  });
  lines.push(`Blocks: ${blocks.join(" · ")}`);

  if (tp.blocks.some((b) => b.kind === "email"))
    lines.push(describeTemplate(tp.templateKey || brief.templateKey, limits));
  if (tp.disclaimerId)
    lines.push(
      `Disclaimer for this touchpoint: \`${tp.disclaimerId}\` — use this ID, do not choose another.`,
    );
  if (tp.urlRef) lines.push(`CTA URL key: \`${tp.urlRef}\``);
  if (tp.mainTopic) lines.push(`Main topic for this send: ${tp.mainTopic}`);
  if (tp.otherElements) lines.push(`Other elements for this send: ${tp.otherElements}`);

  const emailCells = cells.filter((c) => c.block === "email");
  lines.push(
    `Cells wanted here: ${emailCells.length} — ${emailCells
      .map((c) => `[${describeTuple(brief, c)}]`)
      .join(" ")}`,
  );
  return lines;
}

/**
 * Where the brief narrows a row below the email block's axes — Early Renewal's
 * one subject per vertical spanning Main and DP — say so, and say who wins.
 */
function sharedRowsFor(brief: BriefPayload, tp: BriefTouchpoint): string[] {
  const emailBlock = tp.blocks.find((b) => b.kind === "email");
  if (!emailBlock) return [];
  const axes = axesFor(brief);
  const blockAxes = axesForBlock(brief, tp, emailBlock);
  const label = (row: RowKey) =>
    ({ subject: "subjectOptions", preheader: "preheader", header: "header", copyOnVisual: "copyOnVisual" })[row as string] ?? row;
  const narrowed: Array<{ row: RowKey; axes: string[] }> = [];
  for (const row of ["subject", "preheader", "header", "copyOnVisual"] as RowKey[]) {
    const rowAxes = axesForField(brief, tp, emailBlock, row);
    if (rowAxes.length < blockAxes.length) narrowed.push({ row, axes: rowAxes });
  }
  if (narrowed.length === 0) return [];

  const lines: string[] = [];
  const byAxes = new Map<string, RowKey[]>();
  for (const n of narrowed) {
    const k = n.axes.join(",");
    byAxes.set(k, [...(byAxes.get(k) ?? []), n.row]);
  }
  for (const [axesKey, rows] of byAxes) {
    const rowAxes = axesKey ? axesKey.split(",") : [];
    const differing = blockAxes.filter((a) => !rowAxes.includes(a));
    const groups = new Map<string, string[]>();
    for (const tuple of variantTuples(axes, blockAxes)) {
      const projection = encodeVariantKey(
        Object.fromEntries(rowAxes.map((a) => [a, tuple[a]]).filter(([, v]) => v)),
      );
      const cellLabel = `[${Object.entries(tuple)
        .map(([a, v]) => axes.find((x) => x.key === a)?.values.find((x) => x.key === v)?.label || v)
        .join(", ")}]`;
      groups.set(projection, [...(groups.get(projection) ?? []), cellLabel]);
    }
    const pairs = [...groups.values()].filter((g) => g.length > 1);
    if (pairs.length === 0) continue;
    const fields = rows.map((r) => `\`${label(r)}\``).join(", ");
    lines.push(
      `In \`${tp.key}\` the email rows ${rows.join(", ")} split on ${rowAxes.length ? rowAxes.map((a) => `\`${a}\``).join(" and ") : "no axis"} only. ` +
        `${pairs.map((g) => g.join(" and ")).join("; ")} must carry identical ${fields}. Only \`body\` differs across ${differing.map((a) => `\`${a}\``).join(", ")}. ` +
        `If siblings differ, the server keeps the first cell's version and discards the other.`,
    );
  }
  return lines;
}

export function buildUserMessage(request: GenerateRequest): string {
  const { brief, limits } = request;
  const allTouchpoints = touchpointsFor(brief);
  const sends = allTouchpoints.filter((t) => t.scope === "touchpoint");
  const positionOf = (tp: BriefTouchpoint) => {
    const i = sends.findIndex((s) => s.key === tp.key);
    return i >= 0 ? { index: i + 1, count: sends.length } : null;
  };
  const targets = request.targetTouchpointKeys?.length
    ? allTouchpoints.filter((t) => request.targetTouchpointKeys!.includes(t.key))
    : allTouchpoints;
  const filter = request.axisFilter ?? {};
  const inFilter = (c: ExpectedCell) =>
    Object.entries(filter).every(([axis, values]) => !c.tuple[axis] || values.includes(c.tuple[axis]));
  const cells = expectedCells(brief).filter(
    (c) => targets.some((t) => t.key === c.touchpointKey) && inFilter(c),
  );

  const parts = [
    "## Campaign",
    JSON.stringify(
      {
        campaignName: brief.campaignName,
        promotedAction: brief.promotedAction,
        mainTg: brief.mainTg,
        valueForTg: brief.valueForTg,
        desiredOutcome: brief.desiredOutcome,
        timing: brief.timing,
      },
      null,
      2,
    ),
    "",
    // Verbatim, never summarised. This is the copywriter's actual instruction,
    // and it is where the campaign's prohibitions live — any paraphrase loses
    // them.
    "## Main topic — the retention team's instruction, verbatim",
    brief.mainMessage || "(none)",
  ];

  const directions = [
    brief.headerDirection && `Header: ${brief.headerDirection}`,
    brief.bodyDirection && `Body: ${brief.bodyDirection}`,
    brief.ctaDirection && `CTA: ${brief.ctaDirection}`,
    brief.endingDirection && `Ending: ${brief.endingDirection}`,
    brief.copyOnVisual && `Copy on visual: ${brief.copyOnVisual}`,
    brief.visualDirection &&
      `The visual (context for the copy on it, never quoted): ${brief.visualDirection}`,
  ].filter((line): line is string => Boolean(line));
  if (directions.length) parts.push("", "## Field directions", ...directions);

  const axes = axesFor(brief);
  if (axes.length) {
    parts.push("", "## Axes");
    for (const axis of axes) {
      parts.push(`**${axis.label || axis.key}** (\`${axis.key}\`)`);
      for (const v of axis.values) {
        parts.push(`- \`${v.key}\` (${v.label || v.key})${v.instruction ? ` — ${v.instruction.replace(/\n/g, "\n    ")}` : ""}`);
        const overrides = [
          v.timing && `timing: ${v.timing}`,
          v.mainTopic && `main topic: ${v.mainTopic}`,
          v.otherElements && `other elements: ${v.otherElements}`,
          v.copyOnVisual && `copy on visual: ${v.copyOnVisual}`,
          v.urlRef && `URL: \`${v.urlRef}\`${v.urlNote ? ` (${v.urlNote})` : ""}`,
        ].filter(Boolean);
        if (overrides.length) parts.push(`    ${overrides.join(" · ")}`);
      }
    }
  }

  parts.push("", "## Produce");
  for (const tp of targets) {
    parts.push(
      ...describeTouchpoint(
        brief,
        tp,
        cells.filter((c) => c.touchpointKey === tp.key),
        positionOf(tp),
        limits,
      ),
      "",
    );
  }

  const shared = targets.flatMap((tp) => sharedRowsFor(brief, tp));
  if (shared.length) parts.push("## Rows shared across cells", ...shared, "");

  // Per-cell fact sheets. A campaign whose verticals quote different prices
  // cannot be given one flat sheet — that is how a sibling's price ends up in
  // the wrong email.
  parts.push("## Cell fact sheets — the only values you may quote, per cell");
  const emailCells = cells.filter((c) => c.block === "email");
  for (const cell of emailCells) {
    const facts = factsFor(brief, cell);
    const days = expectedDaysFor(brief, cell);
    parts.push(
      `### \`${cell.touchpointKey}\` / ${describeTuple(brief, cell)}`,
      JSON.stringify(
        {
          productName: facts.productName,
          priceMonthly: facts.priceMonthly,
          priceTotal: facts.priceTotal,
          couponCode: facts.couponCode,
          vatNote: facts.vatNote,
          offerWindowDays: facts.offerWindowDays,
          daysBeforeExpiry: days,
          urlKeys: facts.urls.map((u) => u.key),
          extra: facts.extra,
        },
        null,
        2,
      ),
      `Quotable strings: ${quotableValues(facts)
        .map((v) => JSON.stringify(v))
        .join(", ")}`,
      "",
    );
  }

  const links = brief.facts.urls.filter((u) => u.key !== LANDING_PAGE_KEY);
  if (links.length)
    parts.push(
      "## Links you may put in the text",
      "To link words, write them as [the words](key) with one of these keys, for example [Terms and Conditions](terms_and_conditions_url). Never write the address itself. A link goes only in running text: the opening, a paragraph, a bullet's text, the closing, or a message body. Never in a subject, pre-header, header, title, CTA label or bullet lead. Every email must carry each of these links once, in the sentence where it fits best; the brief may say where. In push and in-app messages a link is optional.",
      ...links.map((u) => `- \`${u.key}\`: ${u.label || u.url}`),
      "",
    );

  parts.push(
    "## Background — read, never quote, never take URLs from",
    brief.contextForAi || "(none)",
  );

  // The other sends: what the earlier ones said, so this one escalates rather
  // than repeats; what is still to come, so the strongest urgency is kept back.
  const others = (request.otherSends ?? []).filter(
    (o) => !targets.some((t) => t.key === o.touchpointKey),
  );
  if (others.length) {
    parts.push(
      "",
      "## Other sends in this campaign — do not reuse their subjects or headers; escalate from the earlier ones",
    );
    for (const o of others) {
      const pos = o.position ? `send ${o.position} of ${o.count} ` : "";
      const state =
        o.state === "written_this_run"
          ? "written earlier in this run"
          : o.state === "current_draft"
            ? "current draft"
            : "not yet written";
      parts.push(`- ${pos}\`${o.touchpointKey}\` — ${[o.name, o.timing].filter(Boolean).join(" — ")} (${state})`);
      for (const c of o.cells)
        parts.push(
          `    ${c.variantLabel || "—"}: subject "${c.subject}" · header "${c.header}"${c.preheader ? ` · pre-header "${c.preheader}"` : ""}`,
        );
    }
    const later = others.filter((o) => o.state === "unwritten" && o.position && o.position > (positionOf(targets[0]) ?? { index: 0 }).index);
    if (later.length) parts.push("    Keep the strongest urgency for the later sends.");
  }

  if (request.lockedFields.length)
    parts.push(
      "",
      "## Fields you must not change",
      "These were written or approved by a human. Return each one byte-identical; the whole response is rejected if any differs.",
      ...request.lockedFields.map((f) => `- ${f.path}: ${JSON.stringify(f.text)}`),
    );

  if (request.instruction || request.changeRequests?.length) {
    parts.push(
      "",
      "## Requested changes",
      "Change only what this feedback requires; return the full set of cells and list what you changed in `changeNotes`.",
    );
    if (request.instruction)
      parts.push(`- From the copywriter, for this run (applies to every cell): ${JSON.stringify(request.instruction)}`);
    for (const c of request.changeRequests ?? []) parts.push(`- ${c.path}: ${c.body}`);
  }

  return parts.join("\n");
}

export { encodeVariantKey };
