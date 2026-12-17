import { describe, expect, it } from "vitest";
import { parseCopyLinks, withLinkLabels } from "@/lib/copy-links";
import { campaignSpec } from "@/lib/spec/schema";
import { specToBrief } from "@/lib/spec/to-brief";
import { detailsGaps } from "@/lib/spec/rules";
import { briefFacts } from "@/lib/schemas/brief";
import type { EmailCopy } from "@/lib/schemas/copy";
import { hasBlocking, runGuardrails } from "@/server/guardrails";
import { assemble, DEFAULT_FOOTER_SNIPPET } from "@/server/templates/assemble";
import { validateRender } from "@/server/templates/validate";
import { fullSpec } from "./spec-fixtures";
import { buildUserMessage } from "@/server/ai/prompt";
import { DEFAULT_LEXICONS, DEFAULT_LIMITS } from "@/server/guardrails/lint";
import { DEFAULT_VOICE_CHARTER } from "@/server/config";
import { HEYPOLO_DISCLAIMER, heypoloEmail, heypoloFacts } from "./fixtures";

const TERMS = "https://incogni.com/terms-of-service";
const PRIVACY = "https://incogni.com/privacy-policy";

const facts = briefFacts.parse({
  ...heypoloFacts,
  urls: [
    ...heypoloFacts.urls,
    { key: "terms_and_conditions_url", url: TERMS, label: "Terms and Conditions" },
    { key: "privacy_policy_url", url: PRIVACY, label: "Privacy Policy" },
  ],
});

const LINE =
  "Please read Incogni's [Terms and Conditions](terms_and_conditions_url) and [Privacy Policy](privacy_policy_url) before signing up.";

const f = (text: string) => ({ text, source: "human" as const, status: "draft" as const, locked: false, lastEditedBy: null, derivedFrom: null });

const emailWith = (closing: string): EmailCopy => {
  const copy = heypoloEmail() as EmailCopy;
  return { ...copy, body: { ...copy.body, closing: f(closing) } };
};

const build = (copy: EmailCopy) =>
  assemble({
    templateKey: "standard-no-image",
    copy,
    facts,
    disclaimerText: HEYPOLO_DISCLAIMER,
    hero: null,
    footerSnippet: DEFAULT_FOOTER_SNIPPET,
  });

describe("links in copy", () => {
  it("reads [label](key) as a link and everything else as text", () => {
    expect(parseCopyLinks("Read the [terms](terms_url).")).toEqual([
      { kind: "text", text: "Read the " },
      { kind: "link", label: "terms", key: "terms_url" },
      { kind: "text", text: "." },
    ]);
    expect(parseCopyLinks("See [here](https://x.com) now")).toEqual([{ kind: "text", text: "See [here](https://x.com) now" }]);
    expect(withLinkLabels(LINE)).toBe("Please read Incogni's Terms and Conditions and Privacy Policy before signing up.");
  });

  it("puts Step 1's links in the fact sheet under keys from their labels", () => {
    const spec = fullSpec({
      links: [
        { label: "Terms and Conditions", url: TERMS },
        { label: "Privacy Policy", url: PRIVACY },
      ],
    });
    expect(specToBrief(spec).facts.urls).toEqual(
      expect.arrayContaining([
        { key: "terms_and_conditions_url", url: TERMS, label: "Terms and Conditions" },
        { key: "privacy_policy_url", url: PRIVACY, label: "Privacy Policy" },
      ]),
    );
  });

  it("reads a spec saved before links as having none", () => {
    const { links: _, ...details } = campaignSpec.parse(fullSpec()).details;
    expect(campaignSpec.parse({ ...fullSpec(), details }).details.links).toEqual([]);
  });

  it("keeps an http or half-filled link out of the fact sheet and lists it in step 1", () => {
    const spec = fullSpec({ links: [{ label: "Terms", url: "http://incogni.com/terms" }, { label: "", url: TERMS }] });
    expect(specToBrief(spec).facts.urls.map((u) => u.url)).not.toContain("http://incogni.com/terms");
    expect(specToBrief(spec).facts.urls.map((u) => u.url)).not.toContain(TERMS);
    expect(detailsGaps(spec, null, "nordvpn").filter((g) => g.path === "details.links")).toHaveLength(2);
  });

  it("renders a link in the email as an <a> to the fact sheet's address, and passes validation", () => {
    const r = build(emailWith(LINE));
    expect(r.html).toContain(
      `<a href="${TERMS}" rel="noopener" style="color: rgb(0, 0, 0);" target="_blank">Terms and Conditions</a>`,
    );
    expect(r.html).toContain(`<a href="${PRIVACY}" rel="noopener" style="color: rgb(0, 0, 0);" target="_blank">Privacy Policy</a>`);
    expect(r.html).toContain(`Please read Incogni's <a href="${TERMS}"`);
    const report = validateRender({
      html: r.html,
      plainText: r.plainText,
      templateKey: "standard-no-image",
      facts,
      subject: r.subject,
      preheader: r.preheader,
      expectedDisclaimer: HEYPOLO_DISCLAIMER,
      campaignSlug: "heypolo-xsell",
      imagesArePublic: true,
      footer: DEFAULT_FOOTER_SNIPPET,
      contentBlocks: [],
      badge: null,
    });
    expect(report.errors.filter((x) => x.rule.startsWith("link_"))).toEqual([]);
  });

  it("shows the label and the address in the plain-text email", () => {
    const r = build(emailWith(LINE));
    expect(r.plainText).toContain(`Please read Incogni's Terms and Conditions (${TERMS}) and Privacy Policy (${PRIVACY}) before signing up.`);
    expect(r.plainText).not.toContain("](");
  });

  it("links bullet text too", () => {
    const copy = heypoloEmail() as EmailCopy;
    copy.body.bullets[0]!.text = f("Read the [Privacy Policy](privacy_policy_url).");
    const r = assemble({ templateKey: "with-bullets", copy, facts, disclaimerText: null, hero: null, footerSnippet: DEFAULT_FOOTER_SNIPPET });
    expect(r.html).toMatch(new RegExp(`<li [^>]*>.*<a href="${PRIVACY}"[^>]*>Privacy Policy</a>`));
  });

  it("fails a link to a key the campaign does not have, and shows its words as text", () => {
    const copy = emailWith("Read the [Cookie Policy](cookie_policy_url).");
    const findings = runGuardrails(copy, facts);
    expect(findings).toContainEqual(expect.objectContaining({ rule: "link_key_unknown", level: "fail", fieldPath: "body.closing" }));
    expect(hasBlocking(findings)).toBe(true);
    const r = build(copy);
    expect(r.html).toContain("Read the Cookie Policy.");
    expect(r.html).not.toContain("cookie_policy_url");
  });

  it("rejects a link in the subject, the header or the button", () => {
    const copy = heypoloEmail({
      subjectOptions: [f("Read our [Terms and Conditions](terms_and_conditions_url)")],
      header: f("New [terms](terms_and_conditions_url)"),
      cta: { label: f("[Go](terms_and_conditions_url)"), urlRef: "url_primary" },
    });
    const bad = runGuardrails(copy, facts).filter((x) => x.rule === "link_not_allowed_here");
    expect(bad.map((x) => x.fieldPath).sort()).toEqual(["cta.label", "header", "subjectOptions.0"]);
    expect(bad.every((x) => x.level === "fail")).toBe(true);
  });

  it("accepts a known link in the body without calling its words legal text", () => {
    const findings = runGuardrails(emailWith(LINE), facts);
    expect(findings.filter((x) => x.rule.startsWith("link_") || x.rule === "disclaimer_in_body")).toEqual([]);
  });

  it("tells the AI the link keys and the syntax, never the addresses", () => {
    const brief = specToBrief(fullSpec({ links: [{ label: "Terms and Conditions", url: TERMS }] }));
    const text = buildUserMessage({
      brief,
      voiceCharter: DEFAULT_VOICE_CHARTER,
      limits: DEFAULT_LIMITS,
      bannedClaims: DEFAULT_LEXICONS.banned,
      exemplars: [],
      lockedFields: [],
    });
    const section = text.slice(text.indexOf("## Links you may put in the text"), text.indexOf("## Background"));
    expect(section).toContain("[the words](key)");
    expect(section).toContain("- `terms_and_conditions_url`: Terms and Conditions");
    expect(section).not.toContain(TERMS);
  });
});
