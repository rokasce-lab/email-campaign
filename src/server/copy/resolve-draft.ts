/**
 * Draft package -> the payloads that get stored, keyed by cell.
 *
 * This is where the model's answer becomes the database's shape: bare strings
 * are inflated into provenance-carrying `CopyField`s, the signature is injected
 * as library text, and every notification block is derived from its email.
 *
 * Producing the whole map before anything is written is deliberate. Locked
 * fields are verified against this map, and a violation rejects the entire run
 * — so nothing may be persisted until every cell has been resolved and checked.
 *
 * Three things happen here beyond inflation, each because the brief says so:
 *
 *  - **Shared rows are reconciled.** When the brief narrows subject, pre-header
 *    or header to fewer axes than the body (Early Renewal: one subject per
 *    vertical, four bodies), the sibling cells must carry identical text. The
 *    first cell in declared axis order owns the row; the others copy it.
 *  - **Human locks on notifications win over derivation.** A copywriter who
 *    rewrote a push title keeps it; the derivation is skipped for that leaf
 *    rather than rejecting the whole run for disagreeing with it.
 *  - **The chosen subject survives.** If the option the copywriter picked comes
 *    back, `subjectChosen` points at it again.
 */
import {
  axesFor,
  axesForBlock,
  axesForField,
  touchpointsFor,
  type BriefPayload,
  type BriefTouchpoint,
  type ChannelBlock,
} from "@/lib/schemas/brief";
import { walkFields, type CopyField, type CopyPayload, type EmailCopy } from "@/lib/schemas/copy";
import type { CopyDraftPackage, DraftCell } from "@/lib/schemas/copy-draft";
import { deriveNotification, houseSignature, inflateEmail } from "@/lib/schemas/inflate";
import { DEFAULT_BLOCK_LIMITS, type RowKey } from "@/lib/schemas/field-registry";
import {
  cellKey,
  encodeVariantKey,
  variantTuples,
  type VariantTuple,
} from "@/lib/schemas/variant-key";
import { expectedCells, type ExpectedCell } from "./expected-cells";

export type ResolveOutcome = {
  /** cellKey -> payload, for every cell the draft covered. */
  byCell: Map<string, CopyPayload>;
  /** Cells the brief asked for that the draft did not answer. */
  missing: string[];
  /** Cells the draft returned that the brief never asked for. */
  extra: string[];
  /** Shared-row values copied from the owning sibling. */
  reconciled: Array<{ cellKey: string; fieldPath: string; fromCellKey: string }>;
  /** Human-locked notification leaves kept over their derivation. */
  lockedKept: string[];
};

export type ResolveOptions = {
  /** The cells this run asked for; defaults to the whole brief. */
  cells?: ExpectedCell[];
  /** Current stored payloads by cellKey — for locks and the chosen subject. */
  previous?: Map<string, CopyPayload>;
};

const tupleFor = (cell: DraftCell): VariantTuple => {
  const tuple: VariantTuple = {};
  for (const { axisId, valueId } of cell.axisValues) tuple[axisId] = valueId;
  return tuple;
};

/** True when `wide` covers every coordinate `narrow` fixes. */
export const covers = (wide: VariantTuple, narrow: VariantTuple): boolean =>
  Object.entries(narrow).every(([axis, value]) => wide[axis] === value);

const limitsFor = (block: ChannelBlock) => ({
  titleLimit: block.titleLimit ?? DEFAULT_BLOCK_LIMITS[block.kind].titleLimit,
  bodyLimit: block.bodyLimit ?? DEFAULT_BLOCK_LIMITS[block.kind].bodyLimit,
});

/** The email rows a brief may narrow below the block's axes, and their storage paths. */
const SHARED_ROWS: Array<{ row: RowKey; paths: (email: EmailCopy) => string[] }> = [
  { row: "subject", paths: (e) => e.subjectOptions.map((_, i) => `subjectOptions.${i}`) },
  { row: "preheader", paths: () => ["preheader"] },
  { row: "header", paths: () => ["header"] },
  { row: "emailBody", paths: () => ["body", "cta.label"] },
  { row: "copyOnVisual", paths: () => ["copyOnVisual"] },
];

export function resolveDraft(
  brief: BriefPayload,
  pkg: CopyDraftPackage,
  opts: ResolveOptions = {},
): ResolveOutcome {
  const axes = axesFor(brief);
  const touchpoints = new Map<string, BriefTouchpoint>(
    touchpointsFor(brief).map((t) => [t.key, t]),
  );
  const wanted = opts.cells ?? expectedCells(brief);
  const previous = opts.previous ?? new Map<string, CopyPayload>();

  // Index the draft by touchpoint so a notification cell can find its email.
  const draftByTouchpoint = new Map<string, DraftCell[]>();
  const extra: string[] = [];
  for (const cell of pkg.cells) {
    if (!touchpoints.has(cell.touchpointId)) {
      extra.push(cell.touchpointId);
      continue;
    }
    const list = draftByTouchpoint.get(cell.touchpointId);
    if (list) list.push(cell);
    else draftByTouchpoint.set(cell.touchpointId, [cell]);
  }

  const byCell = new Map<string, CopyPayload>();
  const emailByCell = new Map<string, EmailCopy>();
  const missing: string[] = [];
  const reconciled: ResolveOutcome["reconciled"] = [];
  const lockedKept: string[] = [];

  // Pass 1: emails. Notification derivation needs them resolved first.
  for (const want of wanted) {
    if (want.block !== "email") continue;
    const key = cellKey(want.touchpointKey, want.variantKey, "email");
    const draft = (draftByTouchpoint.get(want.touchpointKey) ?? []).find(
      (c) => encodeVariantKey(tupleFor(c)) === want.variantKey && c.email,
    );
    if (!draft?.email) {
      missing.push(key);
      continue;
    }
    const prev = previous.get(key);
    const email = inflateEmail(draft.email, {
      signature: houseSignature(brief.sender),
      previous: prev?.channel === "email" ? prev : null,
    });
    byCell.set(key, email);
    emailByCell.set(key, email);
  }

  // Pass 1b: shared rows. Where the brief narrows a row to fewer axes than
  // the email block carries, siblings must agree; the first cell in declared
  // axis order owns the text.
  for (const tp of touchpoints.values()) {
    const emailBlock = tp.blocks.find((b) => b.kind === "email");
    if (!emailBlock) continue;
    const blockAxes = axesForBlock(brief, tp, emailBlock);
    for (const { row, paths } of SHARED_ROWS) {
      const rowAxes = axesForField(brief, tp, emailBlock, row);
      if (rowAxes.length >= blockAxes.length) continue;
      // Group the block's cells by their projection onto the row's axes.
      const groups = new Map<string, string[]>();
      for (const tuple of variantTuples(axes, blockAxes)) {
        const key = cellKey(tp.key, encodeVariantKey(tuple), "email");
        if (!emailByCell.has(key)) continue;
        const projection = encodeVariantKey(
          Object.fromEntries(rowAxes.map((a) => [a, tuple[a]]).filter(([, v]) => v)),
        );
        const list = groups.get(projection);
        if (list) list.push(key);
        else groups.set(projection, [key]);
      }
      for (const members of groups.values()) {
        if (members.length < 2) continue;
        const owner = emailByCell.get(members[0])!;
        for (const key of members.slice(1)) {
          const sibling = emailByCell.get(key)!;
          const lockedHere = new Set(
            walkFields(previous.get(key) ?? null)
              .filter((f) => f.field.locked && f.field.source !== "library")
              .map((f) => f.path),
          );
          if (row === "subject") {
            if (lockedHere.size && [...lockedHere].some((p) => p.startsWith("subjectOptions."))) continue;
            if (sameTexts(sibling.subjectOptions, owner.subjectOptions)) continue;
            sibling.subjectOptions = owner.subjectOptions.map((f) => ({ ...f }));
            sibling.subjectChosen = owner.subjectChosen;
            reconciled.push({ cellKey: key, fieldPath: "subjectOptions", fromCellKey: members[0] });
            continue;
          }
          if (row === "emailBody") {
            // The body is one structure; copy it whole (keeping the sibling's
            // own signature) unless any part of it was edited by a person.
            if ([...lockedHere].some((p) => p.startsWith("body.") || p === "cta.label")) continue;
            const same =
              JSON.stringify(bodyTexts(owner)) === JSON.stringify(bodyTexts(sibling));
            if (same) continue;
            sibling.body = { ...structuredClone(owner.body), signature: sibling.body.signature };
            sibling.cta = { ...sibling.cta, label: { ...owner.cta.label } };
            reconciled.push({ cellKey: key, fieldPath: "body", fromCellKey: members[0] });
            continue;
          }
          for (const path of paths(owner)) {
            if (lockedHere.has(path)) continue;
            const from = leafAt(owner, path);
            const at = leafAt(sibling, path);
            if (!from || !at || from.text === at.text) continue;
            at.text = from.text;
            at.source = from.source;
            at.derivedFrom = from.derivedFrom;
            reconciled.push({ cellKey: key, fieldPath: path, fromCellKey: members[0] });
          }
        }
      }
    }
  }

  // Pass 2: notifications, derived from the email that covers them.
  for (const want of wanted) {
    if (want.block === "email") continue;
    const key = cellKey(want.touchpointKey, want.variantKey, want.block);

    // A notification block may split on fewer axes than the email — push might
    // carry only the vertical while the body also splits on pricing. Take the
    // first email cell in declared order whose tuple covers this one; by the
    // brief's own rule the notification-bearing fields (subject, header,
    // pre-header) carry no prices, so those candidates are equivalent.
    const sourceTuple = variantTuples(axes).find((t) => covers(t, want.tuple));
    const email = sourceTuple
      ? (emailByCell.get(
          cellKey(want.touchpointKey, encodeVariantKey(sourceTuple), "email"),
        ) ?? null)
      : null;

    // Pick the draft cell the same way, and for the same reason. When a
    // notification splits on fewer axes than the email, several draft cells
    // cover it — Early Renewal's push `vertical=a` is covered by both
    // `vertical=a|pricing=main` and `vertical=a|pricing=dp`. Taking the first
    // match in *package* order would let the model's response order decide
    // which body the slide-up gets, so the same brief could derive different
    // copy on two runs. Prefer the cell whose tuple is exactly the email
    // parent's, which is fixed by the declared axis order.
    const cellsHere = draftByTouchpoint.get(want.touchpointKey) ?? [];
    const draft =
      (sourceTuple &&
        cellsHere.find(
          (c) => encodeVariantKey(tupleFor(c)) === encodeVariantKey(sourceTuple),
        )) ||
      cellsHere.find((c) => covers(tupleFor(c), want.tuple));
    if (!draft) {
      missing.push(key);
      continue;
    }

    const derived = deriveNotification({
      block: want.block as Exclude<typeof want.block, "email">,
      email,
      notif: draft.notifications,
      limits: limitsFor(want.blockConfig),
      urlRef: want.touchpoint.urlRef || undefined,
    });

    // A copywriter's edit to a notification field is the override; keep it
    // rather than re-deriving over it and then failing the run for the
    // difference.
    const prev = previous.get(key);
    if (prev) {
      for (const { path, field } of walkFields(prev)) {
        if (!field.locked || field.source === "library") continue;
        const target = leafAt(derived, path);
        if (!target) continue;
        target.text = field.text;
        target.source = field.source;
        target.status = field.status;
        target.locked = true;
        target.lastEditedBy = field.lastEditedBy;
        target.derivedFrom = null;
        lockedKept.push(`${key}.${path}`);
      }
    }

    byCell.set(key, derived);
  }

  return { byCell, missing, extra, reconciled, lockedKept };
}

const sameTexts = (a: CopyField[], b: CopyField[]) =>
  a.length === b.length && a.every((f, i) => f.text === b[i].text);

const bodyTexts = (e: EmailCopy) => [
  e.body.opening.text,
  e.body.paragraphs.map((p) => p.text),
  e.body.bullets.map((b) => [b.lead.text, b.text.text]),
  e.body.offerLine.text,
  e.body.closing.text,
  e.cta.label.text,
];

/** The `CopyField` at a dotted path, or undefined. */
function leafAt(payload: CopyPayload, path: string): CopyField | undefined {
  let node: unknown = payload;
  for (const part of path.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  if (node && typeof node === "object" && "text" in node && "locked" in node)
    return node as CopyField;
  return undefined;
}
