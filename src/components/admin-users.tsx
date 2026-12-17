"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { useRouter } from "next/navigation";
import {
  createUser,
  resetPassword,
  setUserActive,
  updateUser,
  type UserRow,
} from "@/server/actions/users";

/**
 * Accounts.
 *
 * Every two-person gate needs two real people, and until this panel existed the
 * only way to make the second one was a seed script on the box with the
 * database. There is no delete: approvals, authorship and comments all point at
 * these rows, so "remove someone" means deactivate — no sign-in, no session,
 * history intact. The copy says so, because a button labelled Delete that
 * leaves the row behind is worse than one labelled honestly.
 */
export function Users({
  rows,
  roles,
  currentUserId,
}: {
  rows: UserRow[];
  roles: Array<{ value: string; label: string }>;
  currentUserId: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string; what: "password" | "name" } | null>(
    null,
  );
  const isOpen = (id: string, what: "password" | "name") =>
    open?.id === id && open.what === what;
  const toggle = (id: string, what: "password" | "name") =>
    setOpen(isOpen(id, what) ? null : { id, what });

  const run = (fn: () => Promise<void>, ok?: string) =>
    start(async () => {
      setError(null);
      setMsg(null);
      try {
        await fn();
        if (ok) setMsg(ok);
        router.refresh();
      } catch (e) {
        setError(errorMessage(e));
      }
    });

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">People</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        A fresh install has one account — this one. Add the rest here; the
        workflow needs two different people to clear each gate, so a single
        account cannot carry a campaign to export on its own.
      </p>

      <ul className="space-y-2">
        {rows.map((u) => (
          <li
            key={u.id}
            className="rounded-sm border border-secondary p-3 bodyXs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{u.email}</span>
              {u.id === currentUserId && (
                <Badge appearance="subtle" size="sm">you</Badge>
              )}
              {!u.active && (
                <Badge appearance="subtle" size="sm">
                  deactivated
                </Badge>
              )}
              <button
                type="button"
                className="flex-1 text-left font-medium hover:underline"
                disabled={pending}
                title="Rename"
                onClick={() => toggle(u.id, "name")}
              >
                {u.name}
              </button>

              <SelectField
                className="w-48"
                value={u.role}
                disabled={
                  pending ||
                  !u.active ||
                  (u.id === currentUserId && u.role === "admin")
                }
                title={
                  !u.active
                    ? "Reactivate the account before changing its role"
                    : u.id === currentUserId && u.role === "admin"
                      ? "Another admin has to remove your admin role"
                      : undefined
                }
                onChange={(value) =>
                  run(
                    () => updateUser(u.id, { role: value as UserRow["role"] }),
                    `${u.email} is now ${roles.find((r) => r.value === value)?.label ?? value}`,
                  )
                }
                options={roles.map((r) => ({ value: r.value, label: r.label }))}
              />

              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                disabled={pending}
                onClick={() => toggle(u.id, "password")}
              >
                Set password
              </Button>

              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                disabled={pending || (u.active && u.id === currentUserId)}
                title={
                  u.active && u.id === currentUserId
                    ? "You cannot deactivate the account you are signed in as"
                    : undefined
                }
                onClick={() =>
                  run(
                    () => setUserActive(u.id, !u.active),
                    u.active
                      ? `${u.email} can no longer sign in. Their history is unchanged.`
                      : `${u.email} can sign in again.`,
                  )
                }
              >
                {u.active ? "Deactivate" : "Reactivate"}
              </Button>
            </div>

            {isOpen(u.id, "name") && (
              <form
                className="mt-2 flex flex-wrap items-center gap-2 border-t border-secondary pt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const name = String(new FormData(form).get("name") ?? "");
                  run(async () => {
                    await updateUser(u.id, { name });
                    setOpen(null);
                  }, `Renamed to ${name}.`);
                }}
              >
                <Input
                  name="name"
                  size="sm" wrapperClassName="w-64"
                  defaultValue={u.name}
                  required
                />
                <Button type="submit" variant="accent" size="sm" disabled={pending}>
                  Rename
                </Button>
                <span className="text-tertiary">
                  Changes the name everywhere it has been recorded — the account
                  and its history are the same row.
                </span>
              </form>
            )}

            {isOpen(u.id, "password") && (
              <form
                className="mt-2 flex flex-wrap items-center gap-2 border-t border-secondary pt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const password = String(
                    new FormData(form).get("password") ?? "",
                  );
                  run(async () => {
                    await resetPassword(u.id, password);
                    form.reset();
                    setOpen(null);
                  }, `New password set for ${u.email}. They are signed out everywhere.`);
                }}
              >
                <Input
                  name="password"
                  type="password"
                  size="sm" wrapperClassName="w-64"
                  placeholder="New password (8+ characters)"
                  required
                  minLength={8}
                />
                <Button type="submit" variant="accent" size="sm" disabled={pending}>
                  Set password
                </Button>
                <span className="text-tertiary">
                  Signs them out of every session, including this one if it is you.
                </span>
              </form>
            )}
          </li>
        ))}
      </ul>

      <form
        className="mt-4 space-y-2 border-t border-secondary pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          run(async () => {
            await createUser(data);
            form.reset();
          }, `${String(data.get("email"))} can sign in now.`);
        }}
      >
        <p className="label">Add someone</p>
        <div className="flex flex-wrap gap-2">
          <Input
            name="email"
            type="email"
            size="sm" wrapperClassName="w-64" inputClassName="font-mono"
            placeholder="name@nordsec.com"
            required
          />
          <Input
            name="name"
            size="sm" wrapperClassName="flex-1"
            placeholder="Full name — this is what the audit trail shows"
            required
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <SelectField
            name="role"
            className="w-48"
            defaultValue="retention"
            options={roles.map((r) => ({ value: r.value, label: r.label }))}
          />
          <Input
            name="password"
            type="password"
            size="sm" wrapperClassName="w-64"
            placeholder="Password (8+ characters)"
            required
            minLength={8}
          />
          <Button type="submit" variant="accent" size="sm" disabled={pending}>
            Add
          </Button>
        </div>
      </form>

      {msg && <p className="mt-2 bodyXs text-success">{msg}</p>}
      {error && <p role="alert" className="mt-2 bodyXs text-critical">{error}</p>}
    </section>
  );
}
