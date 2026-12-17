"use client";

import { useEffect, useState } from "react";
import { gapText, type Gap } from "@/lib/spec/rules";

const STORE = "cf.gapList.collapsed";

/** The "Still to fill" list in a form's sticky bar. Collapsing it is remembered per browser. */
export function GapList({ gaps, onPick }: { gaps: Gap[]; onPick: (path: string) => void }) {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(STORE) === "1");
    } catch {
      // No storage: the list starts open.
    }
  }, []);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(STORE, next ? "1" : "0");
    } catch {
      // Not remembered, still toggled.
    }
  };

  if (gaps.length === 0) return <p className="bodyXs text-success">Every mandatory field is filled.</p>;

  return (
    <div>
      <div className="flex items-center gap-2">
        <p className="bodyXsMedium">Still to fill ({gaps.length})</p>
        <button
          type="button"
          className="bodyXs text-tertiary hover:underline"
          aria-expanded={!collapsed}
          aria-controls="gap-list"
          onClick={toggle}
        >
          {collapsed ? "Show" : "Hide"}
        </button>
      </div>
      {!collapsed && (
        <ul id="gap-list" className="mt-1 max-h-24 space-y-0.5 overflow-y-auto bodyXs">
          {gaps.map((g, i) => (
            <li key={`${g.path}-${i}`}>
              <button
                type="button"
                className="text-left text-warning hover:underline"
                onClick={() => onPick(g.path)}
              >
                {gapText(g)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
