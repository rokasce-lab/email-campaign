"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateJsonSetting } from "@/server/actions/admin";
import type { Lexicons, Limits } from "@/server/guardrails/lint";
import { SaveRow, useServerValue } from "@/components/admin-form-kit";

// ---------------------------------------------------------------------------
// Guardrail limits as a form

const LIMIT_GROUPS: Array<{
  group: string;
  fields: Array<{ key: keyof Limits; label: string }>;
}> = [
  {
    group: "Subject line",
    fields: [
      { key: "subjectTarget", label: "Target length (characters)" },
      { key: "subjectMax", label: "Maximum length (characters)" },
    ],
  },
  {
    group: "Pre-header",
    fields: [
      { key: "preheaderMin", label: "Minimum length (characters)" },
      { key: "preheaderMax", label: "Maximum length (characters)" },
    ],
  },
  {
    group: "Email body",
    fields: [
      { key: "bodyWordsMin", label: "Minimum words" },
      { key: "bodyWordsMax", label: "Maximum words" },
    ],
  },
  {
    group: "Bullets",
    fields: [
      { key: "bulletsMax", label: "Maximum bullets" },
      { key: "bulletLeadWordsMax", label: "Bold lead, maximum words" },
    ],
  },
  {
    group: "Call to action",
    fields: [
      { key: "ctaWordsMin", label: "Minimum words" },
      { key: "ctaWordsMax", label: "Maximum words" },
    ],
  },
  {
    group: "Push notification",
    fields: [
      { key: "pushTitleMax", label: "Title, maximum characters" },
      { key: "pushBodyMax", label: "Body, maximum characters" },
    ],
  },
  {
    group: "In-app and visual",
    fields: [
      { key: "miniBodyMax", label: "Slide-up body, maximum characters" },
      { key: "copyOnVisualWordsMax", label: "Copy on visual, maximum words" },
    ],
  },
];

export function LimitsForm({ initial }: { initial: Limits }) {
  const router = useRouter();
  const { value, setValue, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Guardrail limits</h2>
      <p className="mb-4 mt-1 bodyXs text-tertiary">
        Lengths the linter enforces on every save. A save over a maximum is blocked;
        under a minimum is a warning. Changes apply to the next save, not to copy
        already written.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {LIMIT_GROUPS.map((g) => (
          <fieldset key={g.group} className="rounded-sm border border-secondary p-3">
            <legend className="px-1 bodyXsMedium">{g.group}</legend>
            <div className="space-y-2">
              {g.fields.map((f) => (
                <label key={f.key} className="flex items-center justify-between gap-2 bodyXs">
                  <span className="text-tertiary">{f.label}</span>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    size="sm" wrapperClassName="w-20" inputClassName="text-right"
                    value={value[f.key]}
                    onChange={(e) => {
                      setMsg(null);
                      setValue({ ...value, [f.key]: Math.max(0, Math.floor(Number(e.target.value) || 0)) });
                    }}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <SaveRow
        pending={pending}
        dirty={dirty}
        message={msg}
        error={error}
        onSave={() =>
          start(async () => {
            setMsg(null);
            setError(null);
            const result = await updateJsonSetting("limits", JSON.stringify(value));
            if (result.ok) {
              adopt();
              setMsg("Saved.");
              router.refresh();
            } else setError(result.error);
          })
        }
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Word lists as chips

function TagList({
  values,
  onChange,
  placeholder,
  tone = "neutral",
}: {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  tone?: "neutral" | "fail" | "warn";
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => !values.some((v) => v.toLowerCase() === s.toLowerCase()));
    if (parts.length > 0) onChange([...values, ...parts]);
    setDraft("");
  };
  const chip =
    tone === "fail"
      ? "bg-critical-subtle text-critical"
      : tone === "warn"
        ? "bg-warning-subtle text-warning"
        : "bg-tertiary text-primary";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {values.length === 0 && (
          <span className="bodyXs text-tertiary">Nothing listed.</span>
        )}
        {values.map((v) => (
          <span key={v} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 bodyXs ${chip}`}>
            {v}
            <button
              type="button"
              aria-label={`Remove ${v}`}
              className="opacity-60 hover:opacity-100"
              onClick={() => onChange(values.filter((x) => x !== v))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          size="sm" wrapperClassName="flex-1" inputClassName="bodyXs"
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={!draft.trim()} onClick={add}>
          Add
        </Button>
      </div>
    </div>
  );
}

export function LexiconsForm({ initial }: { initial: Lexicons }) {
  const router = useRouter();
  const { value, setValue, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Words and claims</h2>
      <p className="mb-4 mt-1 bodyXs text-tertiary">
        Matched case-insensitively against every field of every save.
      </p>
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <p className="label">Banned claims — block the save</p>
          <p className="mb-2 bodyXs text-tertiary">
            Unapprovable claims and disparagement.
          </p>
          <TagList
            tone="fail"
            values={value.banned}
            placeholder="100% secure"
            onChange={(banned) => {
              setMsg(null);
              setValue({ ...value, banned });
            }}
          />
        </div>
        <div>
          <p className="label">Spam patterns — warn</p>
          <p className="mb-2 bodyXs text-tertiary">
            Deliverability triggers the copywriter should see but may keep.
          </p>
          <TagList
            tone="warn"
            values={value.warn}
            placeholder="act now"
            onChange={(warn) => {
              setMsg(null);
              setValue({ ...value, warn });
            }}
          />
        </div>
      </div>
      <SaveRow
        pending={pending}
        dirty={dirty}
        message={msg}
        error={error}
        onSave={() =>
          start(async () => {
            setMsg(null);
            setError(null);
            const result = await updateJsonSetting("lexicons", JSON.stringify(value));
            if (result.ok) {
              adopt();
              setMsg("Saved.");
              router.refresh();
            } else setError(result.error);
          })
        }
      />
    </section>
  );
}

export function AllowlistForm({ initial }: { initial: string[] }) {
  const router = useRouter();
  const { value, setValue, dirty, adopt } = useServerValue(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Numbers that need no fact</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Every other number in copy must appear on the brief&rsquo;s fact sheet.
        Version numbers, years and the like go here.
      </p>
      <TagList
        values={value}
        placeholder="24/7"
        onChange={(next) => {
          setMsg(null);
          setValue(next);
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
            const result = await updateJsonSetting("tokenAllowlist", JSON.stringify(value));
            if (result.ok) {
              adopt();
              setMsg("Saved.");
              router.refresh();
            } else setError(result.error);
          })
        }
      />
    </section>
  );
}
