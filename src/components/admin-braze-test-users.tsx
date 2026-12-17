"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import type { BrazeTestUser } from "@/lib/braze-test-users";
import { updateBrazeTestUsers } from "@/server/actions/admin";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";

const blank: BrazeTestUser = { label: "", externalId: "", email: "" };

export function BrazeTestUsersSetting({ initial }: { initial: BrazeTestUser[] }) {
  const router = useRouter();
  const { value: rows, setValue: setRows, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const change = (i: number, patch: Partial<BrazeTestUser>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setMsg(null);
  };

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Test inboxes</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        The only inboxes the inbox test on the Output step may send to. Add inboxes the team owns, never a customer&apos;s.
        Each one is a user in Braze. Before every test the app checks that the external ID has this email in Braze, and
        sends nothing if it does not.
      </p>
      {rows.length > 0 && (
        <div className="space-y-2">
          <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 bodyXs text-tertiary md:grid">
            <span>Name</span>
            <span>Braze external ID</span>
            <span>Email</span>
            <span className="w-28" />
          </div>
          {rows.map((r, i) => (
            <div key={i} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
              <Input
                size="sm"
                aria-label="Inbox name"
                placeholder="Gmail 1"
                value={r.label}
                onChange={(e) => change(i, { label: e.target.value })}
              />
              <Input
                size="sm" inputClassName="font-mono bodyXs"
                aria-label="Braze external ID"
                value={r.externalId}
                onChange={(e) => change(i, { externalId: e.target.value })}
              />
              <Input
                size="sm"
                aria-label="Inbox email"
                value={r.email}
                onChange={(e) => change(i, { email: e.target.value })}
              />
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm" className="w-28"
                onClick={() => {
                  setRows(rows.filter((_, j) => j !== i));
                  setMsg(null);
                }}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
      <Button type="button" variant="accent" appearance="outline" size="sm" className="mt-3" onClick={() => setRows([...rows, blank])}>
        Add a test inbox
      </Button>
      <SaveRow
        pending={pending}
        dirty={dirty}
        message={msg}
        error={error}
        onSave={() =>
          start(async () => {
            setMsg(null);
            setError(null);
            try {
              const out = await updateBrazeTestUsers(rows);
              if (!out.ok) return setError(out.error);
              adopt();
              setMsg("Saved.");
              router.refresh();
            } catch (e) {
              setError(errorMessage(e));
            }
          })
        }
      />
    </section>
  );
}
