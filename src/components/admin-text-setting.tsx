"use client";

import { Textarea } from "@aurora-reactkit/components/textarea";
import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/error-message";
import { useRouter } from "next/navigation";
import { updateTextSetting } from "@/server/actions/admin";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";

type TextKey = "voiceCharter" | "visualRules" | "footerSnippet" | "publicAssetBaseUrl";

export function TextSetting({
  label,
  note,
  settingKey,
  initial,
  rows = 4,
  placeholder,
}: {
  label: string;
  note: string;
  settingKey: TextKey;
  initial: string;
  rows?: number;
  placeholder?: string;
}) {
  const router = useRouter();
  const { value, setValue, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">{label}</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">{note}</p>
      <Textarea
        size="sm" inputClassName="font-mono"
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          setValue(e.target.value);
          setMsg(null);
        }}
      />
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
              await updateTextSetting(settingKey, value);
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
