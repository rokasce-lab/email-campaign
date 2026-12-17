import { describe, expect, it } from "vitest";
import { emailBadgeOf } from "@/lib/spec/badge";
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

  it("is described when 'other' has words, and none when it has none", () => {
    expect(emailBadgeOf(specWith({ choice: "other", other: "  A purple strip " }))).toEqual({
      kind: "described",
      text: "A purple strip",
    });
    expect(emailBadgeOf(specWith({ choice: "other", other: "   " }))).toBeNull();
  });
});
