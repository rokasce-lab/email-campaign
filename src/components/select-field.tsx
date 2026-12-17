"use client";

import { useEffect, useRef, useState } from "react";
import { Select } from "@aurora-reactkit/components/select";
import { cx } from "@aurora-reactkit/components/utils/cx";

export type SelectOption = { value: string; label: React.ReactNode; disabled?: boolean };

/** Aurora's Select throws on an empty value, and "None" and "Default" are empty values here. */
const EMPTY = "__empty__";
const encode = (value: string) => value || EMPTY;
const decode = (value: string) => (value === EMPTY ? "" : value);

/**
 * Aurora's Select over plain string values. It accepts an empty value, and
 * `name` puts the pick in the form's data, which Aurora's own does not.
 * Leave `value` out and it keeps its own, starting at `defaultValue` and going
 * back there when the form resets, as a native select does.
 */
export function SelectField({
  options,
  value,
  defaultValue = "",
  onChange,
  name,
  className,
  ...rest
}: {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  className?: string;
  id?: string;
  title?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own;
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = field.current?.form;
    if (!form) return;
    const reset = () => setOwn(defaultValue);
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [defaultValue]);
  const labels = new Map(options.map((o) => [encode(o.value), o.label]));
  return (
    <>
      <Select
        size="sm"
        className={cx("h-[39px] w-full shrink disabled:text-tertiary", className)}
        items={options.map((o) => ({ value: encode(o.value), disabled: o.disabled }))}
        value={encode(current)}
        onChange={(item) => {
          const next = decode(item.value);
          setOwn(next);
          onChange?.(next);
        }}
        {...rest}
      >
        {(item) => <span className="bodySm">{labels.get(item.value)}</span>}
      </Select>
      {name && <input ref={field} type="hidden" name={name} value={current} />}
    </>
  );
}
