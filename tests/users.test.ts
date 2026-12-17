import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

/**
 * Accounts.
 *
 * A deployed container seeds one admin and nothing else, so without this
 * surface the app cannot be used at all: every gate needs a second person.
 * What is worth testing is not the CRUD but the three ways it could go wrong —
 * locking the last admin out, letting a deactivated account keep working, and
 * quietly severing an approval from the person who signed it.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-users-"));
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

type Mods = {
  db: typeof import("@/server/db").db;
  schema: typeof import("@/server/db/schema");
  users: typeof import("@/server/actions/users");
  auth: typeof import("@/server/auth");
};
let m: Mods;
const ids: Record<string, string> = {};

/** Signs in for real, so `active` is enforced the way a request enforces it. */
async function session(userId: string): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await m.db.insert(m.schema.sessions).values({
    userId,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(Date.now() + 864e5),
  });
  return token;
}

async function actAs(userId: string) {
  cookieJar = new Map([["cf_session", await session(userId)]]);
}

const eqUser = (id: string) => eq(m.schema.users.id, id);

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

beforeAll(async () => {
  const dbMod = await import("@/server/db");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  migrate(dbMod.db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  m = {
    db: dbMod.db,
    schema: await import("@/server/db/schema"),
    users: await import("@/server/actions/users"),
    auth: await import("@/server/auth"),
  };

  const hash = await m.auth.hashPassword("test1234");
  for (const [role, email] of [
    ["admin", "admin@users.test"],
    ["retention", "ret@users.test"],
  ] as const) {
    const [u] = await m.db
      .insert(m.schema.users)
      .values({ email, name: role, role, passwordHash: hash })
      .returning();
    ids[role] = u.id;
  }
});

describe("accounts", () => {
  it("creates a user who can sign in, and lowercases the address", async () => {
    await actAs(ids.admin);
    await m.users.createUser(
      form({
        email: "  Dana.Designer@Nordsec.com ",
        name: "Dana Designer",
        role: "designer",
        password: "[REDACTED]",
      }),
    );

    const row = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, "dana.designer@nordsec.com"),
    });
    expect(row?.role).toBe("designer");

    // `signIn` looks the address up lowercased; a stored mixed-case row would
    // be an account nobody can ever sign in to.
    expect(await m.auth.signIn("Dana.Designer@Nordsec.com", "hunter2hunter2"))
      .not.toBeNull();
    ids.designer = row!.id;
  });

  it("refuses a duplicate address and a short password", async () => {
    await actAs(ids.admin);
    await expect(
      m.users.createUser(
        form({
          email: "dana.designer@nordsec.com",
          name: "Impostor",
          role: "developer",
          password: "[REDACTED]",
        }),
      ),
    ).rejects.toThrow(/already has an account/);

    await expect(
      m.users.createUser(
        form({ email: "x@users.test", name: "X", role: "developer", password: "short" }),
      ),
    ).rejects.toThrow(/at least 8/);
  });

  it("only admins reach any of it", async () => {
    await actAs(ids.retention);
    await expect(m.users.listUsers()).rejects.toThrow();
    await expect(
      m.users.createUser(
        form({ email: "y@users.test", name: "Y", role: "admin", password: "[REDACTED]" }),
      ),
    ).rejects.toThrow();
  });

  it("ends a deactivated user's sessions and their access", async () => {
    const token = await session(ids.designer);
    cookieJar = new Map([["cf_session", token]]);
    expect(await m.auth.getCurrentUser()).not.toBeNull();

    await actAs(ids.admin);
    await m.users.setUserActive(ids.designer, false);

    // Both halves matter: the row is gone, and the check would have caught it
    // anyway. Revocation is supposed to be immediate, not at token expiry.
    const left = await m.db.query.sessions.findMany({
      where: (s, { eq }) => eq(s.userId, ids.designer),
    });
    expect(left).toHaveLength(0);

    cookieJar = new Map([["cf_session", token]]);
    expect(await m.auth.getCurrentUser()).toBeNull();
    expect(await m.auth.signIn("dana.designer@nordsec.com", "hunter2hunter2")).toBeNull();
  });

  it("reactivates without touching the password", async () => {
    await actAs(ids.admin);
    await m.users.setUserActive(ids.designer, true);
    expect(await m.auth.signIn("dana.designer@nordsec.com", "hunter2hunter2"))
      .not.toBeNull();
  });

  it("keeps the approval when the approver is deactivated", async () => {
    await actAs(ids.admin);
    const [ws] = await m.db
      .insert(m.schema.workstreams)
      .values({ name: "W", slug: "w-users-test" })
      .returning();
    const [campaign] = await m.db
      .insert(m.schema.campaigns)
      .values({
        workstreamId: ws.id,
        name: "C",
        slug: "c-users-test",
        quarterTag: "26Q3",
        status: "OUTPUT",
        ownerUserId: ids.designer,
      })
      .returning();
    await m.db.insert(m.schema.approvals).values({
      campaignId: campaign.id,
      gate: "copy",
      targetVersionIds: [],
      approvedBy: ids.designer,
      note: "Signed before they left",
    });

    await m.users.setUserActive(ids.designer, false);

    // This is why there is no delete: nine tables point at users.id and only
    // sessions cascades, so the row has to survive for the sign-off to mean
    // anything.
    const approval = await m.db.query.approvals.findFirst({
      where: (a, { eq }) => eq(a.campaignId, campaign.id),
    });
    expect(approval?.approvedBy).toBe(ids.designer);
    const still = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.id, ids.designer),
    });
    expect(still?.name).toBe("Dana Designer");
  });

  it("will not let an admin strand the org without one", async () => {
    await actAs(ids.admin);

    await expect(m.users.setUserActive(ids.admin, false)).rejects.toThrow(
      /signed in as/,
    );
    // Removing your own admin role is the same lockout by another route, and
    // it is refused first — before the last-admin count is even consulted.
    await expect(
      m.users.updateUser(ids.admin, { role: "retention" }),
    ).rejects.toThrow(/your own admin role/);

    await m.users.createUser(
      form({
        email: "admin2@users.test",
        name: "Second Admin",
        role: "admin",
        password: "[REDACTED]",
      }),
    );
    const second = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, "admin2@users.test"),
    });

    // Another admin may demote them, because a spare now exists.
    await actAs(second!.id);
    await m.users.updateUser(ids.admin, { role: "retention" });
    expect(
      (await m.db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, ids.admin) }))
        ?.role,
    ).toBe("retention");

    // Which puts the second admin alone, so the count guard takes over: they
    // cannot be demoted by anyone, themselves included.
    ids.admin = second!.id;
    await expect(
      m.users.updateUser(second!.id, { role: "designer" }),
    ).rejects.toThrow(/your own admin role/);
  });

  it("renames without disturbing the sign-in or the history", async () => {
    await actAs(ids.admin);
    const before = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, "dana.designer@nordsec.com"),
    });
    await m.users.updateUser(before!.id, { name: "  Dana D. Designer  " });

    const after = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.id, before!.id) });
    expect(after?.name).toBe("Dana D. Designer");
    // The row is the identity the history hangs on, so a rename is a rename —
    // not a new account — and the credentials are untouched.
    expect(after?.email).toBe(before!.email);
    expect(after?.passwordHash).toBe(before!.passwordHash);

    await expect(m.users.updateUser(before!.id, { name: "   " })).rejects.toThrow(
      /name is required/,
    );
  });

  it("logs who did what", async () => {
    const rows = await m.db.query.events.findMany({
      where: (e, { like }) => like(e.type, "user.%"),
    });
    const types = rows.map((r) => r.type);
    expect(types).toContain("user.created");
    expect(types).toContain("user.deactivated");
    expect(types).toContain("user.role_changed");
    expect(types).toContain("user.renamed");
    expect(rows.every((r) => r.actorId)).toBe(true);
  });
});

describe("the ways an admin could lock everyone out", () => {
  /**
   * `assertNotLastAdmin` counts *active* admins, so a deactivated one cannot
   * stand in as the spare. Promoting a deactivated user is refused outright —
   * an admin who cannot sign in (`signIn` filters on `active`) makes the org
   * look better covered than it is.
   */
  it("will not promote a deactivated account, and will not count it as the spare", async () => {
    await actAs(ids.admin);
    await m.users.createUser(
      form({ email: "ghost@users.test", name: "Ghost", role: "designer", password: "[REDACTED]" }),
    );
    const ghost = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, "ghost@users.test"),
    });
    await m.users.setUserActive(ghost!.id, false);

    await expect(
      m.users.updateUser(ghost!.id, { role: "admin" }),
    ).rejects.toThrow(/Reactivate the account/);

    // And with the promotion forced past the action, the sole active admin
    // still cannot drop their own role, so a signed-out "admin" cannot become
    // the org's only route back in.
    await m.db
      .update(m.schema.users)
      .set({ role: "admin" })
      .where(eqUser(ghost!.id));
    const soleAdmin = await m.db.query.users.findFirst({
      where: (u, { and, eq }) => and(eq(u.role, "admin"), eq(u.active, true)),
    });
    await actAs(soleAdmin!.id);
    await expect(
      m.users.updateUser(soleAdmin!.id, { role: "retention" }),
    ).rejects.toThrow(/your own admin role/);
  });

  it("will not let an admin demote themselves even with a spare admin present", async () => {
    await actAs(ids.admin);
    const me = await m.db.query.users.findFirst({
      where: (u, { and, eq }) => and(eq(u.role, "admin"), eq(u.active, true)),
    });
    await actAs(me!.id);
    await m.users.createUser(
      form({ email: "spare@users.test", name: "Spare", role: "admin", password: "[REDACTED]" }),
    );

    // A spare exists, so this is not a lockout — but the page 403s on the next
    // load and nothing warned them, so it is refused as self-deactivation is.
    await expect(
      m.users.updateUser(me!.id, { role: "designer" }),
    ).rejects.toThrow(/your own admin role/);

    const spare = await m.db.query.users.findFirst({
      where: (u, { eq }) => eq(u.email, "spare@users.test"),
    });
    await actAs(spare!.id);
    await m.users.updateUser(me!.id, { role: "designer" });
    expect(
      (await m.db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, me!.id) }))?.role,
    ).toBe("designer");
  });
});

describe("products", () => {
  it("lets only an admin add and rename them, without duplicates", async () => {
    const products = await import("@/server/actions/products");
    await actAs(ids.retention);
    await expect(products.addProduct("NordPass")).rejects.toThrow();

    const [admin] = await m.db
      .insert(m.schema.users)
      .values({ email: "products-admin@users.test", name: "Products admin", role: "admin", passwordHash: await m.auth.hashPassword("test1234") })
      .returning();
    await actAs(admin.id);
    expect(await products.addProduct("  NordPass ")).toEqual({ ok: true });
    expect(await products.addProduct("nordpass")).toEqual({ ok: false, error: '"NordPass" is already in the list.' });
    expect(await products.addProduct("  ")).toMatchObject({ ok: false });
    expect(await products.addProduct("NordVPN")).toEqual({ ok: true });

    const all = await m.db.select().from(m.schema.workstreams);
    const pass = all.find((w) => w.name === "NordPass")!;
    expect(pass.slug).toBe("nordpass");
    expect(await products.renameProduct(pass.id, "NordVPN")).toMatchObject({ ok: false });
    expect(await products.renameProduct(pass.id, "NordPass Business")).toEqual({ ok: true });
    const renamed = await m.db.query.workstreams.findFirst({ where: eq(m.schema.workstreams.id, pass.id) });
    expect(renamed).toMatchObject({ name: "NordPass Business", slug: "nordpass" });
  });
});

describe("a product's email template", () => {
  it("starts as the NordVPN template on vpn_user, and only an admin changes it", async () => {
    const products = await import("@/server/actions/products");
    const [admin] = await m.db
      .insert(m.schema.users)
      .values({ email: "kit-admin@users.test", name: "Kit admin", role: "admin", passwordHash: await m.auth.hashPassword("test1234") })
      .returning();
    await actAs(admin.id);
    expect(await products.addProduct("Coveron")).toEqual({ ok: true });
    const coveron = (await m.db.select().from(m.schema.workstreams)).find((w) => w.name === "Coveron")!;
    expect(coveron).toMatchObject({ templateKit: "nordvpn", dpAttribute: "vpn_user" });

    expect(await products.saveProductTemplate(coveron.id, { templateKit: "nordvpn", dpAttribute: " coveron_user " })).toEqual({ ok: true });
    expect(await m.db.query.workstreams.findFirst({ where: eq(m.schema.workstreams.id, coveron.id) })).toMatchObject({ dpAttribute: "coveron_user" });
    expect(await products.saveProductTemplate(coveron.id, { templateKit: "nordvpn", dpAttribute: "two words" })).toMatchObject({ ok: false });
    expect(await products.saveProductTemplate(coveron.id, { templateKit: "nordvpn", dpAttribute: "" })).toMatchObject({ ok: false });
    expect(await products.saveProductTemplate(coveron.id, { templateKit: "acme", dpAttribute: "vpn_user" })).toMatchObject({ ok: false });

    await actAs(ids.retention);
    await expect(products.saveProductTemplate(coveron.id, { templateKit: "nordvpn", dpAttribute: "vpn_user" })).rejects.toThrow();
  });
});

describe("shell content blocks", () => {
  it("lets only an admin switch the shell's own blocks off", async () => {
    const admin = await import("@/server/actions/admin");
    await actAs(ids.retention);
    await expect(admin.updateShellBlocksOff(["V-Asian_Fonts_Pack_LOC"])).rejects.toThrow();

    const [boss] = await m.db
      .insert(m.schema.users)
      .values({ email: "shell-admin@users.test", name: "Shell admin", role: "admin", passwordHash: await m.auth.hashPassword("test1234") })
      .returning();
    await actAs(boss.id);
    expect(await admin.updateShellBlocksOff(["Some_Other_Block"])).toMatchObject({ ok: false });
    expect(await admin.updateShellBlocksOff(["V-Asian_Fonts_Pack_LOC"])).toEqual({ ok: true });
    const { getConfig } = await import("@/server/config");
    expect((await getConfig()).shellBlocksOff).toEqual(["V-Asian_Fonts_Pack_LOC"]);
  });
});
