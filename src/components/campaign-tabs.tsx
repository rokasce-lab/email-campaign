"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { hasUnsavedForms } from "@/lib/unsaved-forms";
import { useConfirm } from "@/components/dialog";

/**
 * The campaign's tab strip, which is also its progress: each step's tab shows
 * a tick once the campaign is past it and a filled number while it is there, so
 * the five steps are drawn once instead of as a stepper above a row of tabs.
 * A client component only so it can read the path and mark the open tab; the
 * layout that renders it is a server component and cannot know which page shows.
 */
export function CampaignTabs({
  campaignId,
  tabs,
  currentStep,
  missing,
}: {
  campaignId: string;
  tabs: Array<{ slug: string; label: string; step?: number }>;
  /** Index of the step the campaign is at; past the last when done, null when cancelled. */
  currentStep: number | null;
  /** Mandatory fields still empty on the Campaign details and the Visuals tabs. */
  missing: { details: number; visuals: number };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const confirm = useConfirm();

  return (
    <nav aria-label="Campaign sections" className="mt-6 flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--border-secondary)]">
      {tabs.map((tab) => {
        const href = `/campaigns/${campaignId}/${tab.slug}`;
        const active = pathname === href || pathname.startsWith(`${href}/`);
        const step = tab.slug === "visuals" ? "visuals" : tab.slug === "brief" || tab.slug === "details" ? "details" : null;
        const toFill = step ? missing[step] : 0;
        return (
          <Link
            key={tab.slug}
            href={href}
            aria-current={active ? "page" : undefined}
            onClick={async (e) => {
              if (!hasUnsavedForms()) return;
              // Hold the navigation until they answer, then make it ourselves.
              e.preventDefault();
              const leave = await confirm({
                title: "Leave this tab?",
                body: "Your changes are not saved yet.",
                confirmLabel: "Leave without saving",
                cancelLabel: "Stay",
                tone: "danger",
              });
              if (leave) router.push(href);
            }}
            className={`relative flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 bodySmMedium transition-colors duration-fast hover:bg-accent-subtle ${
              active
                ? "border-accent text-accent"
                : "border-transparent text-tertiary hover:text-primary"
            }`}
          >
            {tab.step !== undefined && <StepMark step={tab.step} current={currentStep} />}
            {tab.label}
            {toFill > 0 && (
              <span
                className="rounded-full bg-warning-subtle px-1.5 body2xs text-warning"
                title={`${toFill} mandatory field${toFill === 1 ? "" : "s"} still to fill before ${step === "visuals" ? "the preview" : "you can continue to visuals"}`}
              >
                {toFill} to fill
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/** Done, here, or not yet: the step's number in a circle that says which. */
function StepMark({ step, current }: { step: number; current: number | null }) {
  const done = current !== null && current > step;
  const here = current === step;
  return (
    <span
      // Positioned, so the visually hidden text below stays inside the tab
      // strip's scroll area instead of widening the page on a narrow screen.
      className={`relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bodyXsBold tabular-nums ${
        done
          ? "bg-success-subtle text-success"
          : here
            ? "bg-accent text-primary-on-color"
            : "border border-primary text-tertiary"
      }`}
    >
      <span aria-hidden>{done ? "✓" : step + 1}</span>
      <span className="sr-only">
        {done ? `Step ${step + 1}, done:` : here ? `Step ${step + 1}, current:` : `Step ${step + 1}:`}
      </span>
    </span>
  );
}
