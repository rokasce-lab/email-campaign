"use client";

import { Chip } from "@aurora-reactkit/components/chip";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import Link from "next/link";
import { errorMessage } from "@/lib/error-message";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { Modal } from "@/components/dialog";
import { createCampaign } from "@/server/actions/campaigns";
import { STATE_LABELS, STEPS, type CampaignState } from "@/server/workflow/states";

export type CampaignRow = {
  id: string;
  name: string;
  status: CampaignState;
  paused: boolean;
  quarterTag: string | null;
  workstream: string;
  owner: string;
};

const FILTERS = [
  { key: "all", label: "All", match: () => true },
  ...[...STEPS, "DONE" as const].map((state) => ({
    key: state,
    label: STATE_LABELS[state],
    match: (r: CampaignRow) => !r.paused && r.status === state,
  })),
  {
    key: "parked",
    label: "Paused or cancelled",
    match: (r: CampaignRow) => r.paused || r.status === "CANCELLED",
  },
];

export function CampaignList({
  rows,
  workstreams,
  canCreate,
}: {
  rows: CampaignRow[];
  workstreams: Array<{ id: string; name: string }>;
  canCreate: boolean;
}) {
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState(false);

  const counts = useMemo(
    () =>
      Object.fromEntries(
        FILTERS.map((f) => [f.key, rows.filter((r) => f.match(r)).length]),
      ),
    [rows],
  );
  const active = FILTERS.find((f) => f.key === filter) ?? FILTERS[0];
  const visible = rows.filter((r) => active.match(r));

  return (
    <>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by step">
          {FILTERS.filter((f) => f.key === "all" || counts[f.key] > 0).map((f) => (
            <Chip
              key={f.key}
              selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              aria-label={`${f.label}, ${counts[f.key]} campaign${counts[f.key] === 1 ? "" : "s"}`}
            >
              {f.label} <span className="tabular-nums opacity-70">{counts[f.key]}</span>
            </Chip>
          ))}
        </div>
        {canCreate && (
          <Button type="button" variant="accent" size="sm" onClick={() => setOpen(true)}>
            New campaign
          </Button>
        )}
      </div>

      <div className="card mt-4 divide-y divide-secondary">
        {rows.length === 0 && (
          <div className="p-8 text-center">
            <p className="bodySmMedium">No campaigns yet</p>
            <p className="mt-1 bodySm text-tertiary">
              A campaign starts with its details, the first of five steps.
            </p>
            {canCreate ? (
              <Button type="button" variant="accent" size="sm" className="mt-4" onClick={() => setOpen(true)}>
                Create the first campaign
              </Button>
            ) : (
              <p className="mt-3 bodyXs text-tertiary">
                Retention creates campaigns; you will see them here.
              </p>
            )}
          </div>
        )}
        {rows.length > 0 && visible.length === 0 && (
          <p className="p-6 bodySm text-tertiary">
            Nothing at this stage.
          </p>
        )}
        {visible.map((c) => (
          <Link
            key={c.id}
            href={`/campaigns/${c.id}/details`}
            className="flex items-center gap-4 p-4 hover:bg-primary"
          >
            <div className="flex-1">
              <p className="bodySmMedium">{c.name}</p>
              <p className="bodyXs text-tertiary">
                {c.workstream}
                {c.quarterTag ? ` · ${c.quarterTag}` : ""} · owner {c.owner}
              </p>
            </div>
            <StatusBadge status={c.status} paused={c.paused} />
          </Link>
        ))}
      </div>

      {open && (
        <CreateCampaignDialog workstreams={workstreams} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function CreateCampaignDialog({
  workstreams,
  onClose,
}: {
  workstreams: Array<{ id: string; name: string }>;
  onClose: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      open
      onClose={onClose}
      title="New campaign"
      description="You can change everything except the product later. Campaign details open next."
      // Like Cancel, closing waits for a create in flight.
      dismissible={!pending}
    >
      <form
        ref={formRef}
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setError(null);
          start(async () => {
            try {
              const result = await createCampaign(data);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              router.push(`/campaigns/${result.id}/details`);
            } catch (err) {
              setError(errorMessage(err));
            }
          });
        }}
      >
        <div className="space-y-1">
          <label className="label" htmlFor="new-name">Campaign name</label>
          <Input
            id="new-name"
            name="name"
            required
            autoFocus
            size="sm"
            placeholder="26Q3 August Early Renewal"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="label" htmlFor="new-ws">Product</label>
            <SelectField
              id="new-ws"
              name="workstreamId"
              defaultValue={workstreams[0]?.id}
              options={workstreams.map((w) => ({ value: w.id, label: w.name }))}
            />
          </div>
          <div className="space-y-1">
            <label className="label" htmlFor="new-quarter">Quarter (optional)</label>
            <Input id="new-quarter" name="quarterTag" size="sm" placeholder="26Q3" />
          </div>
        </div>
        {error && <p role="alert" className="bodySm text-critical">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button loading={pending} startLoader type="submit" variant="accent" size="sm" disabled={pending}>
            {pending ? "Creating…" : "Create and open the details"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
