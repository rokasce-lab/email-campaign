/**
 * Draft package -> stored payloads.
 *
 * Two things are load-bearing here. The keys the resolver produces have to
 * match the keys `createContentItems` and the 0003 migration produce, or
 * generated copy lands on no item at all. And notification blocks have to pick
 * up the email they derive from even when they split on fewer axes than it
 * does.
 */
import { describe, expect, it } from "vitest";
import { briefPayload, type BriefPayload } from "@/lib/schemas/brief";
import { copyDraftPackage } from "@/lib/schemas/copy-draft";
import { resolveDraft } from "@/server/copy/resolve-draft";
import { expectedCells } from "@/server/copy/expected-cells";
import { cellKey } from "@/lib/schemas/variant-key";
import { heypoloDraftEmail } from "./fixtures";

const URLS = [{ key: "url_primary", url: "https://heypolo.com/x", label: "" }];

/**
 * One touchpoint, email + push + slide_up, crossed with vertical x pricing —
 * but push carries only the vertical, which is the interesting case.
 */
const brief = (): BriefPayload =>
  briefPayload.parse({
    campaignName: "Derivation",
    facts: { urls: URLS, extra: [{ label: "Plan term", value: "2-year" }] },
    axes: [
      { key: "vertical", values: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
      { key: "pricing", values: [{ key: "main", label: "Main" }, { key: "dp", label: "DP" }] },
    ],
    touchpoints: [
      {
        key: "er1",
        name: "Early renewal #1",
        order: 0,
        templateKey: "standard-no-image",
        urlRef: "url_primary",
        blocks: [
          { kind: "email" },
          // Push splits on the vertical only.
          { kind: "push", titleLimit: 28, bodyLimit: 38, fields: { title: { axes: ["vertical"] }, body: { axes: ["vertical"] } } },
          { kind: "slide_up" },
        ],
      },
    ],
  });

const draftFor = (b: BriefPayload) =>
  copyDraftPackage.parse({
    cells: expectedCells(b)
      .filter((c) => c.block === "email")
      .map((c) => ({
        touchpointId: c.touchpointKey,
        axisValues: Object.entries(c.tuple).map(([axisId, valueId]) => ({ axisId, valueId })),
        angle: `angle ${c.variantKey}`,
        email: heypoloDraftEmail({ header: `Header for ${c.variantKey}` }),
        notifications: { modalBody: "Condensed.", slideUpBody: "Shortest." },
      })),
    rationale: "test",
  });

describe("resolveDraft", () => {
  const b = brief();

  it("fills every cell the brief asks for", () => {
    const out = resolveDraft(b, draftFor(b));
    expect(out.missing).toEqual([]);
    expect(out.extra).toEqual([]);
    // 4 email + 2 push (vertical only) + 4 slide_up
    expect(out.byCell.size).toBe(10);
  });

  it("keys payloads the way createContentItems keys rows", () => {
    const out = resolveDraft(b, draftFor(b));
    for (const want of expectedCells(b)) {
      expect(
        out.byCell.has(cellKey(want.touchpointKey, want.variantKey, want.block)),
      ).toBe(true);
    }
  });

  it("derives a coarser push block from an email that covers it", () => {
    const out = resolveDraft(b, draftFor(b));
    const push = out.byCell.get(cellKey("er1", "vertical=a", "push"));
    if (push?.channel !== "push") throw new Error("expected push");
    // "Header for pricing=main|vertical=a" is 34 chars, over the 28 limit, and
    // so is the subject — so the subject stands and the warn lint says so.
    expect(push.title.source).toBe("derived");
    expect(push.title.derivedFrom).toMatch(/^subjectOptions\.|^header$/);
    expect(push.body.derivedFrom).toBe("preheader");
  });

  it("stamps derived provenance so the value can be recomputed later", () => {
    const out = resolveDraft(b, draftFor(b));
    const slide = out.byCell.get(cellKey("er1", "pricing=dp|vertical=b", "slide_up"));
    if (slide?.channel !== "slide_up") throw new Error("expected slide_up");
    expect(slide.body.text).toBe("Shortest.");
    expect(slide.cta.urlRef).toBe("url_primary");
  });

  it("reports a cell the model skipped rather than writing a blank", () => {
    const partial = draftFor(b);
    partial.cells = partial.cells.slice(0, 1);
    const out = resolveDraft(b, partial);
    expect(out.missing.length).toBeGreaterThan(0);
    // Nothing invented for the cells that were not answered.
    expect(out.byCell.has(cellKey("er1", "pricing=main|vertical=a", "email"))).toBe(true);
    expect(out.byCell.has(cellKey("er1", "pricing=dp|vertical=b", "email"))).toBe(false);
  });

  it("reports a touchpoint the brief never declared", () => {
    const rogue = draftFor(b);
    rogue.cells[0].touchpointId = "invented";
    expect(resolveDraft(b, rogue).extra).toContain("invented");
  });

  it("injects the signature as locked library text", () => {
    const out = resolveDraft(b, draftFor(b));
    const email = out.byCell.get(cellKey("er1", "pricing=main|vertical=a", "email"));
    if (email?.channel !== "email") throw new Error("expected email");
    expect(email.body.signature.source).toBe("library");
    expect(email.body.signature.locked).toBe(true);
  });

  it("signs for the brief's sender, and for NordVPN when it names none", () => {
    const sign = (sender: string) => {
      const pass = { ...b, sender };
      const email = resolveDraft(pass, draftFor(pass)).byCell.get(cellKey("er1", "pricing=main|vertical=a", "email"));
      if (email?.channel !== "email") throw new Error("expected email");
      return email.body.signature.text;
    };
    expect(sign("NordPass")).toBe("Stay safe!\nThe NordPass team");
    expect(sign("")).toBe("Stay safe!\nThe NordVPN team");
  });
});

describe("shared rows and human locks", () => {
  /** Subject, pre-header and header split on the vertical only; the body on both. */
  const narrowed = (): BriefPayload => {
    const b = brief();
    const email = b.touchpoints[0].blocks.find((bl) => bl.kind === "email")!;
    email.fields = {
      subject: { value: "", axes: ["vertical"], needed: true },
      preheader: { value: "", axes: ["vertical"], needed: true },
      header: { value: "", axes: ["vertical"], needed: true },
    };
    return b;
  };

  it("copies the owning cell's subject, pre-header and header onto its pricing sibling", () => {
    const b = narrowed();
    const pkg = draftFor(b);
    for (const c of pkg.cells) {
      const key = c.axisValues.map((a) => `${a.axisId}=${a.valueId}`).sort().join("|");
      c.email!.subjectOptions = [`Subject for ${key}`];
      c.email!.preheader = `Pre-header for ${key}, long enough to pass.`;
    }
    const out = resolveDraft(b, pkg);
    const main = out.byCell.get(cellKey("er1", "pricing=main|vertical=a", "email"));
    const dp = out.byCell.get(cellKey("er1", "pricing=dp|vertical=a", "email"));
    if (main?.channel !== "email" || dp?.channel !== "email") throw new Error("expected emails");
    expect(dp.subjectOptions[0].text).toBe(main.subjectOptions[0].text);
    expect(dp.preheader.text).toBe(main.preheader.text);
    expect(dp.header.text).toBe(main.header.text);
    // The bodies stay their own.
    expect(out.reconciled.some((r) => r.cellKey === cellKey("er1", "pricing=dp|vertical=a", "email"))).toBe(true);
    expect(out.reconciled.every((r) => r.fieldPath !== "body")).toBe(true);
  });

  it("does not overwrite a shared row a person locked on the sibling", () => {
    const b = narrowed();
    const pkg = draftFor(b);
    pkg.cells.forEach((c, i) => { c.email!.header = `Header ${i}`; });
    const dpKey = cellKey("er1", "pricing=dp|vertical=a", "email");
    const prevOut = resolveDraft(b, draftFor(b));
    const prevDp = structuredClone(prevOut.byCell.get(dpKey)!);
    if (prevDp.channel !== "email") throw new Error("expected email");
    prevDp.header = { ...prevDp.header, text: "Human header", locked: true, source: "human" };
    const out = resolveDraft(b, pkg, { previous: new Map([[dpKey, prevDp]]) });
    const dp = out.byCell.get(dpKey);
    if (dp?.channel !== "email") throw new Error("expected email");
    // Left alone: the model's own text stands (the lock check will judge it).
    expect(dp.header.text).not.toBe("Human header");
    expect(out.reconciled.some((r) => r.cellKey === dpKey && r.fieldPath === "header")).toBe(false);
  });

  it("keeps a human-locked notification field over its derivation", () => {
    const b = brief();
    const pushKey = cellKey("er1", "vertical=a", "push");
    const first = resolveDraft(b, draftFor(b)).byCell.get(pushKey)!;
    if (first.channel !== "push") throw new Error("expected push");
    const edited = structuredClone(first);
    edited.title = { ...edited.title, text: "A push title the copywriter wrote", locked: true, source: "human", derivedFrom: null };
    const out = resolveDraft(b, draftFor(b), { previous: new Map([[pushKey, edited]]) });
    const push = out.byCell.get(pushKey);
    if (push?.channel !== "push") throw new Error("expected push");
    expect(push.title.text).toBe("A push title the copywriter wrote");
    expect(push.title.locked).toBe(true);
    expect(out.lockedKept).toContain(`${pushKey}.title`);
  });

  it("keeps the copywriter's chosen subject when the option comes back", () => {
    const b = brief();
    const key = cellKey("er1", "pricing=main|vertical=a", "email");
    const pkg = draftFor(b);
    const cell = pkg.cells.find((c) => c.axisValues.every((a) => (a.axisId === "vertical" ? a.valueId === "a" : a.valueId === "main")))!;
    cell.email!.subjectOptions = ["First", "Second", "Third"];
    const prev = resolveDraft(b, pkg).byCell.get(key)!;
    if (prev.channel !== "email") throw new Error("expected email");
    prev.subjectChosen = 1;
    // The model reorders the list; the chosen text is now at index 2.
    cell.email!.subjectOptions = ["Third", "First", "Second"];
    const out = resolveDraft(b, pkg, { previous: new Map([[key, prev]]) });
    const email = out.byCell.get(key);
    if (email?.channel !== "email") throw new Error("expected email");
    expect(email.subjectChosen).toBe(2);
  });

  it("reports missing cells over the cells asked for, not the whole brief", () => {
    const b = brief();
    const asked = expectedCells(b).filter((c) => c.tuple.vertical === "a");
    const partial = draftFor(b);
    partial.cells = partial.cells.filter((c) => c.axisValues.some((a) => a.axisId === "vertical" && a.valueId === "a"));
    const out = resolveDraft(b, partial, { cells: asked });
    expect(out.missing).toEqual([]);
    expect(out.byCell.size).toBe(asked.length);
  });
});

describe("legacy key agreement", () => {
  it("resolves a legacy brief to the key the 0003 migration writes", () => {
    // The migration mapped variant_label "A" + sequence "main" onto
    // "sequence=main|variant=a". If axesFor collapsed single-value axes, the
    // brief would resolve to "-" instead and createContentItems would insert a
    // duplicate beside every migrated row.
    const legacy = briefPayload.parse({
      campaignName: "Legacy",
      matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
    });
    expect(expectedCells(legacy).map((c) => c.variantKey)).toEqual([
      "sequence=main|variant=a",
    ]);
  });

  it("keeps a multi-variant legacy brief crossing both axes", () => {
    const legacy = briefPayload.parse({
      campaignName: "Legacy",
      matrix: {
        channels: ["email"],
        variants: ["A", "B"],
        sequences: ["main", "reminder_1"],
      },
    });
    expect(expectedCells(legacy).map((c) => c.variantKey)).toEqual([
      "sequence=main|variant=a",
      "sequence=reminder_1|variant=a",
      "sequence=main|variant=b",
      "sequence=reminder_1|variant=b",
    ]);
  });
});

describe("a coarse notification picks its parent deterministically", () => {
  const b = brief();

  /**
   * Each draft cell carries a push-body override naming its own tuple, so which
   * parent a narrowed push cell took is visible in the result.
   */
  const marked = (reverse: boolean) => {
    const cells = expectedCells(b)
      .filter((c) => c.block === "email")
      .map((c) => ({
        touchpointId: c.touchpointKey,
        axisValues: Object.entries(c.tuple).map(([axisId, valueId]) => ({ axisId, valueId })),
        angle: `angle ${c.variantKey}`,
        email: heypoloDraftEmail({ header: `Header for ${c.variantKey}` }),
        notifications: {
          pushBody: `from ${c.variantKey}`,
          modalBody: `modal from ${c.variantKey}`,
          slideUpBody: `slide from ${c.variantKey}`,
        },
      }));
    return copyDraftPackage.parse({
      cells: reverse ? cells.reverse() : cells,
      rationale: "test",
    });
  };

  const pushBody = (pkg: ReturnType<typeof marked>) => {
    const out = resolveDraft(b, pkg);
    const cell = out.byCell.get(cellKey("er1", "vertical=a", "push"));
    if (cell?.channel !== "push") throw new Error("expected push");
    return cell.body.text;
  };

  it("does not depend on the order the model returned cells", () => {
    expect(pushBody(marked(false))).toBe(pushBody(marked(true)));
  });

  it("takes the first parent in declared axis order", () => {
    // vertical=a is covered by both pricing=main and pricing=dp. "Main" is
    // declared first, so it wins — regardless of package order.
    expect(pushBody(marked(false))).toBe("from pricing=main|vertical=a");
    expect(pushBody(marked(true))).toBe("from pricing=main|vertical=a");
  });
});
