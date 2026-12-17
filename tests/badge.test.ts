import { describe, expect, it } from "vitest";
import { defaultBadgeOf, emailBadgeOf } from "@/lib/spec/badge";
import { NO_BADGE } from "@/lib/spec/schema";
import { fullSpec } from "./spec-fixtures";

const specWith = (badge: { choice: string; other?: string }) =>
  fullSpec({ emailTemplate: { template: { choice: "standard_with_image", other: "" }, imageLocation: "", badge } as never });

describe("the badge the spec picks", () => {
  it("is none for no pick and for a campaign without a spec", () => {
    expect(emailBadgeOf(specWith({ choice: "" }))).toBeNull();
    expect(emailBadgeOf(null)).toBeNull();
  });

  it("is built for each badge the app has a design for", () => {
    expect(emailBadgeOf(specWith({ choice: "personal_offer" }))).toEqual({ kind: "built", badge: "personal_offer" });
    expect(emailBadgeOf(specWith({ choice: "black_friday" }))).toEqual({ kind: "built", badge: "black_friday" });
  });

  it("is No badge when the campaign picks it, kept apart from no pick", () => {
    expect(emailBadgeOf(specWith({ choice: "none" }))).toBe(NO_BADGE);
    expect(emailBadgeOf(specWith({ choice: "" }))).toBeNull();
  });

  it("is described when 'other' has words, and none when it has none", () => {
    expect(emailBadgeOf(specWith({ choice: "other", other: "  A purple strip " }))).toEqual({
      kind: "described",
      text: "A purple strip",
    });
    expect(emailBadgeOf(specWith({ choice: "other", other: "   " }))).toBeNull();
  });
});

describe("the default badge a product's pages give", () => {
  it("is the template slot's badge, when the product's template takes it", () => {
    expect(defaultBadgeOf({ badge: "black_friday" }, "nordvpn")).toBe("black_friday");
    expect(defaultBadgeOf({ badge: "none" }, "nordvpn")).toBeNull();
    expect(defaultBadgeOf({}, "nordvpn")).toBeNull();
    // NordPass emails have no badge slot, so they have no default to show.
    expect(defaultBadgeOf({ badge: "black_friday" }, "nordpass")).toBeNull();
  });
});
