/**
 * Reading brief rows out of payloads — the fidelity of the table view.
 *
 * The assertions use the real approved HeyPolo copy, so a change that quietly
 * drops the offer line or the CTA out of the body cell shows up here rather
 * than in a review meeting.
 */
import { describe, expect, it } from "vitest";
import { rowText } from "@/lib/brief-rows";
import { blankPayload } from "@/lib/schemas/blank";
import { heypoloEmail } from "./fixtures";
import { deriveNotification, inflateEmail } from "@/lib/schemas/inflate";
import { draftEmail, draftNotifications } from "@/lib/schemas/copy-draft";

describe("email rows", () => {
  const email = heypoloEmail();

  it("reads the subject option that is chosen, not always the first", () => {
    if (email.channel !== "email") throw new Error("fixture changed");
    const many = structuredClone(email);
    if (many.channel !== "email") throw new Error("unreachable");
    many.subjectOptions = [
      { ...many.subjectOptions[0], text: "First" },
      { ...many.subjectOptions[0], text: "Second" },
    ];
    many.subjectChosen = 1;
    expect(rowText(many, "subject")).toBe("Second");
    many.subjectChosen = 0;
    expect(rowText(many, "subject")).toBe("First");
  });

  it("flattens the body into the single cell the document shows", () => {
    const body = rowText(email, "emailBody");
    if (email.channel !== "email") throw new Error("fixture changed");
    // Opening, bullets, offer line and CTA all belong in "Email body & CTA".
    expect(body).toContain(email.body.opening.text);
    expect(body).toContain(email.body.bullets[0].lead.text);
    expect(body).toContain(email.body.offerLine.text);
    expect(body).toContain(`[CTA] ${email.cta.label.text}`);
    // The signature is template-supplied, not brief copy.
    expect(body).not.toContain("Stay safe!");
  });

  it("shows the disclaimer as its library id and the URL as its key", () => {
    expect(rowText(email, "disclaimer")).toBe("disc-3p-tool-first-year-v4");
    expect(rowText(email, "url")).toBe("url_primary");
  });

  it("returns nothing for a row that lives only in the brief", () => {
    expect(rowText(email, "template")).toBe("");
  });

  it("is empty, not broken, for an item with no copy yet", () => {
    expect(rowText(null, "subject")).toBe("");
    expect(rowText(blankPayload("email"), "subject")).toBe("");
  });
});

describe("notification rows", () => {
  const email = inflateEmail(
    draftEmail.parse({
      subjectOptions: ["A subject"],
      preheader: "A pre-header.",
      header: "A header",
      body: { opening: "o", offerLine: "starting at $4.89/month" },
      ctaLabel: "Get the deal",
    }),
  );
  const notif = draftNotifications.parse({
    modalBody: "The condensed version.",
    slideUpBody: "The shortest version.",
  });
  const limits = { titleLimit: null, bodyLimit: null };

  it("reads push title and body", () => {
    const push = deriveNotification({ block: "push", email, notif, limits });
    expect(rowText(push, "title")).toBe("A subject");
    expect(rowText(push, "body")).toBe("A pre-header.");
  });

  it("reads a modal's paragraphs as its body cell", () => {
    const modal = deriveNotification({ block: "modal", email, notif, limits });
    expect(rowText(modal, "title")).toBe("A header");
    expect(rowText(modal, "body")).toBe("The condensed version.");
    expect(rowText(modal, "ctaName")).toBe("Get the deal");
    expect(rowText(modal, "ctaUrl")).toBe("url_primary");
  });

  it("reads a slide-up, which has a body and a URL and no title", () => {
    const slide = deriveNotification({ block: "slide_up", email, notif, limits });
    expect(rowText(slide, "body")).toBe("The shortest version.");
    expect(rowText(slide, "ctaUrl")).toBe("url_primary");
    // Asking for a row this block does not have is empty, not an error.
    expect(rowText(slide, "title")).toBe("");
  });

  it("reads a content card the same way as a modal", () => {
    const card = deriveNotification({
      block: "content_card",
      email,
      notif,
      limits,
    });
    expect(rowText(card, "title")).toBe("A header");
    expect(rowText(card, "body")).toBe("The condensed version.");
  });
});

describe("rows the brief owns, not the payload", () => {
  it("renders the template name from the context", () => {
    // The source row reads "Template: | Standard with image" — a name, and
    // retention's to fill. It is not in the copy payload at all, so without a
    // context the row is blank forever while wearing a "(brief)" badge.
    expect(rowText(null, "template", { templateName: "Standard with image" })).toBe(
      "Standard with image",
    );
  });

  it("and is blank, not crashing, when no template is resolved", () => {
    expect(rowText(null, "template")).toBe("");
  });
});

describe("a blank email's signature", () => {
  it("is the sender's, NordVPN's when none is given", () => {
    const sig = (sender?: string) => {
      const p = blankPayload("email", sender);
      if (p.channel !== "email") throw new Error("expected email");
      return p.body.signature.text;
    };
    expect(sig("NordPass")).toBe("Stay safe!\nThe NordPass team");
    expect(sig()).toBe("Stay safe!\nThe NordVPN team");
  });
});
