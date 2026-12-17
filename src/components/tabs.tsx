"use client";

import { useEffect, useState } from "react";
import { Badge } from "@aurora-reactkit/components/badge";
import { Tabs as AuroraTabs, TabsContent, TabsList, TabsTrigger } from "@aurora-reactkit/components/tabs";

export type Tab = {
  id: string;
  label: string;
  /** A count beside the label; hidden when it is 0 or absent. */
  badge?: number;
  /** Red for something blocking, amber for something waiting on a person. */
  badgeTone?: "fail" | "warn" | "muted";
  content: React.ReactNode;
};

/** Radix takes this and Aurora passes it on, but leaves it out of its prop types. */
const KEEP_MOUNTED = { forceMount: true };

const BADGE_TONE = { fail: "critical", warn: "warning", muted: "neutral" } as const;

/**
 * Tabs over panels that stay mounted, so a half-written comment or an unsaved
 * setting survives a look at another tab. The strip is Aurora's.
 *
 * The panels are whatever cards the caller passes. `syncHash` keeps the open
 * tab in the URL so a link can point at it; `active` lets the owner open a tab
 * itself (the copy editor jumps to Comments from a field).
 */
export function Tabs({
  label,
  tabs,
  dense = false,
  syncHash = false,
  active: controlled,
  onActiveChange,
}: {
  /** What the tabs divide; read to screen readers, not shown. */
  label: string;
  tabs: Tab[];
  /** Less air between the strip and the panel, for tabs inside a column. */
  dense?: boolean;
  /** Open the tab named by `#id` on load and keep the hash in step. */
  syncHash?: boolean;
  active?: string;
  onActiveChange?: (id: string) => void;
}) {
  const [own, setOwn] = useState(tabs[0]?.id);
  const active = controlled ?? own;
  const setActive = (id: string) => {
    setOwn(id);
    onActiveChange?.(id);
  };
  const current = tabs.some((t) => t.id === active) ? active : tabs[0]?.id;

  useEffect(() => {
    if (!syncHash) return;
    const fromHash = () => {
      const id = window.location.hash.slice(1);
      if (tabs.some((t) => t.id === id)) setActive(id);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
    // The tab ids are fixed for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncHash]);

  const open = (id: string) => {
    setActive(id);
    if (syncHash) window.history.replaceState(null, "", `#${id}`);
  };

  return (
    <AuroraTabs value={current} onChange={open} className="gap-0">
      <TabsList
        aria-label={label}
        className="overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--border-secondary)]"
      >
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id} className="shrink-0 whitespace-nowrap focus-visible:ring-inset focus-visible:ring-offset-0">
            <span className="flex items-center gap-1.5">
              {tab.label}
              {tab.badge ? (
                <Badge appearance="subtle" variant={BADGE_TONE[tab.badgeTone ?? "muted"]} size="sm" className="tabular-nums">
                  {tab.badge}
                </Badge>
              ) : null}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent
          key={tab.id}
          value={tab.id}
          {...KEEP_MOUNTED}
          className={`data-[state=inactive]:hidden ${dense ? "mt-3 space-y-4" : "mt-6 space-y-6"}`}
        >
          {tab.content}
        </TabsContent>
      ))}
    </AuroraTabs>
  );
}
