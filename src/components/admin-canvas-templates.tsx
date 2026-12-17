"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import type { CanvasTemplate } from "@/lib/canvas-templates";
import { updateCanvasTemplates } from "@/server/actions/admin";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";

const blank: CanvasTemplate = { name: "", uat: "", production: "" };

export function CanvasTemplatesSetting({ initial }: { initial: CanvasTemplate[] }) {
  const router = useRouter();
  const { value: rows, setValue: setRows, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const change = (i: number, patch: Partial<CanvasTemplate>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setMsg(null);
  };

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Canvas templates</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        The template types offered on the Output step. Picking one copies its template Canvas as a draft named after the
        campaign. UAT and production are separate workspaces, so each has its own Canvas id; leave one empty if the
        template exists only in the other. Copying also needs <code className="font-mono">BRAZE_CANVAS_DUPLICATE</code> on.
      </p>
      {rows.length > 0 && (
        <div className="space-y-2">
          <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 bodyXs text-tertiary md:grid">
            <span>Template type</span>
            <span>UAT Canvas id</span>
            <span>Production Canvas id</span>
            <span className="w-28" />
          </div>
          {rows.map((r, i) => (
            <div key={i} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
              <Input
                size="sm"
                aria-label="Template type"
                placeholder="Retention"
                value={r.name}
                onChange={(e) => change(i, { name: e.target.value })}
              />
              <Input
                size="sm" inputClassName="font-mono bodyXs"
                aria-label="UAT Canvas id"
                value={r.uat}
                onChange={(e) => change(i, { uat: e.target.value })}
              />
              <Input
                size="sm" inputClassName="font-mono bodyXs"
                aria-label="Production Canvas id"
                value={r.production}
                onChange={(e) => change(i, { production: e.target.value })}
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
        Add a template type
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
              const out = await updateCanvasTemplates(rows);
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
