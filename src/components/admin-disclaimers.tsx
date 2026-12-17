"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { setDisclaimerActive, upsertDisclaimer } from "@/server/actions/admin";

export function Disclaimers({
  rows,
}: {
  rows: Array<{
    id: string;
    label: string;
    text: string;
    active: boolean;
    versionNo: number;
  }>;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Disclaimer library</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Copy references these by id and can never write legal text. A material
        wording change should get a <em>new</em> id — renders pin to the id, and
        rewriting text under a live id makes earlier approvals describe wording
        that no longer exists.
      </p>

      <ul className="space-y-2">
        {rows.map((d) => (
          <li
            key={d.id}
            className="rounded-sm border border-secondary p-3 bodyXs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{d.id}</span>
              <span className="text-tertiary">v{d.versionNo}</span>
              {!d.active && (
                <Badge appearance="subtle" size="sm">inactive</Badge>
              )}
              <span className="flex-1 font-medium">{d.label}</span>
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    setError(null);
                    try {
                      await setDisclaimerActive(d.id, !d.active);
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  })
                }
              >
                {d.active ? "Retire" : "Reactivate"}
              </Button>
            </div>
            <p className="mt-1.5 text-tertiary">{d.text}</p>
          </li>
        ))}
      </ul>

      <form
        className="mt-4 space-y-2 border-t border-secondary pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          setError(null);
          start(async () => {
            try {
              await upsertDisclaimer(data);
              form.reset();
            } catch (err) {
              setError(errorMessage(err));
            }
          });
        }}
      >
        <p className="label">Add or update</p>
        <div className="flex flex-wrap gap-2">
          <Input
            name="id"
            size="sm" wrapperClassName="w-64" inputClassName="font-mono"
            placeholder="disc-example-v1"
            required
          />
          <Input
            name="label"
            size="sm" wrapperClassName="flex-1"
            placeholder="Short label"
            required
          />
        </div>
        <Textarea
          name="text"
          size="sm"
          placeholder="The exact approved wording, byte for byte."
          required
        />
        <Button type="submit" variant="accent" size="sm" disabled={pending}>
          Save disclaimer
        </Button>
      </form>
      {error && <p role="alert" className="mt-2 bodyXs text-critical">{error}</p>}
    </section>
  );
}
