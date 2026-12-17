import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { markUserFacing } from "@/server/user-error";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/server/db";
import { sessions, users } from "@/server/db/schema";
import type { UserRole } from "@/lib/schemas/types";
import { ROLE_LABELS } from "@/lib/roles";

// Re-exported so the existing server call sites keep importing it from here.
export { ROLE_LABELS };

/**
 * Auth adapter.
 *
 * Phase 1 ships local credentials because the company IdP registration is not
 * in place. Everything above this module talks to `getCurrentUser()` and
 * `requireRole()` only, so adding OIDC later means adding one more way to
 * create a row in `sessions` — no call site changes.
 *
 * Sessions are database-backed rather than JWT on purpose: the audit trail
 * pins every approval to a real user row, and revoking access must take effect
 * immediately rather than at token expiry.
 */

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

const SESSION_COOKIE = "cf_session";
const SESSION_DAYS = 14;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await scryptAsync(password, salt, 64);
  return `${salt}:${key.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  stored: string | null,
): Promise<boolean> {
  if (!stored) return false;
  const [salt, keyHex] = stored.split(":");
  if (!salt || !keyHex) return false;
  const key = await scryptAsync(password, salt, 64);
  const expected = Buffer.from(keyHex, "hex");
  return key.length === expected.length && timingSafeEqual(key, expected);
}

const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
};

/** Verifies credentials and issues a session cookie. */
export async function signIn(
  email: string,
  password: string,
): Promise<SessionUser | null> {
  const user = await db.query.users.findFirst({
    where: and(eq(users.email, email.toLowerCase().trim()), eq(users.active, true)),
  });
  if (!user) {
    // Spend the same work on a miss so timing does not reveal valid emails.
    await scryptAsync(password, "decoy", 64);
    return null;
  }
  if (!(await verifyPassword(password, user.passwordHash))) return null;

  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db.insert(sessions).values({
    userId: user.id,
    tokenHash: hashToken(token),
    expiresAt,
  });

  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
}

export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token)
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  jar.delete(SESSION_COOKIE);
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const row = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      active: users.active,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        gt(sessions.expiresAt, new Date()),
      ),
    )
    .get();

  if (!row || !row.active) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403,
  ) {
    super(message);
    markUserFacing(this);
  }
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw new AuthError("Not signed in", 401);
  return user;
}

export async function requireRole(
  ...roles: UserRole[]
): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "admin" && !roles.includes(user.role))
    throw new AuthError(
      `This action needs the ${roles.map((r) => ROLE_LABELS[r]).join(" or ")} role. You are signed in as ${ROLE_LABELS[user.role]}.`,
      403,
    );
  return user;
}
