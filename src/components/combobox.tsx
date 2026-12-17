"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { useEffect, useId, useRef, useState } from "react";
import { filterOptions, highlightIndex, matchRange, stepIndex } from "@/lib/filter-options";

/**
 * A text field with a list of suggested values. Clicking the field or the chevron opens the whole
 * list with the current value highlighted; nothing is cleared and the text stays editable. Typing
 * narrows the list, and a value that is not in the list can still be typed.
 */
export function Combobox({
  id,
  value,
  options,
  onChange,
  disabled,
  placeholder,
  className = "",
  noun = "options",
  optionNote,
}: {
  id: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** What the options are, for the list's count line: "footers", "blocks". */
  noun?: string;
  /** A short tag beside an option, such as where it is missing. */
  optionNote?: (option: string) => string | null;
}) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);

  const listed = filterOptions(options, value, typed);
  const filtering = typed && value.trim() !== "";
  const optionId = (i: number) => `${listId}-${i}`;

  const show = () => {
    if (disabled) return;
    setTyped(false);
    setActive(highlightIndex(options, value));
    setOpen(true);
  };
  const close = () => setOpen(false);
  const pick = (option: string) => {
    onChange(option);
    close();
  };

  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      setActive(stepIndex(active, listed.length, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter" && open && active >= 0 && listed[active] !== undefined) {
      e.preventDefault();
      pick(listed[active]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      close();
    }
  };

  const iconButton =
    "flex h-6 w-6 items-center justify-center rounded-xs text-tertiary hover:bg-tertiary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div ref={root} className="relative">
      <input
        ref={input}
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        className={`input cursor-pointer pr-16 ${open ? "border-accent ring-2 ring-accent-subtle" : ""} ${className}`}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onClick={show}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setActive(-1);
          setOpen(true);
        }}
      />
      <div className="absolute inset-y-0 right-1.5 flex items-center gap-0.5">
        {value && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Clear"
            title="Clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              input.current?.focus();
              setTyped(false);
              setActive(-1);
              setOpen(true);
            }}
            className={iconButton}
          >
            <svg width="12" height="12" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            input.current?.focus();
            if (open) close();
            else show();
          }}
          className={iconButton}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={open ? "rotate-180" : ""}
          >
            <path d="M5 8l5 5 5-5" />
          </svg>
        </button>
      </div>
      <div
        hidden={!open}
        className="absolute z-20 mt-1.5 w-full overflow-hidden rounded-md border border-secondary bg-secondary shadow-lg ring-1 ring-neutral-1000/5"
      >
        <p className="border-b border-secondary bg-primary px-3 py-1.5 bodyXs text-tertiary">
          {filtering ? `${listed.length} of ${options.length} ${noun} match` : `${options.length} ${noun}. Type to filter.`}
        </p>
        <ul id={listId} role="listbox" className="max-h-64 overflow-auto p-1 bodySm">
          {listed.length === 0 && (
            <li className="px-2.5 py-3 text-center bodyXs text-tertiary">
              Nothing matches “{value.trim()}”. You can still use it as typed.
            </li>
          )}
          {listed.map((option, i) => {
            const note = optionNote?.(option);
            const selected = option === value;
            const [from, to] = filtering ? matchRange(option, value) : [-1, -1];
            return (
              <li
                key={option}
                id={optionId(i)}
                role="option"
                aria-selected={selected}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(option)}
                onMouseMove={() => active !== i && setActive(i)}
                className={`flex cursor-pointer items-center gap-2 rounded-sm px-2.5 py-2 ${i === active ? "bg-accent-subtle" : ""} ${selected ? "text-accent" : "text-primary"}`}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {selected && (
                    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 10.5l4 4 8-9" />
                    </svg>
                  )}
                </span>
                <span className={`min-w-0 flex-1 truncate ${selected ? "font-medium" : ""}`} title={option}>
                  {from >= 0 ? (
                    <>
                      {option.slice(0, from)}
                      <mark className="rounded-sm bg-warning-subtle px-0 text-inherit">{option.slice(from, to)}</mark>
                      {option.slice(to)}
                    </>
                  ) : (
                    option
                  )}
                </span>
                {note && (
                  <Badge appearance="subtle" variant="warning" size="sm" className="shrink-0">{note}</Badge>
                )}
              </li>
            );
          })}
        </ul>
        <p className="border-t border-secondary px-3 py-1.5 bodyXs text-tertiary">
          ↑ ↓ to move · Enter to pick · Esc to close
        </p>
      </div>
    </div>
  );
}
