"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useMemo, useState } from "react";
import { EMAIL_ICONS, type EmailIcon } from "@/lib/email-icons";
import { Modal } from "@/components/dialog";

/** The team's icon set as a searchable grid; picking one closes it. */
export function IconPicker({
  open,
  onClose,
  onPick,
  pickedId,
  bullet,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (icon: EmailIcon) => void;
  pickedId: string | null;
  /** The bullet the icon goes beside, when the copy has it. */
  bullet: string | null;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return EMAIL_ICONS.filter((i) => words.every((w) => i.label.toLowerCase().includes(w) || i.id.includes(w)));
  }, [query]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Pick an icon"
      description={bullet ? `For the bullet "${bullet}".` : "From the team's icon set. It shows at 42px beside the bullet."}
      size="wide"
    >
      <Input
        size="sm" wrapperClassName="mt-4"
        type="search"
        placeholder="Search, e.g. shield, payment, meshnet"
        aria-label="Search icons"
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="mt-4 grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5 md:grid-cols-6">
        {shown.map((icon) => {
          const on = icon.id === pickedId;
          return (
            <li key={icon.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onPick(icon)}
                className={`flex w-full flex-col items-center gap-1 rounded-sm border p-2 text-center bodyXs ${
                  on
                    ? "border-accent bg-accent-subtle font-medium text-accent"
                    : "border-secondary bg-secondary hover:bg-primary"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={icon.src} alt="" width={42} height={42} />
                <span className="">{icon.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="mt-4 bodySm text-tertiary">No icon matches "{query}".</p>}
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
