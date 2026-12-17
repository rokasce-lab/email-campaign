import { describe, expect, it } from "vitest";
import { hasBlocking, runGuardrails } from "@/server/guardrails";
import { checkGrounding, checkUrgencyConsistency } from "@/server/guardrails/grounding";
import { checkUrlRef, checkUrls } from "@/server/guardrails/urls";
import { checkLexicons } from "@/server/guardrails/lint";
import { heypoloEmail, heypoloFacts } from "./fixtures";

const rules = (fs: { rule: string }[]) => fs.map((f) => f.rule);

describe("numeric grounding", () => {
  it("accepts prices copied from the fact sheet", () => {
    const found = checkGrounding(
      "Get HeyPolo for just $0.99/month ($11.88 in total).",
      heypoloFacts,
      "body.offerLine",
    );
    expect(found).toEqual([]);
  });

  it("catches a price that is one cent off", () => {
    const found = checkGrounding(
      "Get HeyPolo for just $0.98/month.",
      heypoloFacts,
      "body.offerLine",
    );
    expect(rules(found)).toContain("numeric_grounding");
    expect(found[0].span).toBe("$0.98");
    expect(found[0].level).toBe("fail");
  });

  it("catches an invented percentage", () => {
    const found = checkGrounding("Save 70% today.", heypoloFacts, "header");
    expect(rules(found)).toContain("numeric_grounding");
    expect(found.some((f) => f.span === "70%")).toBe(true);
  });

  it("catches a mistyped coupon code", () => {
    const found = checkGrounding(
      "Use code NORDVIPP at checkout.",
      heypoloFacts,
      "body.offerLine",
    );
    expect(rules(found)).toContain("coupon_grounding");
  });

  it("accepts the real coupon code", () => {
    const found = checkGrounding(
      "Use code NORDVIP at checkout.",
      heypoloFacts,
      "body.offerLine",
    );
    expect(found).toEqual([]);
  });

  it("does not flag allowlisted brand acronyms", () => {
    const found = checkGrounding(
      "You already use NORDVPN to stay private.",
      heypoloFacts,
      "body.opening",
    );
    expect(found).toEqual([]);
  });

  it("ignores digits inside URLs — the URL rule owns those", () => {
    const found = checkGrounding(
      "See https://heypolo.com/campaigns/privacy?v=42 for details.",
      heypoloFacts,
      "body.closing",
    );
    expect(rules(found)).not.toContain("numeric_grounding");
  });

  it("ignores numbers and capitals inside Liquid logic", () => {
    const found = checkGrounding(
      '{% if days_left > 3 and plan == "MONTHLY" %}Your offer ends soon.{% endif %}',
      heypoloFacts,
      "body.closing",
    );
    expect(found).toEqual([]);
  });

  it("still checks the text that Liquid logic shows", () => {
    const found = checkGrounding(
      "{% if plan_months > 12 %}Save 70% today.{% endif %}",
      heypoloFacts,
      "header",
    );
    expect(found.map((f) => f.span)).toEqual(["70%"]);
  });

  it("still checks a literal fallback in an output tag, since some customers see it", () => {
    const found = checkGrounding(
      "Save {{ discount | default: 40 }}% today.",
      heypoloFacts,
      "header",
    );
    expect(found.map((f) => f.span)).toContain("40");
  });
});

describe("url allowlist", () => {
  it("blocks the internal Google Doc links that sit in real briefs", () => {
    const found = checkUrls(
      "HeyPolo drafted an example: https://docs.google.com/document/d/1sgh6243/edit",
      heypoloFacts,
      "body.paragraphs.0",
    );
    expect(rules(found)).toContain("url_forbidden_host");
    expect(found[0].level).toBe("fail");
  });

  it("blocks any URL absent from the fact sheet", () => {
    const found = checkUrls(
      "Read more at https://example.com/offer",
      heypoloFacts,
      "body.closing",
    );
    expect(rules(found)).toContain("url_allowlist");
  });

  it("accepts the campaign URL from the fact sheet", () => {
    const found = checkUrls(
      "Read more at https://heypolo.com/campaigns/privacy",
      heypoloFacts,
      "body.closing",
    );
    expect(found).toEqual([]);
  });

  it("blocks plain http", () => {
    const facts = {
      ...heypoloFacts,
      urls: [{ key: "url_primary", url: "http://heypolo.com/x", label: "" }],
    };
    const found = checkUrls("Go to http://heypolo.com/x", facts, "cta");
    expect(rules(found)).toContain("url_insecure");
  });

  it("says which field to change for a CTA link the brief does not have", () => {
    const noLinks = checkUrlRef("url_primary", { ...heypoloFacts, urls: [] }, "cta.urlRef");
    expect(noLinks.map((f) => f.detail)).toEqual([
      "The button has no link: the CTA URL on Campaign details (step 1) is empty. Fill in CTA URL there and save; this clears on its own.",
    ]);
    const stale = checkUrlRef("url_promo", heypoloFacts, "cta.urlRef");
    expect(stale[0].detail).toMatch(/^The button links to "url_promo", which is not a link in this campaign's brief\. Pick another link in this item's CTA link field \(url_primary/);
  });
});

describe("lexicons", () => {
  it("blocks unapprovable claims", () => {
    const found = checkLexicons("Stay 100% secure online.", "header");
    expect(found.find((f) => f.rule === "banned_phrase")?.level).toBe("fail");
  });

  it("only warns on house-style urgency", () => {
    const found = checkLexicons("Last chance: act now", "subject");
    expect(found.every((f) => f.level === "warn")).toBe(true);
  });
});

describe("urgency consistency", () => {
  const HEYPOLO_WINDOW = [5, 3, 1];

  it("warns when the last reminder still claims the opening window", () => {
    const found = checkUrgencyConsistency("5 days left!", 1, HEYPOLO_WINDOW, "header");
    expect(rules(found)).toContain("urgency_consistency");
  });

  it("accepts the right window for the send", () => {
    expect(checkUrgencyConsistency("3 days left!", 3, HEYPOLO_WINDOW, "header")).toEqual([]);
  });

  it("catches a day count belonging to a sibling variant", () => {
    // Early Renewal runs vertical A at 24/19/14/10 days and vertical B at
    // 43/38/33/28. "24 days" inside a vertical B email is wrong even though 24
    // is a real number elsewhere in the campaign — which is the case a single
    // flat fact sheet could not see.
    const all = [24, 19, 14, 10, 43, 38, 33, 28];
    const found = checkUrgencyConsistency(
      "Your subscription ends in 24 days",
      43,
      all,
      "body.opening",
    );
    expect(rules(found)).toContain("urgency_consistency");

    // ...and stays quiet on the right one.
    expect(
      checkUrgencyConsistency("Your subscription ends in 43 days", 43, all, "body.opening"),
    ).toEqual([]);
  });

  it("stays quiet when the campaign declares no window", () => {
    expect(checkUrgencyConsistency("5 days left!", null, HEYPOLO_WINDOW, "header")).toEqual([]);
  });

  it("leaves a number that belongs to no cell to numeric grounding", () => {
    // 99 is not a campaign day count; reporting it here would double up on the
    // grounding failure that already covers it.
    expect(checkUrgencyConsistency("99 days left!", 3, HEYPOLO_WINDOW, "header")).toEqual([]);
  });
});

describe("full runner over an email payload", () => {
  it("passes the real approved HeyPolo copy", () => {
    const findings = runGuardrails(heypoloEmail(), heypoloFacts, {}, {
      knownDisclaimerIds: ["disc-3p-tool-first-year-v4"],
    });
    const blocking = findings.filter((f) => f.level === "fail");
    expect(blocking).toEqual([]);
  });

  it("blocks when the offer line drops the coupon code", () => {
    const payload = heypoloEmail();
    if (payload.channel !== "email") throw new Error("fixture changed");
    payload.body.offerLine.text = "Get HeyPolo for just $0.99/month.";

    const findings = runGuardrails(payload, heypoloFacts, {}, {
      knownDisclaimerIds: ["disc-3p-tool-first-year-v4"],
    });
    expect(rules(findings)).toContain("offer_completeness");
    expect(hasBlocking(findings)).toBe(true);
  });

  it("blocks a subject over the hard character limit", () => {
    const payload = heypoloEmail();
    if (payload.channel !== "email") throw new Error("fixture changed");
    payload.subjectOptions[0].text = "A".repeat(80);

    const findings = runGuardrails(payload, heypoloFacts, {});
    expect(rules(findings)).toContain("subject_max_chars");
    expect(hasBlocking(findings)).toBe(true);
  });

  it("blocks when the required disclaimer is not selected", () => {
    const payload = heypoloEmail({ disclaimerId: null });
    const findings = runGuardrails(payload, heypoloFacts, {});
    expect(rules(findings)).toContain("disclaimer_missing");
  });

  it("warns when legal wording is typed into the body", () => {
    const payload = heypoloEmail();
    if (payload.channel !== "email") throw new Error("fixture changed");
    payload.body.closing.text =
      "Services are subscription based and will automatically renew unless canceled.";

    const findings = runGuardrails(payload, heypoloFacts, {}, {
      knownDisclaimerIds: ["disc-3p-tool-first-year-v4"],
    });
    const smell = findings.find((f) => f.rule === "disclaimer_in_body");
    expect(smell?.level).toBe("warn");
    expect(smell?.detail).toContain("Admin → Email output → Disclaimer library");
    expect(smell?.detail).toContain("Disclaimer field");
  });

  it("blocks more than four bullets", () => {
    const payload = heypoloEmail();
    if (payload.channel !== "email") throw new Error("fixture changed");
    const b = payload.body.bullets[0];
    payload.body.bullets = [b, b, b, b, b];

    const findings = runGuardrails(payload, heypoloFacts, {});
    expect(rules(findings)).toContain("bullets_max");
  });

  it("blocks copy-on-visual over the six word brand rule", () => {
    const payload = heypoloEmail();
    if (payload.channel !== "email") throw new Error("fixture changed");
    payload.copyOnVisual.text = "The smarter family safety app for every home today";

    const findings = runGuardrails(payload, heypoloFacts, {});
    expect(rules(findings)).toContain("copy_on_visual_words");
  });
});
