"use client";

import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import type { CampaignDetails } from "@/lib/spec/schema";
import { linkKeysOf } from "@/lib/spec/links";
import { NeedTag, fieldId } from "@/components/spec-fields";

type Rows = CampaignDetails["links"];

/**
 * Step 1's Links: words the copy may link, such as the terms, each with its
 * address. Each row says how the copy writes it, `[label](key)`, so a person
 * editing the copy can add or move a link by hand.
 */
export function LinksField({
  rows,
  onChange,
  disabled,
  invalid,
}: {
  rows: Rows;
  onChange: (rows: Rows) => void;
  disabled: boolean;
  invalid: boolean;
}) {
  const keys = linkKeysOf(rows);
  const patch = (i: number, row: Partial<Rows[number]>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...row } : r)));
  return (
    <div className={`space-y-2 ${invalid ? "border-l-4 border-l-warning pl-2" : ""}`} id={fieldId("links")}>
      <p className="label">
        Links
        <NeedTag need="Not mandatory" />
      </p>
      <p className="bodyXs text-tertiary">
        Each link here goes into every email once, as linked words in the text, such as Terms and Conditions. To choose
        the sentence, write it in Other elements to mention. Push and in-app messages show the words only, if at all.
        Copy written before a link was added gets it only when it is rewritten.
      </p>
      {rows.map((row, i) => (
        <div key={i} className="space-y-1">
          <div className="grid gap-2 md:grid-cols-[1fr_2fr_auto]">
            <Input
              size="sm"
              aria-label={`Link ${i + 1} words`}
              placeholder="Terms and Conditions"
              value={row.label}
              disabled={disabled}
              onChange={(e) => patch(i, { label: e.target.value })}
            />
            <Input
              size="sm"
              aria-label={`Link ${i + 1} address`}
              placeholder="https://"
              value={row.url}
              disabled={disabled}
              onChange={(e) => patch(i, { url: e.target.value })}
            />
            <Button
              type="button"
              variant="neutral" appearance="outline" size="sm"
              disabled={disabled}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </div>
          {row.label.trim() && (
            <p className="bodyXs text-tertiary">
              In the copy: <code>[{row.label.trim()}]({keys[i]})</code>
            </p>
          )}
        </div>
      ))}
      <Button
        type="button"
        variant="accent" appearance="outline" size="sm"
        disabled={disabled}
        onClick={() => onChange([...rows, { label: "", url: "" }])}
      >
        Add link
      </Button>
    </div>
  );
}
