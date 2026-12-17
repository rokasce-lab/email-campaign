/**
 * The brief builder: simple choices in, the structural model out.
 *
 * A retention manager ticks "Verticals A/B" and "Price shown / DP", adds four
 * sends with a timing each, and this module writes the axes, the touchpoints,
 * the per-row axis splits and every key. The storage schema is unchanged and
 * the grid math in the field registry is untouched — presets are generators
 * that write the same `fields[row].axes` overrides a hand-built brief holds,
 * so the Early Renewal example built through this API parses to the same bytes.
 *
 * Every function is pure and returns a new payload.
 */
import {
  axesFor,
  touchpointsFor,
  type AxisValue,
  type BriefAxis,
  type BriefPayload,
  type BriefTouchpoint,
  type ChannelBlock,
} from "./schemas/brief";
import { BLOCK_KINDS, type BlockKind } from "./schemas/blocks";
import {
  BLOCK_ROWS,
  DEFAULT_BLOCK_LIMITS,
  type RowKey,
} from "./schemas/field-registry";
import {
  presetById,
  ruleAdmits,
  type AxisPreset,
  type PresetId,
} from "./schemas/brief-presets";
import {
  deriveAxisKey,
  deriveSendKey,
  deriveUrlKey,
  deriveValueKey,
  LANDING_PAGE_KEY,
  uniqueKey,
} from "./brief-keys";
import type { FactCandidate } from "./schemas/brief-proposal";

/* ------------------------------------------------------------------ blanks */

export const blankValue = (key: string, label: string): AxisValue => ({
  key,
  label,
  instruction: "",
  facts: {},
  timing: "",
  mainTopic: "",
  otherElements: "",
  urlRef: "",
  urlNote: "",
  copyOnVisual: "",
  escalationIndex: null,
});

export const blankBlock = (kind: BlockKind): ChannelBlock => ({
  kind,
  label: "",
  titleLimit: DEFAULT_BLOCK_LIMITS[kind].titleLimit,
  bodyLimit: DEFAULT_BLOCK_LIMITS[kind].bodyLimit,
  fields: {},
});

/* ------------------------------------------------------------- row rules */

/** `${touchpointKey}/${block}/${row}` — how a manually edited row is remembered. */
export const rowId = (tp: string, block: BlockKind, row: RowKey): string =>
  `${tp}/${block}/${row}`;

const sameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((k) => b.includes(k));

/** The axes a copywriter row splits on according to the presets alone. */
export function derivedRowAxes(
  brief: BriefPayload,
  tp: BriefTouchpoint,
  row: RowKey,
): string[] {
  const scope = tp.axes ?? brief.axes.map((a) => a.key);
  return brief.axes
    .filter((a) => scope.includes(a.key))
    .filter((a) => ruleAdmits(presetById(a.preset)?.rows, row))
    .map((a) => a.key);
}

/**
 * Rows whose stored split differs from what the presets would derive — the
 * ones a person set in the Advanced grid. Computed on load so a reload does
 * not forget that they were deliberate.
 */
export function manualRowsOf(brief: BriefPayload): Set<string> {
  const manual = new Set<string>();
  for (const tp of brief.touchpoints) {
    const scope = tp.axes ?? brief.axes.map((a) => a.key);
    for (const block of tp.blocks) {
      for (const spec of BLOCK_ROWS[block.kind]) {
        if (spec.filledBy !== "copywriter") continue;
        const stored = block.fields[spec.key]?.axes ?? null;
        if (stored === null) continue;
        const derived = derivedRowAxes(brief, tp, spec.key);
        // What the presets would have stored: nothing when they equal the scope.
        const expected = sameSet(derived, scope) ? null : derived;
        const differs = expected === null ? !sameSet(stored, scope) : !sameSet(stored, expected);
        if (differs) manual.add(rowId(tp.key, block.kind, spec.key));
      }
    }
  }
  return manual;
}

/**
 * Writes the per-row splits the presets imply, leaving `keep` rows alone.
 *
 * Storage rule: nothing when the derivation equals the touchpoint's full scope
 * (the registry default), `axes: null` with `needed: false` when the row is
 * struck off, the derived list otherwise — and never a `{value: "", axes: null,
 * needed: true}` entry, so the output is byte-identical to a hand-built brief.
 */
export function applyRowRules(
  brief: BriefPayload,
  keep: Set<string> = new Set(),
): BriefPayload {
  return {
    ...brief,
    touchpoints: brief.touchpoints.map((tp) => {
      const scope = tp.axes ?? brief.axes.map((a) => a.key);
      return {
        ...tp,
        blocks: tp.blocks.map((block) => {
          const fields: ChannelBlock["fields"] = {};
          for (const spec of BLOCK_ROWS[block.kind]) {
            const existing = block.fields[spec.key];
            if (spec.filledBy !== "copywriter") {
              if (existing) fields[spec.key] = existing;
              continue;
            }
            if (existing && keep.has(rowId(tp.key, block.kind, spec.key))) {
              fields[spec.key] = existing;
              continue;
            }
            const needed = existing?.needed ?? true;
            const value = existing?.value ?? "";
            const derived = derivedRowAxes(brief, tp, spec.key);
            const axes = !needed || sameSet(derived, scope) ? null : derived;
            if (axes !== null || !needed || value)
              fields[spec.key] = { value, axes, needed };
          }
          return { ...block, fields };
        }),
      };
    }),
  };
}

/* ------------------------------------------------------------------- axes */

export function togglePreset(
  brief: BriefPayload,
  id: PresetId,
  on: boolean,
  keep?: Set<string>,
): BriefPayload {
  const preset = presetById(id)!;
  const present = brief.axes.find((a) => a.preset === id);
  if (on && present) return brief;
  if (!on && !present) return brief;

  if (on) {
    const taken = brief.axes.map((a) => a.key);
    const axis: BriefAxis = {
      key: uniqueKey(preset.axis.key, taken, preset.axis.key),
      // (falls through to reparseTimings below so "24/43 days" binds to it)
      label: preset.axis.label,
      rendering: "inline",
      preset: id,
      values: preset.values.map((v) => ({
        ...blankValue(v.key, v.label),
        instruction: v.instruction,
        escalationIndex: v.escalationIndex,
      })),
    };
    return applyRowRules(reparseTimings({ ...brief, axes: [...brief.axes, axis] }), keep);
  }

  return dropAxis(brief, present!.key, keep);
}

/** Removes an axis and every reference to it — splits, scopes, day overrides. */
function dropAxis(brief: BriefPayload, gone: string, keep?: Set<string>): BriefPayload {
  const without: BriefPayload = {
    ...brief,
    axes: brief.axes.filter((a) => a.key !== gone),
    touchpoints: brief.touchpoints.map((tp) => ({
      ...tp,
      axes: tp.axes?.filter((k) => k !== gone) ?? null,
      factOverrides: tp.factOverrides.filter((o) => !(gone in o.axisValues)),
      blocks: tp.blocks.map((b) => ({
        ...b,
        fields: Object.fromEntries(
          Object.entries(b.fields).map(([row, f]) => [
            row,
            f ? { ...f, axes: f.axes?.filter((k) => k !== gone) ?? null } : f,
          ]),
        ) as ChannelBlock["fields"],
      })),
    })),
  };
  return applyRowRules(reparseTimings(without), keep);
}

export function addCustomAxis(brief: BriefPayload, label: string, keep?: Set<string>): BriefPayload {
  const taken = brief.axes.map((a) => a.key);
  const key = deriveAxisKey(label, taken);
  const axis: BriefAxis = {
    key,
    label,
    rendering: "inline",
    preset: "custom",
    values: [blankValue("a", "A"), blankValue("b", "B")],
  };
  return applyRowRules({ ...brief, axes: [...brief.axes, axis] }, keep);
}

export function removeAxis(brief: BriefPayload, axisKey: string, keep?: Set<string>): BriefPayload {
  if (!brief.axes.some((a) => a.key === axisKey)) return brief;
  return dropAxis(brief, axisKey, keep);
}

export function patchAxis(brief: BriefPayload, axisKey: string, patch: Partial<BriefAxis>): BriefPayload {
  return {
    ...brief,
    axes: brief.axes.map((a) => (a.key === axisKey ? { ...a, ...patch } : a)),
  };
}

export function addAxisValue(brief: BriefPayload, axisKey: string, label: string): BriefPayload {
  return {
    ...brief,
    axes: brief.axes.map((a) => {
      if (a.key !== axisKey) return a;
      const key = deriveValueKey(label || `Value ${a.values.length + 1}`, a.values.map((v) => v.key));
      const next = blankValue(key, label);
      if (a.preset === "sequence") next.escalationIndex = a.values.length;
      return { ...a, values: [...a.values, next] };
    }),
  };
}

export function removeAxisValue(brief: BriefPayload, axisKey: string, valueKey: string): BriefPayload {
  return {
    ...brief,
    axes: brief.axes.map((a) =>
      a.key !== axisKey || a.values.length <= 1
        ? a
        : { ...a, values: a.values.filter((v) => v.key !== valueKey) },
    ),
  };
}

export function patchAxisValue(
  brief: BriefPayload,
  axisKey: string,
  valueKey: string,
  patch: Partial<AxisValue>,
): BriefPayload {
  return {
    ...brief,
    axes: brief.axes.map((a) =>
      a.key !== axisKey
        ? a
        : { ...a, values: a.values.map((v) => (v.key === valueKey ? { ...v, ...patch } : v)) },
    ),
  };
}

/* ------------------------------------------------------------------ sends */

export function addSend(
  brief: BriefPayload,
  opts: {
    name: string;
    timing?: string;
    channels?: BlockKind[];
    key?: string;
    scope?: "touchpoint" | "period";
  },
  keep?: Set<string>,
): BriefPayload {
  const taken = brief.touchpoints.map((t) => t.key);
  const scope = opts.scope ?? "touchpoint";
  const key = opts.key ?? deriveSendKey(opts.name || (scope === "period" ? "Whole period" : `Send ${taken.length + 1}`), taken);
  const channels = opts.channels ?? ["email"];
  const order = brief.touchpoints.length;
  const sends = brief.touchpoints.filter((t) => t.scope === "touchpoint").length;
  const tp: BriefTouchpoint = {
    key,
    name: opts.name,
    timing: opts.timing ?? "",
    order,
    scope,
    escalationIndex: scope === "touchpoint" ? sends : null,
    templateKey: "",
    urlRef: brief.facts.urls.some((u) => u.key === LANDING_PAGE_KEY) ? LANDING_PAGE_KEY : "",
    urlNote: "",
    disclaimerId: brief.facts.disclaimerIds[0] ?? null,
    copyOnVisualNeeded: false,
    mainTopic: "",
    otherElements: "",
    factOverrides: [],
    axes: null,
    blocks: [...channels]
      .sort((a, b) => BLOCK_KINDS.indexOf(a) - BLOCK_KINDS.indexOf(b))
      .map(blankBlock),
  };
  const next = { ...brief, touchpoints: [...brief.touchpoints, tp] };
  return applyRowRules(setSendTiming(next, key, tp.timing), keep);
}

export const addPeriodBlock = (brief: BriefPayload, keep?: Set<string>): BriefPayload =>
  addSend(
    brief,
    { name: "For the whole period", channels: ["content_card"], scope: "period" },
    keep,
  );

export function patchSend(brief: BriefPayload, key: string, patch: Partial<BriefTouchpoint>): BriefPayload {
  return {
    ...brief,
    touchpoints: brief.touchpoints.map((t) => (t.key === key ? { ...t, ...patch } : t)),
  };
}

export function setSendChannels(
  brief: BriefPayload,
  key: string,
  channels: BlockKind[],
  keep?: Set<string>,
): BriefPayload {
  const next = patchSend(brief, key, {
    blocks: [...channels]
      .sort((a, b) => BLOCK_KINDS.indexOf(a) - BLOCK_KINDS.indexOf(b))
      .map((kind) => {
        const existing = brief.touchpoints.find((t) => t.key === key)?.blocks.find((b) => b.kind === kind);
        return existing ?? blankBlock(kind);
      }),
  });
  return applyRowRules(next, keep);
}

/**
 * The axis a "24/43 days" pair binds to: verticals run on different clocks,
 * so a two-value verticals axis first, then a two-value custom one. Pricing,
 * angles and reminders never carry day counts.
 */
export function dayAxisFor(axes: BriefAxis[]): BriefAxis | undefined {
  return (
    axes.find((a) => a.preset === "verticals" && a.values.length === 2) ??
    axes.find((a) => a.preset === "custom" && a.values.length === 2)
  );
}

/**
 * "24/43 days before expiration" → day counts per value of the day axis (in
 * declared order); "5 days before" → one count for every cell. Anything else
 * clears the day overrides and leaves the text as timing.
 */
export function parseTiming(
  timing: string,
  axes: BriefAxis[],
): Array<{ axisValues: Record<string, string>; daysBefore: number }> {
  const pair = timing.match(/(\d+)\s*\/\s*(\d+)\s*days?/i);
  if (pair) {
    const axis = dayAxisFor(axes);
    if (axis)
      return [
        { axisValues: { [axis.key]: axis.values[0].key }, daysBefore: Number(pair[1]) },
        { axisValues: { [axis.key]: axis.values[1].key }, daysBefore: Number(pair[2]) },
      ];
    // A pair with nothing to bind to: the first number is the primary count.
    return [{ axisValues: {}, daysBefore: Number(pair[1]) }];
  }
  const single = timing.match(/(\d+)\s*days?/i);
  if (single) return [{ axisValues: {}, daysBefore: Number(single[1]) }];
  return [];
}

export function setSendTiming(brief: BriefPayload, key: string, timing: string): BriefPayload {
  const days = parseTiming(timing, brief.axes);
  return {
    ...brief,
    touchpoints: brief.touchpoints.map((t) => {
      if (t.key !== key) return t;
      // Keep any fact overrides that carry facts rather than day counts.
      const carried = t.factOverrides.filter((o) => Object.keys(o.facts).length > 0);
      return {
        ...t,
        timing,
        factOverrides: [
          ...carried.map((o) => ({ ...o, daysBefore: null })),
          ...days.map((d) => ({ axisValues: d.axisValues, facts: {}, daysBefore: d.daysBefore })),
        ],
      };
    }),
  };
}

/** Re-parses every send's timing — for after an axis was added or removed. */
export const reparseTimings = (brief: BriefPayload): BriefPayload =>
  brief.touchpoints.reduce((b, t) => setSendTiming(b, t.key, t.timing), brief);

export function setCopyOnVisualNeeded(brief: BriefPayload, key: string, needed: boolean, keep?: Set<string>): BriefPayload {
  const next = {
    ...brief,
    touchpoints: brief.touchpoints.map((t) =>
      t.key !== key
        ? t
        : {
            ...t,
            copyOnVisualNeeded: needed,
            blocks: t.blocks.map((b) =>
              b.kind !== "email"
                ? b
                : {
                    ...b,
                    fields: {
                      ...b.fields,
                      copyOnVisual: {
                        value: b.fields.copyOnVisual?.value ?? "",
                        axes: b.fields.copyOnVisual?.axes ?? null,
                        needed,
                      },
                    },
                  },
            ),
          },
    ),
  };
  return applyRowRules(next, keep);
}

export function moveSend(brief: BriefPayload, key: string, delta: number): BriefPayload {
  const list = [...brief.touchpoints].sort((a, b) => a.order - b.order);
  const i = list.findIndex((t) => t.key === key);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return brief;
  [list[i], list[j]] = [list[j], list[i]];
  return { ...brief, touchpoints: list.map((t, x) => ({ ...t, order: x })) };
}

export function removeSend(brief: BriefPayload, key: string): BriefPayload {
  return {
    ...brief,
    touchpoints: brief.touchpoints
      .filter((t) => t.key !== key)
      .map((t, x) => ({ ...t, order: x })),
  };
}

/* ------------------------------------------------------------------- facts */

export function setLandingPage(brief: BriefPayload, url: string): BriefPayload {
  const others = brief.facts.urls.filter((u) => u.key !== LANDING_PAGE_KEY);
  const urls = url.trim()
    ? [{ key: LANDING_PAGE_KEY, url: url.trim(), label: "Landing page" }, ...others]
    : others;
  return {
    ...brief,
    facts: { ...brief.facts, urls },
    touchpoints: brief.touchpoints.map((t) =>
      url.trim() && !t.urlRef ? { ...t, urlRef: LANDING_PAGE_KEY } : t,
    ),
  };
}

export function addLink(brief: BriefPayload, label: string, url: string): BriefPayload {
  const key = deriveUrlKey(label, brief.facts.urls.map((u) => u.key));
  return {
    ...brief,
    facts: { ...brief.facts, urls: [...brief.facts.urls, { key, url, label }] },
  };
}

export function removeLink(brief: BriefPayload, key: string): BriefPayload {
  return {
    ...brief,
    facts: { ...brief.facts, urls: brief.facts.urls.filter((u) => u.key !== key) },
    touchpoints: brief.touchpoints.map((t) => (t.urlRef === key ? { ...t, urlRef: "" } : t)),
  };
}

/** Applies or removes one proposed fact. Removal only takes back what it wrote. */
export function applyFactCandidate(brief: BriefPayload, c: FactCandidate, on: boolean): BriefPayload {
  const facts = brief.facts;
  if ("slot" in c.target) {
    const slot = c.target.slot;
    if (on) return facts[slot].trim() && facts[slot] !== c.value ? brief : { ...brief, facts: { ...facts, [slot]: c.value } };
    return facts[slot] === c.value ? { ...brief, facts: { ...facts, [slot]: "" } } : brief;
  }
  if ("extra" in c.target) {
    const label = c.target.extra;
    const has = facts.extra.some((e) => e.value === c.value);
    if (on) return has ? brief : { ...brief, facts: { ...facts, extra: [...facts.extra, { label, value: c.value }] } };
    return { ...brief, facts: { ...facts, extra: facts.extra.filter((e) => e.value !== c.value) } };
  }
  const { key, label } = c.target.url;
  const has = facts.urls.some((u) => u.url === c.value);
  if (on) {
    if (has) return brief;
    if (key === LANDING_PAGE_KEY) return setLandingPage(brief, c.value);
    return { ...brief, facts: { ...facts, urls: [...facts.urls, { key: deriveUrlKey(label, facts.urls.map((u) => u.key)), url: c.value, label }] } };
  }
  return { ...brief, facts: { ...facts, urls: facts.urls.filter((u) => u.url !== c.value) } };
}

/* ------------------------------------------------------------------ legacy */

/**
 * A brief saved before the builder — or a freshly created one, which carries
 * only a name — has no explicit sends or axes. Materialise what the legacy
 * shim would infer so the form has something to edit. When copy already exists
 * the shim's keys (`t1`, `variant`, `sequence`) must be kept because the rows
 * are filed under them; when nothing has been written, start clean.
 */
export function materialiseLegacy(brief: BriefPayload, hasItems: boolean): BriefPayload {
  if (brief.touchpoints.length > 0) return brief;
  const touchpoints = touchpointsFor(brief).map((t) => ({
    ...t,
    name: t.name || "Email",
    urlRef: brief.facts.urls.some((u) => u.key === LANDING_PAGE_KEY) ? LANDING_PAGE_KEY : "",
    disclaimerId: brief.facts.disclaimerIds[0] ?? null,
  }));
  const axes = hasItems
    ? axesFor(brief).map((a) => ({ ...a, preset: "custom" as AxisPreset }))
    : [];
  return applyRowRules({ ...brief, axes, touchpoints });
}
