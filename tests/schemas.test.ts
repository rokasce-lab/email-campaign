/**
 * The pure schema layer: variant-tuple keys, the field registry's per-row axis
 * rules, and the wire->storage derivation.
 *
 * The derivation cases are golden: the expected values are the copy that was
 * actually shipped in docs/source-extracts/brief-examples/. The fallback rule
 * was inferred from the Early Renewal doc, so the Upgrade case is the one that
 * says whether the rule generalises or was just fitted.
 */
import { describe, expect, it } from "vitest";
import {
  encodeVariantKey,
  decodeVariantKey,
  variantTuples,
  cellKey,
  parseCellKey,
  lockPath,
  variantDisplayLabel,
  variantSlug,
  NO_AXES,
} from "@/lib/schemas/variant-key";
import {
  axesForField,
  axesForBlock,
  renderLabel,
  rowSpec,
  generatedRows,
  BLOCK_ROWS,
  DEFAULT_BLOCK_LIMITS,
  ROW_KEYS,
  type BlockLike,
} from "@/lib/schemas/field-registry";
import { BLOCK_KINDS } from "@/lib/schemas/blocks";
import { inflateEmail, deriveNotification, toWire } from "@/lib/schemas/inflate";
import { draftEmail, draftNotifications } from "@/lib/schemas/copy-draft";

const AXES = [
  { key: "vertical", values: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
  { key: "pricing", values: [{ key: "main", label: "Main" }, { key: "dp", label: "DP" }] },
];
const AXIS_KEYS = AXES.map((a) => a.key);

describe("variant keys", () => {
  it("is order-independent, because the key is a unique-index column", () => {
    expect(encodeVariantKey({ vertical: "b", pricing: "dp" })).toBe(
      encodeVariantKey({ pricing: "dp", vertical: "b" }),
    );
  });

  it("round-trips", () => {
    const t = { vertical: "b", pricing: "dp" };
    expect(decodeVariantKey(encodeVariantKey(t))).toEqual(t);
  });

  it("represents a campaign with no axes", () => {
    expect(encodeVariantKey({})).toBe(NO_AXES);
    expect(decodeVariantKey(NO_AXES)).toEqual({});
    expect(variantSlug(NO_AXES)).toBe("all");
  });

  it("builds the Early Renewal grid", () => {
    expect(variantTuples(AXES).map(encodeVariantKey)).toEqual([
      "pricing=main|vertical=a",
      "pricing=dp|vertical=a",
      "pricing=main|vertical=b",
      "pricing=dp|vertical=b",
    ]);
  });

  it("narrows to a subset of axes", () => {
    expect(variantTuples(AXES, ["vertical"]).map(encodeVariantKey)).toEqual([
      "vertical=a",
      "vertical=b",
    ]);
  });

  it("labels in declared order even though storage sorts", () => {
    const key = encodeVariantKey({ vertical: "b", pricing: "dp" });
    expect(key.startsWith("pricing=")).toBe(true);
    expect(variantDisplayLabel(AXES, key)).toBe("B · DP");
  });

  it("keeps a dotted field path separable from the cell key", () => {
    const cell = { touchpointKey: "er1", variantKey: "vertical=a", block: "email" as const };
    const path = lockPath(cell, "body.bullets.0.lead");
    expect(path).toBe("er1#vertical=a#email.body.bullets.0.lead");
    expect(parseCellKey(cellKey("er1", "vertical=a", "email"))).toEqual(cell);
  });

  it("rejects a malformed cell key rather than guessing", () => {
    expect(parseCellKey("er1#vertical=a")).toBeNull();
  });
});

describe("field registry", () => {
  // Early Renewal's brief, in prose: "prepare the subjects, preheaders and
  // headers without prices. And only have DP and nonDP versions in the email
  // body." The copywriter honoured it; this is that rule, declared.
  const earlyRenewalEmail: BlockLike = {
    kind: "email",
    fields: {
      subject: { axes: ["vertical"] },
      preheader: { axes: ["vertical"] },
      header: { axes: ["vertical"] },
    },
  };

  it("narrows subject/pre-header/header to one axis and leaves the body on both", () => {
    const at = (row: Parameters<typeof axesForField>[3]) =>
      axesForField(AXIS_KEYS, { axes: null }, earlyRenewalEmail, row);
    expect(at("subject")).toEqual(["vertical"]);
    expect(at("preheader")).toEqual(["vertical"]);
    expect(at("header")).toEqual(["vertical"]);
    expect(at("emailBody")).toEqual(["vertical", "pricing"]);
  });

  it("treats retention-owned rows as single-valued", () => {
    for (const row of ["template", "disclaimer", "url"] as const) {
      expect(axesForField(AXIS_KEYS, { axes: null }, earlyRenewalEmail, row)).toEqual([]);
    }
  });

  it("distinguishes an explicit [] from an unspecified null", () => {
    const block: BlockLike = { kind: "email", fields: { subject: { axes: [] } } };
    expect(axesForField(AXIS_KEYS, { axes: null }, block, "subject")).toEqual([]);
    const unset: BlockLike = { kind: "email", fields: {} };
    expect(axesForField(AXIS_KEYS, { axes: null }, unset, "subject")).toEqual([
      "vertical",
      "pricing",
    ]);
  });

  it("unions a block's generated rows into its grid", () => {
    // subject is coarser than the body, so the block still needs 4 cells and
    // the subject fans out across the pricing siblings.
    expect(axesForBlock(AXIS_KEYS, { axes: null }, earlyRenewalEmail)).toEqual([
      "vertical",
      "pricing",
    ]);
  });

  it("renders the declared push limits and leaves the modal blank as 'x'", () => {
    expect(renderLabel(rowSpec("push", "title")!, { kind: "push", titleLimit: 28 })).toBe(
      "Title/Header (up to 28 symbols)",
    );
    expect(renderLabel(rowSpec("push", "body")!, { kind: "push", bodyLimit: 38 })).toBe(
      "Body (up to 38 symbols)",
    );
    expect(renderLabel(rowSpec("modal", "title")!, { kind: "modal" })).toBe(
      "Title/Header (up to x symbols)",
    );
  });

  it("ships 28/38 for push and nothing for the rest", () => {
    expect(DEFAULT_BLOCK_LIMITS.push).toEqual({ titleLimit: 28, bodyLimit: 38 });
    for (const k of ["modal", "slide_up", "content_card"] as const) {
      expect(DEFAULT_BLOCK_LIMITS[k]).toEqual({ titleLimit: null, bodyLimit: null });
    }
  });

  it("splits every row into exactly one of retention or copywriter", () => {
    for (const kind of BLOCK_KINDS) {
      for (const spec of BLOCK_ROWS[kind]) {
        expect(["retention", "copywriter"]).toContain(spec.filledBy);
        expect(ROW_KEYS).toContain(spec.key);
      }
    }
  });

  it("assigns generation the rows that are the pair-diff", () => {
    expect(generatedRows("email").map((r) => r.key)).toEqual([
      "subject",
      "preheader",
      "header",
      "emailBody",
      "copyOnVisual",
    ]);
    expect(generatedRows("push").map((r) => r.key)).toEqual(["title", "body"]);
    expect(generatedRows("slide_up").map((r) => r.key)).toEqual(["body"]);
  });

  it("gives slide-up no title row, which is why it is its own block", () => {
    expect(BLOCK_ROWS.slide_up.map((r) => r.key)).toEqual(["body", "ctaUrl"]);
  });
});

describe("derivation", () => {
  const LIMITS = { titleLimit: 28, bodyLimit: 38 };

  const build = (subject: string, preheader: string, header: string) =>
    inflateEmail(
      draftEmail.parse({
        subjectOptions: [subject],
        preheader,
        header,
        body: { opening: "o", offerLine: "starting at $4.89/month" },
        ctaLabel: "Get the deal",
      }),
    );

  const push = (email: ReturnType<typeof build>, notif = {}) =>
    deriveNotification({
      block: "push",
      email,
      notif: draftNotifications.parse(notif),
      limits: LIMITS,
    }) as Extract<ReturnType<typeof deriveNotification>, { channel: "push" }>;

  it("falls back to the header when the subject overflows (Early Renewal #1/A)", () => {
    const email = build(
      "Renew early and save — limited-time deal",
      "Your loyalty deserves a reward. Renew early at a special price.",
      "Renew early and save",
    );
    const p = push(email);
    expect(p.title.text).toBe("Renew early and save");
    expect(p.title.derivedFrom).toBe("header");
    expect(p.body.text).toBe(
      "Your loyalty deserves a reward. Renew early at a special price.",
    );
    expect(p.body.derivedFrom).toBe("preheader");
  });

  it("keeps the overlong subject when the header overflows too (Upgrade Email 1)", () => {
    // The rule was inferred from Early Renewal; this case says it generalises.
    const email = build(
      "We've added so many new features last year",
      "Upgrade your plan to get them all.",
      "NordVPN just keeps getting better",
    );
    const p = push(email);
    expect(p.title.text).toBe("We've added so many new features last year");
    expect(p.title.derivedFrom).toBe("subjectOptions.0");
  });

  it("never truncates to satisfy a limit", () => {
    const email = build("x".repeat(80), "p", "y".repeat(80));
    expect(push(email).title.text).toHaveLength(80);
  });

  it("prefers an explicit override and marks it model-written", () => {
    const email = build("s", "p", "h");
    const p = push(email, { pushTitle: "A limited-time deal for early renewals" });
    expect(p.title.text).toBe("A limited-time deal for early renewals");
    expect(p.title.source).toBe("ai");
    expect(p.title.derivedFrom).toBeNull();
  });

  it("derives the modal from the header and carries the offer separately", () => {
    const email = build("s", "p", "NordVPN just keeps getting better");
    const modal = deriveNotification({
      block: "modal",
      email,
      notif: draftNotifications.parse({ modalBody: "Condensed." }),
      limits: { titleLimit: null, bodyLimit: null },
    });
    if (modal.channel !== "modal") throw new Error("expected modal");
    expect(modal.title.derivedFrom).toBe("header");
    expect(modal.bodyParagraphs.map((f) => f.text)).toEqual(["Condensed."]);
    // Structured, so the offer-completeness guardrail has something to check.
    expect(modal.offerLine.text).toBe("starting at $4.89/month");
    expect(modal.offerLine.derivedFrom).toBe("body.offerLine");
  });

  it("leaves a body with no mechanical source blank rather than inventing one", () => {
    const email = build("s", "p", "h");
    const slide = deriveNotification({
      block: "slide_up",
      email,
      notif: draftNotifications.parse({}),
      limits: LIMITS,
    });
    if (slide.channel !== "slide_up") throw new Error("expected slide_up");
    expect(slide.body.text).toBe("");
  });

  it("locks the signature as library text the model never writes", () => {
    const email = build("s", "p", "h");
    expect(email.body.signature.text).toBe("Stay safe!\nThe NordVPN team");
    expect(email.body.signature.source).toBe("library");
    expect(email.body.signature.locked).toBe(true);
  });

  it("projects storage back to the wire shape for exemplars", () => {
    const email = build("Subject A", "Pre", "Head");
    const wire = toWire(email) as Record<string, unknown>;
    // Bare strings, no provenance wrappers — that is the point.
    expect(wire.subjectOptions).toEqual(["Subject A"]);
    expect(wire.preheader).toBe("Pre");
    expect(JSON.stringify(wire)).not.toContain("lastEditedBy");
  });
});

describe("variant ordering: storage order is not display order", () => {
  const axes = [
    { key: "vertical", label: "Vertical", values: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
    { key: "pricing", label: "Pricing", values: [{ key: "main", label: "Main" }, { key: "dp", label: "DP" }] },
  ];

  it("enumerates in declared order, first axis slowest", () => {
    expect(variantTuples(axes).map((t) => variantDisplayLabel(axes, encodeVariantKey(t)))).toEqual([
      "A \u00b7 Main",
      "A \u00b7 DP",
      "B \u00b7 Main",
      "B \u00b7 DP",
    ]);
  });

  it("and sorting the canonical keys would get it wrong", () => {
    // encodeVariantKey sorts axis keys so the stored form is stable, which puts
    // "pricing" before "vertical" and would order the columns A·DP, B·DP,
    // A·Main, B·Main. The copy workspace must sort on the declared order
    // instead; this is the check that says why.
    const keys = variantTuples(axes).map(encodeVariantKey);
    const byKey = [...keys].sort((x, y) => x.localeCompare(y));
    expect(byKey).not.toEqual(keys);
    expect(byKey.map((k) => variantDisplayLabel(axes, k))).toEqual([
      "A \u00b7 DP",
      "B \u00b7 DP",
      "A \u00b7 Main",
      "B \u00b7 Main",
    ]);
  });
});
