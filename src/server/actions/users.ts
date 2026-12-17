"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { sessions, users } from "@/server/db/schema";
import { hashPassword, requireRole } from "@/server/auth";
import { userError } from "@/server/user-error";
import { logEvent } from "@/server/workflow/engine";
import type { UserRole } from "@/lib/schemas/types";
import { ROLES } from "@/lib/roles";

/**
 * Accounts.
 *
 * Until now the only way to add a user was a seed script on the machine with
 * the database, which meant a deployed container had exactly one account — the
 * admin — and no way to grow another. Every two-person gate in the workflow
 * needs two real people, so that made the deployed app unusable by design.
 *
 * There is no hard delete. `users.id` is referenced by nine tables — campaign
 * owner, brief and copy authorship, comments, asset versions, settings and
 * every approval — and only `sessions` cascades, so with `foreign_keys = ON`
 * the delete would fail for anyone who has ever touched a campaign. It should:
 * an approval is a record of who signed, and a workflow whose audit trail can
 * be erased is not an audit trail. Deactivating revokes access immediately and
 * leaves the history pointing at a real row.
 */

const MIN_PASSWORD = 8;

function parseRole(value: unknown): UserRole {
  const role = String(value ?? "").trim();
  if (!(ROLES as ReadonlyArray<string>).includes(role))
    throw userError(`"${role}" is not a role. Pick one of: ${ROLES.join(", ")}.`);
  return role as UserRole;
}

/** `signIn` looks the address up lowercased and trimmed, so store it that way. */
function parseEmail(value: unknown): string {
  const email = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw userError("That does not look like an email address");
  return email;
}

function parsePassword(value: unknown): string {
  const password = String(value ?? "");
  if (password.length < MIN_PASSWORD)
    throw userError(`The password needs at least ${MIN_PASSWORD} characters`);
  return password;
}

/*
 * Why there is no "is this the last admin?" count.
 *
 * Every action here runs behind `requireRole("admin")`, and `getCurrentUser`
 * rejects a deactivated row, so the caller is always an active admin. The two
 * self-guards below — you may not deactivate yourself, and you may not drop
 * your own admin role — therefore leave at least one active admin standing
 * after any operation: whoever performed it. A count would be unreachable code
 * wearing the costume of a safety check, which is worse than none.
 */

export type UserRow = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: Date;
};

export async function listUsers(): Promise<UserRow[]> {
  await requireRole("admin");
  const rows = await db.query.users.findMany({
    orderBy: (u, { asc }) => [asc(u.email)],
  });
  return rows.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
  }));
}

export async function createUser(formData: FormData): Promise<void> {
  const actor = await requireRole("admin");
  const email = parseEmail(formData.get("email"));
  const name = String(formData.get("name") ?? "").trim();
  const role = parseRole(formData.get("role"));
  const password = parsePassword(formData.get("password"));

  if (!name) throw userError("A name is required — it is what the audit trail shows");

  const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (existing)
    throw userError(
      existing.active
        ? `${email} already has an account`
        : `${email} already has an account, currently deactivated. Reactivate it rather than making a second one.`,
    );

  const [created] = await db
    .insert(users)
    .values({ email, name, role, passwordHash: await hashPassword(password) })
    .returning();

  await logEvent({
    actorId: actor.id,
    type: "user.created",
    payload: { userId: created.id, email, role },
  });
  revalidatePath("/admin");
}

/** Name and role. The email is the identity the history hangs on, so it is fixed. */
export async function updateUser(
  userId: string,
  patch: { name?: string; role?: UserRole },
): Promise<void> {
  const actor = await requireRole("admin");
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) throw userError("No such user");

  const name = patch.name === undefined ? target.name : patch.name.trim();
  const role = patch.role === undefined ? target.role : parseRole(patch.role);
  if (!name) throw userError("A name is required");

  if (role !== target.role) {
    // A deactivated account may not change role. Promoting one to admin would
    // otherwise mint an admin who cannot sign in — `signIn` filters on
    // `active` — and leave the org looking better covered than it is.
    if (!target.active)
      throw userError(
        `${target.email} is deactivated. Reactivate the account before changing its role.`,
      );
    // Demoting yourself out of admin is the self-lockout that `setUserActive`
    // already refuses, just by another route: the next page load 403s and the
    // button that did it gave no warning.
    if (userId === actor.id && target.role === "admin")
      throw userError(
        "You cannot remove your own admin role. Ask another admin to do it.",
      );
  }

  await db.update(users).set({ name, role }).where(eq(users.id, userId));

  if (role !== target.role)
    await logEvent({
      actorId: actor.id,
      type: "user.role_changed",
      payload: { userId, email: target.email, from: target.role, to: role },
    });
  if (name !== target.name)
    await logEvent({
      actorId: actor.id,
      type: "user.renamed",
      payload: { userId, email: target.email },
    });
  revalidatePath("/admin");
}

/**
 * Deactivation is this app's delete: no sign-in, no session, every approval
 * still attributed. `getCurrentUser` re-reads `active` on each request, so
 * access ends on the next one — the session rows go too, because the auth
 * module promises revocation takes effect immediately rather than at expiry.
 */
export async function setUserActive(
  userId: string,
  active: boolean,
): Promise<void> {
  const actor = await requireRole("admin");
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) throw userError("No such user");
  if (target.active === active) return;

  if (!active && userId === actor.id)
    throw userError("You cannot deactivate the account you are signed in as");

  await db.update(users).set({ active }).where(eq(users.id, userId));
  if (!active) await db.delete(sessions).where(eq(sessions.userId, userId));

  await logEvent({
    actorId: actor.id,
    type: active ? "user.reactivated" : "user.deactivated",
    payload: { userId, email: target.email, role: target.role },
  });
  revalidatePath("/admin");
}

/**
 * Sets a new password and signs the account out everywhere, so a reset is also
 * the way to cut off an account whose password is suspected.
 */
export async function resetPassword(
  userId: string,
  password: string,
): Promise<void> {
  const actor = await requireRole("admin");
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) throw userError("No such user");

  await db
    .update(users)
    .set({ passwordHash: await hashPassword(parsePassword(password)) })
    .where(eq(users.id, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));

  await logEvent({
    actorId: actor.id,
    type: "user.password_reset",
    payload: { userId, email: target.email, self: userId === actor.id },
  });
  revalidatePath("/admin");
}
