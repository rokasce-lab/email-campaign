/**
 * The golden round-trip: the source documents, parsed.
 *
 * These are the only tests that read the real files in
 * `docs/source-extracts/brief-examples/`. Everything else in the suite works
 * from fixtures typed in by hand, which can only prove the model is *capable*
 * of a shape. These prove it holds what the documents actually say — and they
 * are what catch a shape transcribed wrongly into a fixture.
 *
 * Byte-equality is deliberately not attempted. These are Google Docs exports:
 * a 27KB base64 image blob, a `g/` typo in five of six Pre-header labels, `\-`
 * and `\!` escapes, empty `# ` headings and a trailing `#`. Deep-equality of
 * the *parsed model* is the check that means something.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseBriefDoc,
  renderBriefDoc,
  declaredAxes,
  axisMap,
  blockKindOf,
} from "./brief-doc";
import { axesForField } from "@/lib/schemas/field-registry";
import { briefPayload } from "@/lib/schemas/brief";

const DIR = join(process.cwd(), "docs/source-extracts/brief-examples");
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/**
 * The source documents carry real prices, coupon codes, partner details and
 * internal Google Docs links, so whether they live in the repository is a
 * judgement call rather than a default. Skip rather than fail when they are
 * absent, so a clone without them still runs green — but say so loudly enough
 * that a skipped run is not mistaken for a passing one.
 */
const present = existsSync(DIR);
if (!present)
  console.warn(
    "\n  ! docs/source-extracts/brief-examples/ is absent — the golden " +
      "round-trip against the real briefs did NOT run.\n",
  );
const withDocs = present ? describe : describe.skip;

const PRE = {
  earlyRenewal: "Pre-copywriters Email & notifications_ 26Q3 August Early Renewal Retention flow.md",
  upgrade: "Pre-copywriters Email & notifications_ 26Q3 Retention flow _ Upgrade period.md",
  heypolo: "Pre-copywriters Emails & notifications_  26Q3 HeyPolo x-sell campaign.md",
};
const DONE = {
  earlyRenewal: "Email & notifications_ 26Q3 August Early Renewal Retention flow.md",
  upgrade: "Email & notifications_ 26Q3 Retention flow _ Upgrade period.md",
  heypolo: "Emails & notifications_  26Q3 HeyPolo x-sell campaign.md",
};

withDocs("round-trip", () => {
  for (const [name, file] of Object.entries({ ...PRE, ...DONE })) {
    it(`${name}: parse -> render -> parse is stable`, () => {
      const once = parseBriefDoc(read(file));
      const twice = parseBriefDoc(renderBriefDoc(once));
      expect(twice).toEqual(once);
    });

    it(`${name}: nothing is dropped on the way through`, () => {
      const doc = parseBriefDoc(read(file));
      const rows = doc.sections.flatMap((s) => s.blocks.flatMap((b) => b.rows));
      // Every non-separator table line in the file is either a block header or
      // a row. Count them independently of the parser and compare.
      const lines = read(file)
        .split("\n")
        .filter((l) => l.startsWith("|") && !/^\|\s*[-:]+\s*\|\s*[-:]+\s*\|\s*$/.test(l));
      const headers = doc.sections.flatMap((s) => s.blocks.filter((b) => b.name !== null));
      expect(rows.length + headers.length).toBe(lines.length);
    });
  }
});

withDocs("the shapes the documents declare", () => {
  it("Early Renewal: 4 email touchpoints + 4 notification touchpoints", () => {
    const doc = parseBriefDoc(read(PRE.earlyRenewal));
    const emails = doc.sections.filter((s) => s.heading.startsWith("Email - Early renewal"));
    const notifs = doc.sections.filter((s) => s.heading.startsWith("Notifications - Early renewal"));
    expect(emails).toHaveLength(4);
    expect(notifs).toHaveLength(4);
    // Each notification section's blocks, in document order.
    expect(notifs.map((s) => s.blocks.map((b) => b.kind))).toEqual([
      ["push", "modal", "content_card"],
      ["push", "slide_up"],
      ["push", "modal"],
      ["push", "slide_up"],
    ]);
  });

  it("Early Renewal: timings are per touchpoint and per vertical", () => {
    const doc = parseBriefDoc(read(PRE.earlyRenewal));
    const timings = doc.sections
      .filter((s) => s.heading.startsWith("Email - Early renewal"))
      .map((s) => s.heading.match(/(\d+)\/(\d+) days/)!.slice(1, 3).map(Number));
    expect(timings).toEqual([[24, 43], [19, 38], [14, 33], [10, 28]]);
  });

  it("HeyPolo: the angle axis is laid out as document sections", () => {
    const doc = parseBriefDoc(read(PRE.heypolo));
    const headings = doc.sections.map((s) => s.heading).filter(Boolean);
    expect(headings).toEqual(["A email", "B email", "A notification", "B notification"]);
    // B overrides only some rows — that is why the axis needs an override bag.
    const b = doc.sections.find((s) => s.heading === "B email")!;
    const labels = b.blocks.flatMap((x) => x.rows.map((r) => r.label));
    expect(labels.some((l) => l.includes("Main topic"))).toBe(true);
    expect(labels.some((l) => l.includes("Other elements"))).toBe(true);
    expect(labels.some((l) => l.includes("URL"))).toBe(true);
    // ...and never re-states the campaign header.
    expect(labels.some((l) => l.includes("Main TG"))).toBe(false);
    expect(labels.some((l) => l.includes("Promoted action"))).toBe(false);
  });

  it("every block header in every file maps to a known block kind", () => {
    for (const file of Object.values({ ...PRE, ...DONE })) {
      const doc = parseBriefDoc(read(file));
      for (const s of doc.sections)
        for (const b of s.blocks)
          if (b.name !== null) expect(blockKindOf(b.name)).not.toBeNull();
    }
  });
});

withDocs("per-field axis applicability, read off the placeholders", () => {
  it("declaredAxes reads the placeholder vocabulary", () => {
    expect(declaredAxes("A: B:")).toEqual(["vertical"]);
    expect(declaredAxes("A: Main DP B: Main DP")).toEqual(["vertical", "pricing"]);
    expect(declaredAxes("Main: Reminder 1: Reminder 2:")).toEqual(["sequence"]);
    expect(declaredAxes("Standard w/o image")).toEqual([]);
    expect(declaredAxes("-")).toEqual([]);
    expect(declaredAxes("")).toEqual([]);
  });

  it("Early Renewal declares subject/pre-header/header on the vertical only", () => {
    const map = axisMap(parseBriefDoc(read(PRE.earlyRenewal)));
    const tp = "Email - Early renewal #1 - 24/43 days before expiration";
    expect(map[`${tp}#email#Subject`]).toEqual(["vertical"]);
    expect(map[`${tp}#email#Pre-header`]).toEqual(["vertical"]);
    expect(map[`${tp}#email#Header`]).toEqual(["vertical"]);
    // ...and the email body on both, which is the whole point of the prose
    // instruction "only have DP and nonDP versions in the email body".
    expect(map[`${tp}#email#Email body`]).toEqual(["vertical", "pricing"]);
    // Retention-filled rows carry no axes at all.
    expect(map[`${tp}#email#Template`]).toEqual([]);
    expect(map[`${tp}#email#URL`]).toEqual([]);
  });

  it("the platform computes the same axis map the document declares", () => {
    // The document is the specification; axesForField is the implementation.
    const doc = parseBriefDoc(read(PRE.earlyRenewal));
    const map = axisMap(doc);
    const brief = briefPayload.parse({
      campaignName: "x",
      templateKey: "standard-no-image",
      axes: [
        { key: "vertical", values: [{ key: "a" }, { key: "b" }] },
        { key: "pricing", values: [{ key: "main" }, { key: "dp" }] },
      ],
      touchpoints: [
        {
          key: "er1",
          order: 0,
          templateKey: "standard-no-image",
          blocks: [
            {
              kind: "email",
              fields: {
                subject: { axes: ["vertical"] },
                preheader: { axes: ["vertical"] },
                header: { axes: ["vertical"] },
              },
            },
          ],
        },
      ],
    });
    const all = brief.axes.map((a) => a.key);
    const tp = brief.touchpoints[0];
    const email = tp.blocks[0];
    const heading = "Email - Early renewal #1 - 24/43 days before expiration";

    for (const [row, docKey] of [
      ["subject", "Subject"],
      ["preheader", "Pre-header"],
      ["header", "Header"],
      ["emailBody", "Email body"],
      ["template", "Template"],
      ["url", "URL"],
    ] as const) {
      expect(
        axesForField(all, tp, email, row),
        `row ${row} disagrees with the document`,
      ).toEqual(map[`${heading}#email#${docKey}`]);
    }
  });

  it("every notification row in Early Renewal is declared on both axes but delivered on one", () => {
    // The paper brief mechanically wrote "A: Main DP  B: Main DP" into every
    // notification row. The delivered document collapsed all of them to
    // "A:" / "B:" — no notification is long enough to quote a price. The seed
    // follows the delivered shape, and this test is why that choice is a
    // documented reading of the evidence rather than an assumption.
    const pre = axisMap(parseBriefDoc(read(PRE.earlyRenewal)));
    const notif = Object.entries(pre).filter(
      ([k]) => k.includes("#push#") || k.includes("#modal#") || k.includes("#slide_up#") || k.includes("#content_card#"),
    );
    const copyRows = notif.filter(([, v]) => v.length > 0);
    expect(copyRows.length).toBeGreaterThan(0);
    for (const [key, axes] of copyRows)
      expect(axes, `${key} in the handover`).toEqual(["vertical", "pricing"]);

    // ...and in the finished document, not one notification cell carries a
    // pricing prefix.
    const done = parseBriefDoc(read(DONE.earlyRenewal));
    for (const s of done.sections)
      for (const b of s.blocks) {
        if (b.kind === null || b.kind === "email") continue;
        for (const r of b.rows) {
          if (!/(^|\s)A:/.test(r.value)) continue;
          expect(/(^|\s)DP(\s|$)/.test(r.value), `${b.kind} "${r.label}" quotes DP`).toBe(false);
        }
      }
  });
});
