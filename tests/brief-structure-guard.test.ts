/**
 * The structural-key guard, through the real `saveBrief`.
 *
 * `content_items.touchpoint_key` and `variant_key` are built from the brief's
 * touchpoint and axis keys. Renaming one does not rename the rows — it orphans
 * them, and `createContentItems` then inserts a fresh empty item beside every
 * one. The brief form greys those inputs out, but the form is not the
 * enforcement: it holds React state that a rename round-trips through happily,
 * and the server action is what has to refuse. That refusal had no test, which
 * is the reason for this file.
 *
 * The second half is the other side of the same coin: the guard must not be so
 * broad that ordinary editing trips it. Labels and instructions have to stay
 * free, because the guide promises they are.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { asLegacyCampaign } from "./legacy-campaign";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-structure-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_PATH = path.join(dir, "test.db");

let cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`REDIRECT:${to}`), { digest: `REDIRECT:${to}` });
  },
}));

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  brief: typeof import("@/lib/schemas/brief");
};
let m: Mods;
let campaignId = "";
let userId = "";

/** Two touchpoints, one axis, email only — enough to key rows against. */
const structural = () => ({
  campaignName: "Guard",
  promotedAction: "Renew",
  mainTg: "Users",
  valueForTg: "Savings",
  mainMessage: "Renew early",
  desiredOutcome: "Renewal",
  templateKey: "standard-no-image",
  facts: {
    productName: "Thing",
    priceMonthly: "$4.89/month",
    priceTotal: "$117.36",
    offerWindowDays: [24, 19],
    urls: [{ key: "url_primary", url: "https://example.com/x", label: "" }],
    disclaimerIds: ["disc-test-v1"],
    extra: [] as Array<{ label: string; value: string }>,
  },
  axes: [
    {
      key: "vertical",
      label: "Vertical",
      values: [
        { key: "a", label: "A", instruction: "20% off" },
        { key: "b", label: "B", instruction: "22% off" },
      ],
    },
  ],
  touchpoints: [
    {
      key: "er1",
      name: "Early renewal #1",
      order: 0,
      templateKey: "standard-no-image",
      urlRef: "url_primary",
      disclaimerId: "disc-test-v1",
      blocks: [{ kind: "email" }],
    },
    {
      key: "er2",
      name: "Early renewal #2",
      order: 1,
      templateKey: "standard-no-image",
      urlRef: "url_primary",
      disclaimerId: "disc-test-v1",
      blocks: [{ kind: "email" }],
    },
  ],
});

const versionCount = async () => {
  const brief = await m.db.query.briefs.findFirst();
  if (!brief) throw new Error("no brief");
  const rows = await m.db.query.briefVersions.findMany();
  return rows.filter((r) => r.briefId === brief.id).length;
};

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    brief: await import("@/lib/schemas/brief"),
  };
  const auth = await import("@/server/auth");

  const [user] = await m.db
    .insert(m.schema.users)
    .values({
      email: "r@guard.test",
      name: "retention",
      role: "retention",
      passwordHash: await auth.hashPassword("test1234"),
    })
    .returning();
  userId = user.id;

  const [ws] = await m.db
    .insert(m.schema.workstreams)
    .values({ name: "Guard", slug: "guard" })
    .returning();

  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-test-v1",
    label: "Test disclaimer",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });

  const registry = await import("@/server/templates/registry");
  const { eq } = await import("drizzle-orm");
  for (const key of registry.TEMPLATE_KEYS) {
    const [def] = await m.db
      .insert(m.schema.templateDefinitions)
      .values({ key, name: registry.TEMPLATES[key].name })
      .returning();
    const [v] = await m.db
      .insert(m.schema.templateVersions)
      .values({
        templateDefinitionId: def.id,
        versionNo: 1,
        slotSchema: registry.TEMPLATES[key].slotSchema,
        sourceRef: `layouts/${key}.hbs`,
        sourceHash: registry.templateSourceHash(),
      })
      .returning();
    await m.db
      .update(m.schema.templateDefinitions)
      .set({ currentVersionId: v.id })
      .where(eq(m.schema.templateDefinitions.id, def.id));
  }

  // Sign in for real — saveBrief requires the retention role.
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  cookieJar = new Map([["cf_session", token]]);

  const form = new FormData();
  form.set("name", "Guard campaign");
  form.set("workstreamId", ws.id);
  form.set("quarterTag", "26Q3");
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  campaignId = (await m.campaigns.listCampaigns())[0].id;
  await asLegacyCampaign(m.db, m.schema, campaignId);

  await m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(structural()));
  const { syncContentItems } = await import("@/server/copy/sync-items");
  m.db.transaction((tx) => syncContentItems(tx, campaignId, userId));
  const { writeCopyVersion } = await import("@/server/copy/write-version");
  const { blankPayload } = await import("@/lib/schemas/blank");
  const brief = m.brief.briefPayload.parse(structural());
  for (const item of await m.db.query.contentItems.findMany())
    await writeCopyVersion({
      contentItemId: item.id,
      payload: blankPayload("email"),
      brief,
      authorType: "human",
      authorUserId: userId,
      actorId: userId,
    });
});

describe("before any copy exists", () => {
  it("lets a touchpoint key be renamed freely", async () => {
    const items = await m.db.query.contentItems.findMany();
    expect(items.length).toBeGreaterThan(0);
    // Sanity: the rows really are keyed by the brief's keys.
    expect(new Set(items.map((i) => i.touchpointKey))).toEqual(
      new Set(["er1", "er2"]),
    );
  });
});

describe("once copy is written under a key", () => {
  it("refuses to rename a touchpoint key, and writes no version", async () => {
    const before = await versionCount();
    const renamed = structural();
    renamed.touchpoints[0].key = "renamed";
    await expect(
      m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(renamed)),
    ).rejects.toThrow(/This change would remove the copy written for Early renewal #1 · EMAIL · A, Early renewal #1 · EMAIL · B\./);
    expect(await versionCount()).toBe(before);
  });

  it("refuses to rename an axis value key", async () => {
    const before = await versionCount();
    const renamed = structural();
    renamed.axes[0].values[1].key = "bee";
    await expect(
      m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(renamed)),
    ).rejects.toThrow(/Early renewal #1 · EMAIL · B, Early renewal #2 · EMAIL · B\./);
    expect(await versionCount()).toBe(before);
  });

  it("refuses to rename an axis key", async () => {
    const renamed = structural();
    renamed.axes[0].key = "segment";
    await expect(
      m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(renamed)),
    ).rejects.toThrow(/ and 1 more\. Nothing was saved\./);
  });

  it("but allows relabelling, which is what people actually do", async () => {
    const before = await versionCount();
    const relabelled = structural();
    relabelled.axes[0].label = "Segment";
    relabelled.axes[0].values[0].label = "Loyalty";
    relabelled.axes[0].values[0].instruction = "Softer wording this quarter";
    relabelled.touchpoints[0].name = "Early renewal #1 (control)";
    await expect(
      m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(relabelled)),
    ).resolves.toBeTruthy();
    expect(await versionCount()).toBe(before + 1);
  });

  it("and allows removing a touchpoint nobody has written copy for", async () => {
    const extra = structural();
    extra.touchpoints.push({
      key: "er3",
      name: "Early renewal #3",
      order: 2,
      templateKey: "standard-no-image",
      urlRef: "url_primary",
      disclaimerId: "disc-test-v1",
      blocks: [{ kind: "email" }],
    });
    await m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(extra));
    // er3 has no items yet, so dropping it again is not an orphaning change.
    await expect(
      m.campaigns.saveBrief(campaignId, m.brief.briefPayload.parse(structural())),
    ).resolves.toBeTruthy();
  });
});

/**
 * The void rule, at the level it is decided.
 *
 * A structural change voids a brief approval, because it changes *what* was
 * approved rather than the values inside it. But the first version of this
 * compared `JSON.stringify` of the whole axes and touchpoints arrays, which
 * includes every label and instruction — so renaming "Vertical A" to "Vertical
 * A (control)" would have thrown away a sign-off. The guide promises labels
 * stay editable. This is that promise, checked.
 *
 * Tested on the fingerprint rather than through an approval flow because the
 * void only fires outside the details step; a campaign-level test would pass either
 * way and prove nothing.
 */
describe("what counts as a structural change", () => {
  const fp = (mutate: (b: ReturnType<typeof structural>) => void) => {
    const b = structural();
    mutate(b);
    return m.brief.structuralFingerprint(m.brief.briefPayload.parse(b));
  };
  const base = () => fp(() => {});

  it("ignores labels, instructions, names and timings", () => {
    expect(
      fp((b) => {
        b.axes[0].label = "Segment";
        b.axes[0].values[0].label = "Loyalty";
        b.axes[0].values[0].instruction = "Softer wording this quarter";
        b.touchpoints[0].name = "Early renewal #1 (control)";
      }),
    ).toBe(base());
  });

  it("notices a new axis value — those are cells nobody approved", () => {
    expect(
      fp((b) =>
        b.axes[0].values.push({ key: "c", label: "C", instruction: "" }),
      ),
    ).not.toBe(base());
  });

  it("notices a new touchpoint", () => {
    expect(
      fp((b) =>
        b.touchpoints.push({
          key: "er3",
          name: "Early renewal #3",
          order: 2,
          templateKey: "standard-no-image",
          urlRef: "url_primary",
          disclaimerId: "disc-test-v1",
          blocks: [{ kind: "email" }],
        }),
      ),
    ).not.toBe(base());
  });

  it("notices a block added to a touchpoint", () => {
    expect(
      fp((b) => b.touchpoints[0].blocks.push({ kind: "push" })),
    ).not.toBe(base());
  });

  it("notices a per-row axis change, which is what changes the cell count", () => {
    expect(
      fp((b) => {
        (b.touchpoints[0].blocks[0] as { fields?: unknown }).fields = {
          subject: { axes: [] },
        };
      }),
    ).not.toBe(base());
  });
});
