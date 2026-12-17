import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, ROLE_LABELS, signOut } from "@/server/auth";
import { knowledgeHubEnabled } from "@/server/knowledge/store";

/** App chrome. Every authenticated page renders inside this. */
export async function Shell({
  children,
  breadcrumb,
}: {
  children: React.ReactNode;
  breadcrumb?: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  async function out() {
    "use server";
    await signOut();
    redirect("/login");
  }

  return (
    <div className="min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-10 focus:rounded-xs focus:bg-secondary focus:px-3 focus:py-1.5 focus:bodySm focus:shadow-sm"
      >
        Skip to content
      </a>
      <header className="border-b border-secondary bg-secondary">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-2.5 sm:gap-4 sm:px-6">
          <Link href="/campaigns" className="whitespace-nowrap bodySmBold">
            Content Factory
          </Link>
          <div className="min-w-0 flex-1 bodySm text-tertiary max-sm:truncate max-sm:p-1">{breadcrumb}</div>
          {knowledgeHubEnabled() && (
            <Link
              href="/knowledge"
              className="whitespace-nowrap rounded-xs px-2 py-1 bodyXsMedium text-tertiary hover:bg-tertiary hover:text-primary"
              title="Demo: deals, audiences, campaign types and guidance, kept in one place"
            >
              Knowledge hub
            </Link>
          )}
          {["admin", "retention", "copywriter"].includes(user.role) && (
            <Link
              href="/page-guide"
              className="whitespace-nowrap rounded-xs px-2 py-1 bodyXsMedium text-tertiary hover:bg-tertiary hover:text-primary"
              title="What the app takes from a knowledge base page, and how to write one"
            >
              Page guide
            </Link>
          )}
          {(user.role === "admin" || user.role === "copywriter") && (
            <Link
              href="/admin"
              className="whitespace-nowrap rounded-xs px-2 py-1 bodyXsMedium text-tertiary hover:bg-tertiary hover:text-primary"
              title="Voice charter, examples, guardrail limits, disclaimers"
            >
              Control surface
            </Link>
          )}
          <span className="hidden whitespace-nowrap border-l border-secondary pl-4 bodyXs text-tertiary md:inline">
            <span className="font-medium text-primary">{user.name}</span> · {ROLE_LABELS[user.role]}
          </span>
          <form action={out}>
            <button
              type="submit"
              className="whitespace-nowrap rounded-xs px-2 py-1 bodyXsMedium text-tertiary hover:bg-tertiary hover:text-primary"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}
