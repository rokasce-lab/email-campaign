"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { updateTeamIconUrl } from "@/server/actions/admin";
import { EMAIL_ICONS, type EmailIcon } from "@/lib/email-icons";

function IconUrlRow({ icon, saved }: { icon: EmailIcon; saved: string }) {
  const router = useRouter();
  const [url, setUrl] = useState(saved);
  const [pending, start] = useTransition();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = url.trim() !== saved;

  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={icon.src} alt="" width={28} height={28} />
      <span className="w-44 shrink-0 bodyXs">{icon.label}</span>
      <Input
        size="sm" wrapperClassName="min-w-0 flex-1" inputClassName="bodyXs"
        value={url}
        placeholder="Braze image URL, if it is already in the media library"
        aria-label={`Braze URL for ${icon.label}`}
        onChange={(e) => {
          setUrl(e.target.value);
          setNote(null);
        }}
      />
      <Button loading={pending} startLoader
        type="button"
        variant="neutral" appearance="outline" size="sm"
        disabled={pending || !dirty}
        onClick={() =>
          start(async () => {
            try {
              const out = await updateTeamIconUrl(icon.id, url);
              if (!out.ok) return setNote({ ok: false, text: out.error });
              setNote({ ok: true, text: url.trim() ? "Saved." : "Cleared." });
              router.refresh();
            } catch (e) {
              setNote({ ok: false, text: errorMessage(e) });
            }
          })
        }
      >
        {pending ? "Checking…" : "Save"}
      </Button>
      {note && (
        <p className={`w-full bodyXs ${note.ok ? "text-success" : "text-critical"}`}>{note.text}</p>
      )}
    </li>
  );
}

/** The team's icons that already sit in the Braze media library, so a picked icon is not uploaded again. */
export function TeamIconUrlsSetting({ initial }: { initial: Partial<Record<string, string>> }) {
  const inBraze = EMAIL_ICONS.filter((i) => initial[i.id]).length;
  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Team icons in Braze</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Paste the media library address of an icon that is already in Braze. An icon picked or suggested from then on
        points there, and the Braze upload leaves it where it is. The address is fetched once to check it is an image.{" "}
        {inBraze} of {EMAIL_ICONS.length} have an address.
      </p>
      <ul className="divide-y divide-secondary">
        {EMAIL_ICONS.map((icon) => (
          <IconUrlRow key={icon.id} icon={icon} saved={initial[icon.id] ?? ""} />
        ))}
      </ul>
    </section>
  );
}
