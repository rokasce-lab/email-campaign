"use client";

import { Alert } from "@aurora-reactkit/components/alert";
import { cx } from "@aurora-reactkit/components/utils/cx";

/**
 * A message inside a card or a form: Aurora's Alert, tightened to sit among
 * fields. It is announced only when given a `role`; most are there on load.
 * `children` land in a paragraph, so they must be inline.
 */
export function Note({
  tone,
  role,
  className,
  children,
}: {
  tone: "accent" | "success" | "warning" | "critical";
  role?: "alert" | "status";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Alert
      variant={tone}
      // Alert defaults to a live region; undefined would fall back to it.
      role={role ?? ("note" as "status")}
      className={cx("[&_svg:not([class*='size-'])]:size-4 [&>div:first-child]:gap-x-2 [&>div:first-child]:px-3 [&>div:first-child]:py-2", className)}
      description={children}
    />
  );
}
