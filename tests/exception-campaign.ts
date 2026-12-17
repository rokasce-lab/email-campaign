import { eq } from "drizzle-orm";
import { asLegacyCampaign } from "./legacy-campaign";

/**
 * A campaign taken to Preview through the real server actions, for the tests
 * of rule states, overrides and skips. The caller mocks Next's request context
 * and signs people in; this only drives the actions.
 */
export type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  campaigns: typeof import("@/server/actions/campaigns");
  copy: typeof import("@/server/actions/copy");
  rules: typeof import("@/server/actions/rules");
  exceptions: typeof import("@/server/actions/rule-exceptions");
};

export type Role = "retention" | "copywriter" | "designer" | "developer" | "admin";

export async function loadMods(): Promise<Mods> {
  const path = await import("node:path");
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    campaigns: await import("@/server/actions/campaigns"),
    copy: await import("@/server/actions/copy"),
    rules: await import("@/server/actions/rules"),
    exceptions: await import("@/server/actions/rule-exceptions"),
  };
}

/** One person per role, two products and the disclaimer the brief names; returns their ids. */
export async function seedPeople(m: Mods): Promise<Record<Role | "vpn" | "pass", string>> {
  const ids = {} as Record<Role | "vpn" | "pass", string>;
  for (const role of ["retention", "copywriter", "designer", "developer", "admin"] as const) {
    const [u] = await m.db
      .insert(m.schema.users)
      .values({ email: `${role}@exceptions.test`, name: `The ${role}`, role, passwordHash: "x" })
      .returning();
    ids[role] = u.id;
  }
  const [vpn, pass] = await m.db
    .insert(m.schema.workstreams)
    .values([{ name: "NordVPN", slug: "nordvpn" }, { name: "NordPass", slug: "nordpass" }])
    .returning();
  ids.vpn = vpn.id;
  ids.pass = pass.id;
  await m.db.insert(m.schema.disclaimers).values({
    id: "disc-test-v1",
    label: "Test disclaimer",
    text: "Services are subscription based and will automatically renew unless canceled.",
  });
  return ids;
}

/** Created by the requester, details confirmed, at Preview with its one email item. Returns the campaign id. */
export async function campaignAtPreview(
  m: Mods,
  actAs: (role: Role) => Promise<void>,
  name: string,
  productId: string,
): Promise<string> {
  await actAs("retention");
  const form = new FormData();
  form.set("name", name);
  form.set("workstreamId", productId);
  const created = await m.campaigns.createCampaign(form);
  if (!created.ok) throw new Error(created.error);
  const campaign = (await m.campaigns.listCampaigns()).find((c) => c.name === name);
  if (!campaign) throw new Error(`${name} was not created`);
  await asLegacyCampaign(m.db, m.schema, campaign.id);

  const { briefPayload } = await import("@/lib/schemas/brief");
  const { missing } = await m.campaigns.saveBrief(
    campaign.id,
    briefPayload.parse({
      campaignName: name,
      promotedAction: "Get the thing",
      mainTg: "Everyone",
      valueForTg: "Value",
      mainMessage: "The message",
      templateKey: "standard-with-image",
      facts: {
        productName: "Thing",
        priceMonthly: "$0.99/month",
        priceTotal: "$11.88",
        couponCode: "NORDVIP",
        offerWindowDays: [5, 3, 1],
        vatNote: "VAT may apply",
        urls: [{ key: "url_primary", url: "https://example.com/offer", label: "" }],
        disclaimerIds: ["disc-test-v1"],
        extra: [],
      },
      matrix: { channels: ["email"], variants: ["A"], sequences: ["main"] },
    }),
  );
  if (missing.length) throw new Error(`The details still need ${missing.join(", ")}`);
  await m.campaigns.moveCampaign(campaign.id, "VISUALS");
  await m.campaigns.moveCampaign(campaign.id, "PREVIEW");
  return campaign.id;
}

export const status = async (m: Mods, campaignId: string) =>
  (await m.db.query.campaigns.findFirst({ where: eq(m.schema.campaigns.id, campaignId) }))?.status;

const field = (text: string) => ({ text, source: "human" as const, status: "draft" as const, locked: false, lastEditedBy: null });

/** Copy every guardrail passes for the brief above; `over` swaps single fields. */
export function goodCopy(over: { offerLine?: string; header?: string; paragraph?: string; closing?: string } = {}) {
  return {
    channel: "email",
    subjectOptions: [field("A clear and honest subject line")],
    subjectChosen: 0,
    preheader: field("A pre-header that is comfortably long enough to pass"),
    header: field(over.header ?? "Family safety for $0.99/month"),
    body: {
      opening: field(
        "You already trust us with your privacy, and this is the natural next step for the people you care about most.",
      ),
      paragraphs: [
        field(
          over.paragraph ??
            "It works quietly in the background, sharing only what everyone has agreed to share, and nothing at all beyond that.",
        ),
        field(
          "No constant tracking and no awkward conversations about being followed around, just the right information at the right moment.",
        ),
      ],
      bullets: [],
      offerLine: field(
        over.offerLine ??
          "Use the code NORDVIP at checkout and get it for just $0.99/month ($11.88 in total, VAT may apply).",
      ),
      closing: field(over.closing ?? "A short closing line to round the message off."),
      signature: field("Stay safe!\nThe NordVPN team"),
    },
    cta: { label: field("Try it now"), urlRef: "url_primary" },
    disclaimerId: "disc-test-v1",
    copyOnVisual: field("Safety without surveillance"),
  };
}

/** A paragraph with a banned claim: one blocking finding, on body.paragraphs.0. */
export const BANNED = "It works quietly in the background and is guaranteed to keep everyone safe, sharing only what they agreed to.";
