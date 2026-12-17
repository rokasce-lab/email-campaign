"use client";

import { Chip } from "@aurora-reactkit/components/chip";
import { Note } from "@/components/note";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Input } from "@aurora-reactkit/components/input";
import { Combobox } from "@/components/combobox";
import { blockStatus, type BlockList } from "@/lib/braze-blocks";
import { optionLabel } from "@/lib/spec/labels";

export const fieldId = (path: string): string => `spec-${path.replace(/\./g, "-")}`;

/**
 * Scrolls to a field and puts the cursor in it, for a click on a "Still to fill" line. A
 * group of buttons (a fieldset) hands focus to its "describe it" box when open, else its first button.
 */
export function focusField(path: string): void {
  const el = document.getElementById(fieldId(path));
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  const target =
    el instanceof HTMLFieldSetElement
      ? (document.getElementById(`${el.id}-other`) ?? el.querySelector<HTMLElement>("input, textarea, select, button"))
      : el;
  target?.focus({ preventScroll: true });
}

const warnBorder = "border-l-4 border-l-warning";

/** The mind map marks each field Mandatory, Not mandatory or OPTIONAL; the form says the same. */
export type Need = "Mandatory" | "Not mandatory" | "Optional";

export const NeedTag = ({ need }: { need?: Need }) =>
  need ? (
    <span
      className={`ml-1.5 bodyXs font-normal ${need === "Mandatory" ? "text-warning" : "text-tertiary"}`}
    >
      ({need})
    </span>
  ) : null;

const needOf = (required: boolean | undefined, optional: Need | undefined): Need | undefined =>
  required ? "Mandatory" : optional;

export function TextField({
  path,
  label,
  value,
  onChange,
  disabled,
  required,
  optional,
  invalid,
  hint,
  placeholder,
  rows,
  mono,
}: {
  path: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  required?: boolean;
  optional?: Exclude<Need, "Mandatory">;
  invalid?: boolean;
  hint?: string;
  placeholder?: string;
  rows?: number;
  mono?: boolean;
}) {
  const font = mono ? "font-mono" : "";
  const warn = invalid ? warnBorder : "";
  const shared = {
    id: fieldId(path),
    disabled,
    value,
    placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(e.target.value),
  };
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={shared.id}>
        {label}
        <NeedTag need={needOf(required, optional)} />
      </label>
      {rows ? (
        <Textarea size="sm" wrapperClassName={warn} inputClassName={font} {...shared} />
      ) : (
        <Input size="sm" wrapperClassName={warn} inputClassName={font} {...shared} />
      )}
      {hint && <p className="bodyXs text-tertiary">{hint}</p>}
    </div>
  );
}

const STATUS_TONE = {
  ok: "text-success",
  warn: "text-tertiary",
  muted: "text-tertiary",
} as const;

/**
 * A Braze content block's name. With a workspace connected, typing suggests the
 * workspace's real names that contain what was typed, so a long production list
 * is searched rather than scrolled. A name the workspace lacks (a production
 * block while connected to UAT) can still be typed; the line under the field
 * says so. Without a workspace it is a plain text field.
 */
export function BlockField({
  blocks,
  suggest,
  ...field
}: Omit<Parameters<typeof TextField>[0], "mono" | "rows"> & {
  blocks: BlockList;
  /** Names to offer instead of the whole workspace, such as the team's approved footers. */
  suggest?: string[];
}) {
  const names = suggest?.length ? suggest : blocks && "names" in blocks ? blocks.names : null;
  const status = blockStatus(field.value, blocks);
  const statusLine = status && (
    <p aria-live="polite" className={`bodyXs ${STATUS_TONE[status.tone]}`}>
      {status.message}
    </p>
  );

  if (!names) {
    return (
      <div className="space-y-1">
        <TextField {...field} mono />
        {statusLine}
      </div>
    );
  }

  const id = fieldId(field.path);
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={id}>
        {field.label}
        <NeedTag need={needOf(field.required, field.optional)} />
      </label>
      <Combobox
        id={id}
        className={field.invalid ? warnBorder : ""}
        noun={suggest?.length ? "suggested names" : "blocks"}
        disabled={field.disabled}
        value={field.value}
        options={names}
        placeholder={
          suggest?.length
            ? `Pick one of ${names.length}`
            : (field.placeholder ?? `Type to search ${names.length} blocks`)
        }
        optionNote={(name) => {
          const note = blockStatus(name, blocks);
          return note?.tone === "warn" ? `Not in ${blocks && "workspace" in blocks ? blocks.workspace : "Braze"}` : null;
        }}
        onChange={field.onChange}
      />
      {field.hint && <p className="bodyXs text-tertiary">{field.hint}</p>}
      {statusLine}
    </div>
  );
}

/**
 * One pick from a list of option values, with an "Other" that asks for text.
 * The values come from the schema's option lists and the words from
 * `OPTION_LABELS`, so a field here never carries its own copy of either.
 * Pass `other` to offer Other; leave it out for a closed list.
 */
export function ChoiceField<T extends string>({
  path,
  label,
  options,
  choice,
  other,
  onChange,
  disabled,
  required,
  optional,
  invalid,
  otherLabel = "Describe",
  note,
  hints,
  labels,
  unavailable,
}: {
  path: string;
  label: string;
  options: readonly T[];
  choice: T | "" | "other";
  other?: string;
  onChange: (next: { choice: T | "" | "other"; other: string }) => void;
  disabled: boolean;
  required?: boolean;
  optional?: Exclude<Need, "Mandatory">;
  invalid?: boolean;
  otherLabel?: string;
  note?: string;
  /** A line per option saying what it means, shown under the buttons with the picked one marked. */
  hints?: Partial<Record<string, string>>;
  /** Labels for options that are not in the shared option list. */
  labels?: Partial<Record<string, string>>;
  /** Options shown but not offered, each with why. One already picked stays pressed, so the gap can name it. */
  unavailable?: Partial<Record<string, string>>;
}) {
  const labelOf = (value: string) => labels?.[value] ?? optionLabel(value);
  const offered: Array<T | "other"> = other === undefined ? [...options] : [...options, "other"];
  const otherId = `${fieldId(path)}-other`;
  const pick = (value: T | "other") =>
    onChange({ choice: !required && value === choice ? "" : value, other: other ?? "" });

  return (
    <fieldset
      id={fieldId(path)}
      className={`space-y-2 ${invalid ? `pl-3 ${warnBorder}` : ""}`}
    >
      <legend className="label mb-1">
        {label}
        <NeedTag need={needOf(required, optional)} />
      </legend>
      <div className="flex flex-wrap gap-2">
        {offered.map((value) => {
          const on = value === choice;
          const why = unavailable?.[value];
          return (
            <Chip
              key={value}
              selected={on}
              disabled={disabled || (!!why && !on)}
              title={why}
              onClick={() => pick(value)}
              // Aurora greys out a locked pick; people still need to see which one it was.
              className={on ? "border-accent bg-accent-subtle text-accent" : undefined}
            >
              {labelOf(value)}
            </Chip>
          );
        })}
      </div>
      {hints && (
        <ul className="space-y-0.5 bodyXs text-tertiary">
          {offered.map((value) =>
            hints[value] ? (
              <li key={value} className={value === choice ? "font-medium text-primary" : ""}>
                {labelOf(value)}: {unavailable?.[value] ?? hints[value]}
              </li>
            ) : null,
          )}
        </ul>
      )}
      {choice === "other" && other !== undefined && (
        <div className="space-y-1">
          <label className="bodyXs text-tertiary" htmlFor={otherId}>
            {otherLabel}
          </label>
          <Input
            id={otherId}
            size="sm" wrapperClassName="max-w-md"
            disabled={disabled}
            value={other}
            onChange={(e) => onChange({ choice, other: e.target.value })}
          />
        </div>
      )}
      {note && (
        <Note tone="accent">{note}</Note>
      )}
    </fieldset>
  );
}
