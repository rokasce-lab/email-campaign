import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildUserMessage, describeTemplate, PROMPT_VERSION } from "@/server/ai/prompt";
import type { GenerateRequest } from "@/server/ai/provider";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { DEFAULT_VOICE_CHARTER } from "@/server/config";
import { briefPayload } from "@/lib/schemas/brief";
import { earlyRenewalBrief } from "@/server/db/examples/early-renewal";
import { heypoloBrief } from "@/server/db/examples/heypolo";

/**
 * Prompt v4, pinned. The snapshots are the review artefact: a prompt change
 * must update them, which forces a person to read the diff. The assertions
 * name the things v3 lacked.
 */
const base = (): GenerateRequest => ({
  brief: earlyRenewalBrief(),
  voiceCharter: DEFAULT_VOICE_CHARTER,
  limits: DEFAULT_LIMITS,
  bannedClaims: DEFAULT_LEXICONS.banned,
  exemplars: [],
  lockedFields: [],
  targetTouchpointKeys: ["er2"],
  otherSends: [
    {
      touchpointKey: "er1",
      name: "Early renewal #1",
      timing: "24/43 days before expiration",
      position: 1,
      count: 4,
      state: "written_this_run",
      cells: [
        { variantLabel: "A", subject: "Renew early and save — limited-time deal", header: "Renew early and save", preheader: "Your loyalty deserves a reward." },
        { variantLabel: "B", subject: "Loyalty pays off — renew early and save big", header: "Renew early to enjoy the biggest savings", preheader: "Your exclusive discount is here." },
      ],
    },
    { touchpointKey: "er3", name: "Early renewal #3", timing: "14/33 days before expiration", position: 3, count: 4, state: "unwritten", cells: [] },
    { touchpointKey: "er4", name: "Early renewal #4", timing: "10/28 days before expiration", position: 4, count: 4, state: "unwritten", cells: [] },
  ],
  instruction: "Lead with the day count.",
});

describe("system prompt", () => {
  it("is v4 and states the shape the copywriters produce", () => {
    const text = buildSystemPrompt(base());
    expect(PROMPT_VERSION).toBe("system@v4");
    expect(text).toContain("What the copywriters actually produce");
    expect(text).toContain("25–45 words");
    expect(text).toContain(`Body: ${DEFAULT_LIMITS.bodyWordsMin}–${DEFAULT_LIMITS.bodyWordsMax} words`);
    expect(text).toContain("Bullets only where the send's template lists a bullet slot");
    expect(text).toMatchSnapshot();
  });
});

describe("user message", () => {
  it("names the send's position and what the template holds", () => {
    const text = buildUserMessage(base());
    expect(text).toContain("send 2 of 4");
    expect(text).toContain("No bullet slot — `bullets` must be []");
    expect(text).toContain('No image — `copyOnVisual` must be ""');
  });

  it("states which rows are shared across cells and who wins", () => {
    const text = buildUserMessage(base());
    expect(text).toContain("## Rows shared across cells");
    expect(text).toMatch(/subject, preheader, header split on `vertical` only/);
    expect(text).toContain("must carry identical `subjectOptions`, `preheader`, `header`");
    expect(text).toContain("keeps the first cell's version");
  });

  it("tells the model what the earlier sends said and to hold urgency back", () => {
    const text = buildUserMessage(base());
    expect(text).toContain("written earlier in this run");
    expect(text).toContain('subject "Renew early and save — limited-time deal"');
    expect(text).toContain("Keep the strongest urgency for the later sends");
  });

  it("carries the copywriter's instruction as a requested change", () => {
    const text = buildUserMessage(base());
    expect(text).toContain("From the copywriter, for this run");
    expect(text).toContain("Lead with the day count.");
  });

  it("lists each comment as its field and what to change, with no reason code", () => {
    const req = base();
    req.changeRequests = [
      { path: "header", body: "Lead with the price." },
      { path: "(whole item)", body: "Too long." },
    ];
    const text = buildUserMessage(req);
    expect(text).toContain("- header: Lead with the price.");
    expect(text).toContain("- (whole item): Too long.");
    expect(text).not.toMatch(/- \[/);
  });

  it("omits the requested-changes block when there is neither instruction nor comment", () => {
    const req = base();
    req.instruction = undefined;
    expect(buildUserMessage(req)).not.toContain("## Requested changes");
  });

  it("sends the directions when only the CTA direction is set", () => {
    const req = base();
    req.brief = { ...req.brief, ctaDirection: "Two words, imperative." };
    const text = buildUserMessage(req);
    expect(text).toContain("## Field directions");
    expect(text).toContain("CTA: Two words, imperative.");
  });

  it("carries every per-value override on the axes", () => {
    const req = base();
    req.brief = heypoloBrief();
    req.targetTouchpointKeys = ["t1"];
    req.otherSends = [];
    const text = buildUserMessage(req);
    expect(text).toContain("main topic: Anti-Surveillance / Privacy-First Angle");
    expect(text).toContain("copy on visual: Peace of mind for every family");
    expect(text).toContain("A full-width hero image sits under the opening");
  });

  it("narrows the cells and fact sheets to the axis filter", () => {
    const req = base();
    req.axisFilter = { vertical: ["a"] };
    const text = buildUserMessage(req);
    expect(text).toContain("### `er2` / vertical=A, pricing=Main");
    expect(text).not.toContain("### `er2` / vertical=B");
    expect(text).toContain("Cells wanted here: 2");
  });

  it("is stable", () => {
    expect(buildUserMessage(base())).toMatchSnapshot();
  });
});

describe("describeTemplate", () => {
  it("describes each installed layout", () => {
    expect(describeTemplate("with-bullets", DEFAULT_LIMITS)).toContain("a bullet list (up to 4");
    expect(describeTemplate("standard-with-image", DEFAULT_LIMITS)).toContain("hero image");
    expect(describeTemplate("nope", DEFAULT_LIMITS)).toBe("Email template: nope");
  });

  it("parses the fixture briefs it is given", () => {
    expect(() => briefPayload.parse(earlyRenewalBrief())).not.toThrow();
  });
});
