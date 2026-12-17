"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { updateShellBlocksOff } from "@/server/actions/admin";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";

export function ShellBlocksSetting({ blocks, initialOff }: { blocks: string[]; initialOff: string[] }) {
  const router = useRouter();
  const { value: off, setValue: setOff, dirty, adopt } = useServerValue(initialOff);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Content blocks in the email shell</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Blocks every email includes because the real Braze export does. Braze refuses an email that names a block the
        workspace lacks, so switch one off if a workspace does not have it. Applies to emails assembled from now on.
      </p>
      <ul className="space-y-1.5">
        {blocks.map((name) => (
          <li key={name}>
            <Checkbox
              checked={!off.includes(name)}
              onChange={(on) => {
                setOff(on ? off.filter((n) => n !== name) : [...off, name]);
                setMsg(null);
              }}
              label={<span className="font-mono bodyXs">{name}</span>}
            />
          </li>
        ))}
      </ul>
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
              const out = await updateShellBlocksOff(off);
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
