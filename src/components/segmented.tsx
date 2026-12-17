"use client";

/**
 * A choice between a few views of the same thing, all options visible. The
 * pressed one is the view on screen, so the control never has to be read as
 * "is this the state or the action?".
 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  /** What is being chosen; read to screen readers, not shown. */
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex rounded-sm border border-secondary bg-secondary p-0.5 ${className}`}
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(option.value)}
            className={`rounded-xs px-2.5 py-1 bodyXsMedium transition-colors ${
              on
                ? "bg-inverse text-primary-on-color"
                : "text-tertiary hover:bg-tertiary hover:text-primary"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
