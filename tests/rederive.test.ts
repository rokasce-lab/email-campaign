/**
 * Derived notification copy following the email it came from.
 *
 * The case that matters: `subjectChosen` is picked AFTER generation, so a push
 * title derived from option 0 has to move when the copywriter selects option 2.
 * Without this, switching subject option silently ships a push notification
 * quoting the option they rejected.
 */
import { describe, expect, it } from "vitest";
import { draftEmail, draftNotifications } from "@/lib/schemas/copy-draft";
import { inflateEmail, deriveNotification } from "@/lib/schemas/inflate";
import { applyHumanLocks, applyAiProvenance } from "@/server/copy/write-version";
import type { CopyPayload } from "@/lib/schemas/copy";

const email = (subjects: string[], chosen = 0) => {
  const e = inflateEmail(
    draftEmail.parse({
      subjectOptions: subjects,
      preheader: "Pre-header text.",
      header: "A header",
      body: { opening: "o", offerLine: "starting at $4.89/month" },
      ctaLabel: "Get the deal",
    }),
  );
  e.subjectChosen = chosen;
  return e;
};

const push = (e: ReturnType<typeof email>) =>
  deriveNotification({
    block: "push",
    email: e,
    notif: draftNotifications.parse({}),
    limits: { titleLimit: null, bodyLimit: null },
  });

describe("the UCP banner", () => {
  it("starts as the email's header over its pre-header, marked as derived", () => {
    const banner = deriveNotification({
      block: "ucp_banner",
      email: email(["A subject"]),
      notif: draftNotifications.parse({}),
      limits: { titleLimit: null, bodyLimit: null },
    });
    if (banner.channel !== "ucp_banner") throw new Error("expected a UCP banner");
    expect(banner.title).toMatchObject({ text: "A header", source: "derived", derivedFrom: "header" });
    expect(banner.body).toMatchObject({ text: "Pre-header text.", source: "derived", derivedFrom: "preheader" });
  });

  it("is blank without an email to take it from", () => {
    const banner = deriveNotification({
      block: "ucp_banner",
      email: null,
      notif: draftNotifications.parse({}),
      limits: { titleLimit: null, bodyLimit: null },
    });
    if (banner.channel !== "ucp_banner") throw new Error("expected a UCP banner");
    expect([banner.title.text, banner.body.text]).toEqual(["", ""]);
  });
});

describe("the chosen subject across regenerations", () => {
  it("survives when the option comes back, wherever the model put it", () => {
    const previous = email(["A", "B", "C"], 2);
    const next = inflateEmail(
      draftEmail.parse({
        subjectOptions: ["C", "A"],
        preheader: "Pre-header text.",
        header: "A header",
        body: { opening: "o" },
        ctaLabel: "Get the deal",
      }),
      { previous },
    );
    expect(next.subjectChosen).toBe(0);
    expect(next.subjectOptions[next.subjectChosen].text).toBe("C");
  });

  it("falls back to the first option when the chosen text is gone", () => {
    const previous = email(["A", "B"], 1);
    const next = inflateEmail(
      draftEmail.parse({
        subjectOptions: ["X", "Y"],
        preheader: "Pre-header text.",
        header: "A header",
        body: { opening: "o" },
        ctaLabel: "Get the deal",
      }),
      { previous },
    );
    expect(next.subjectChosen).toBe(0);
  });
});

describe("derived provenance", () => {
  it("points a derived push title at the option that was chosen", () => {
    const p = push(email(["First option", "Second option"], 0));
    if (p.channel !== "push") throw new Error("expected push");
    expect(p.title.text).toBe("First option");
    expect(p.title.derivedFrom).toBe("subjectOptions.0");
    expect(p.title.source).toBe("derived");
  });

  it("re-derives from the newly chosen option", () => {
    const p = push(email(["First option", "Second option"], 1));
    if (p.channel !== "push") throw new Error("expected push");
    expect(p.title.text).toBe("Second option");
    expect(p.title.derivedFrom).toBe("subjectOptions.1");
  });

  it("clears the pointer when a human edits — that is the override", () => {
    const before = push(email(["First option"])) as CopyPayload;
    const after = structuredClone(before);
    if (after.channel !== "push") throw new Error("expected push");
    after.title.text = "A title the copywriter wrote";

    const locked = applyHumanLocks(after, before, "user-1");
    if (locked.channel !== "push") throw new Error("expected push");
    expect(locked.title.source).toBe("human");
    expect(locked.title.locked).toBe(true);
    // Without this, re-derivation would put the inherited wording back.
    expect(locked.title.derivedFrom).toBeNull();
  });

  it("leaves an untouched derived field derived after a human save", () => {
    const before = push(email(["First option"])) as CopyPayload;
    const after = structuredClone(before);
    if (after.channel !== "push") throw new Error("expected push");
    after.body.text = "An edited body";

    const locked = applyHumanLocks(after, before, "user-1");
    if (locked.channel !== "push") throw new Error("expected push");
    expect(locked.body.derivedFrom).toBeNull();
    // The title was not touched, so it stays derivable.
    expect(locked.title.source).toBe("derived");
    expect(locked.title.derivedFrom).toBe("subjectOptions.0");
  });

  it("does not flatten a derived field to ai provenance", () => {
    const generated = push(email(["First option"])) as CopyPayload;
    const stamped = applyAiProvenance(generated, null);
    if (stamped.channel !== "push") throw new Error("expected push");
    // Flattening to "ai" would lose the pointer, and with it the ability to
    // recompute when the subject changes.
    expect(stamped.title.source).toBe("derived");
    expect(stamped.title.derivedFrom).toBe("subjectOptions.0");
  });

  it("still stamps a genuinely model-written field as ai", () => {
    const overridden = deriveNotification({
      block: "push",
      email: email(["First option"]),
      notif: draftNotifications.parse({ pushTitle: "Model wrote this" }),
      limits: { titleLimit: null, bodyLimit: null },
    });
    const stamped = applyAiProvenance(overridden, null);
    if (stamped.channel !== "push") throw new Error("expected push");
    expect(stamped.title.source).toBe("ai");
    expect(stamped.title.derivedFrom).toBeNull();
  });
});
