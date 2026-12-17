import { describe, expect, it } from "vitest";
import { addableKinds } from "@/lib/schemas/asset-specs";

describe("Add an image slot offers only what the template places", () => {
  it("offers the hero once, never a second hero, and always Other", () => {
    const hero = { needsHero: true, needsSpot: false, takesIcons: false };
    expect(addableKinds(hero, [])).toEqual(["hero", "other"]);
    expect(addableKinds(hero, ["hero"])).toEqual(["other"]);
  });

  it("offers the spot for a spot template and icons for an Icons template", () => {
    expect(addableKinds({ needsHero: false, needsSpot: true, takesIcons: false }, [])).toEqual(["spot", "other"]);
    expect(addableKinds({ needsHero: false, needsSpot: false, takesIcons: true }, ["icon"])).toEqual(["icon", "other"]);
  });

  it("never offers kinds the email does not place", () => {
    const all = addableKinds({ needsHero: true, needsSpot: true, takesIcons: true }, []);
    for (const k of ["gif", "newsletter_icon", "newsletter_header"] as const) expect(all).not.toContain(k);
  });
});
