import { describe, expect, it } from "vitest";
import { earlyRenewalBrief } from "@/server/db/examples/early-renewal";
import { expectedCells } from "@/server/copy/expected-cells";
import {
  isRevisable,
  itemsForScope,
  regenGroupFor,
  sendsScope,
  revisionScope,
  scopeTouchpointKeys,
  type RevisableComment,
} from "@/server/ai/scope";

const brief = earlyRenewalBrief();
const items = expectedCells(brief).map((c, i) => ({
  id: `item-${i}`,
  touchpointKey: c.touchpointKey,
  variantKey: c.variantKey,
  channel: c.block,
  currentVersionId: `v-${i}`,
}));

const find = (touchpointKey: string, channel: string, variantKey: string) => {
  const item = items.find(
    (i) => i.touchpointKey === touchpointKey && i.channel === channel && i.variantKey === variantKey,
  );
  if (!item) throw new Error(`no ${channel} ${variantKey} in ${touchpointKey}`);
  return item;
};

const commentOn = (item: { id: string }) => item.id;

const labels = (scope: ReturnType<typeof revisionScope>) =>
  scope ? itemsForScope(brief, items, scope).map((i) => `${i.touchpointKey}:${i.channel}:${i.variantKey}`).sort() : [];

describe("revisionScope", () => {
  it("covers a commented email's shared-row group and the notifications derived from it", () => {
    const email = find("er2", "email", "pricing=main|vertical=a");
    expect(labels(revisionScope(brief, items, [commentOn(email)]))).toEqual([
      "er2:email:pricing=dp|vertical=a",
      "er2:email:pricing=main|vertical=a",
      "er2:push:vertical=a",
      "er2:slide_up:vertical=a",
    ]);
  });

  it("sends a comment on a notification to the group of the email it derives from", () => {
    const push = find("er2", "push", "vertical=a");
    const fromEmail = revisionScope(brief, items, [commentOn(find("er2", "email", "pricing=main|vertical=a"))]);
    expect(revisionScope(brief, items, [commentOn(push)])).toEqual(fromEmail);
  });

  it("asks once per group however many of its items carry comments", () => {
    const a = find("er2", "email", "pricing=main|vertical=a");
    const b = find("er2", "email", "pricing=dp|vertical=a");
    const scope = revisionScope(brief, items, [commentOn(a), commentOn(b)]);
    expect(scope).toMatchObject({ kind: "groups" });
    expect(scope?.kind === "groups" && scope.groups).toHaveLength(1);
  });

  it("covers the other vertical and the other send only when they are commented", () => {
    const a = find("er2", "email", "pricing=main|vertical=a");
    const b = find("er2", "email", "pricing=main|vertical=b");
    const other = find("er3", "email", "pricing=main|vertical=a");
    const scope = revisionScope(brief, items, [commentOn(a), commentOn(b), commentOn(other)]);
    expect(scope?.kind === "groups" && scope.groups).toHaveLength(3);
    expect(labels(scope).some((l) => l.startsWith("er1:"))).toBe(false);
    expect(labels(scope).some((l) => l.startsWith("er3:"))).toBe(true);
    expect(scopeTouchpointKeys(scope!)).toEqual(["er2", "er3"]);
  });

  it("is null when no item is commented", () => {
    expect(revisionScope(brief, items, [])).toBeNull();
  });
});

describe("isRevisable", () => {
  const campaignItems = new Set(["item-1"]);
  const base: RevisableComment = { targetType: "content_version", contentItemId: "item-1", feedToAi: true, resolvedAt: null };

  it("takes an open comment on an item's copy, whichever version it was written on", () => {
    expect(isRevisable(base, campaignItems)).toBe(true);
  });

  it("leaves out a resolved comment, one kept from the model, and one on an image", () => {
    expect(isRevisable({ ...base, resolvedAt: new Date() }, campaignItems)).toBe(false);
    expect(isRevisable({ ...base, feedToAi: false }, campaignItems)).toBe(false);
    expect(isRevisable({ ...base, targetType: "asset_version", contentItemId: null }, campaignItems)).toBe(false);
  });
});

describe("scopeTouchpointKeys", () => {
  it("reaches every touchpoint for the campaign and one for a send", () => {
    expect(scopeTouchpointKeys({ kind: "campaign" })).toBeUndefined();
    expect(scopeTouchpointKeys({ kind: "touchpoint", touchpointKey: "er1" })).toEqual(["er1"]);
  });
});

describe("sendsScope", () => {
  const withGroups = items.map((i) => ({
    ...i,
    regenGroupTuple: i.channel === "email" ? regenGroupFor(brief, i) : null,
  }));
  const sendLabels = (keys: string[]) =>
    items
      .filter((i) => keys.includes(i.touchpointKey))
      .map((i) => `${i.touchpointKey}:${i.channel}:${i.variantKey}`)
      .sort();

  it("regenerates every item of the chosen sends and nothing of the others", () => {
    const scope = sendsScope(withGroups, ["er1", "er3"]);
    expect(scope).toMatchObject({ kind: "groups" });
    expect(labels(scope)).toEqual(sendLabels(["er1", "er3"]));
  });

  it("is null when no send is chosen", () => {
    expect(sendsScope(withGroups, [])).toBeNull();
  });
});
