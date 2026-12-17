import type { UserRole } from "@/lib/schemas/types";

/**
 * The roles and how they are named to people.
 *
 * Here rather than in `@/server/auth` because the activity log and the admin
 * panel both render role names in the browser, and importing the auth module
 * into a client bundle drags `next/headers` and the database with it.
 * `@/server/auth` re-exports `ROLE_LABELS` so its call sites read unchanged.
 */
export const ROLES = [
  "retention",
  "copywriter",
  "designer",
  "developer",
  "admin",
] as const satisfies ReadonlyArray<UserRole>;

export const ROLE_LABELS: Record<UserRole, string> = {
  retention: "Requester",
  copywriter: "Copywriter",
  designer: "Designer",
  developer: "Email developer",
  admin: "Admin",
};

export const roleLabel = (value: unknown): string =>
  ROLE_LABELS[value as UserRole] ?? String(value ?? "");
