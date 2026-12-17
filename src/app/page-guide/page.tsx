import { PageGuide } from "@/components/page-guide";
import { Shell } from "@/components/shell";
import { listPagesToCheck } from "@/server/actions/page-check";
import { getCurrentUser } from "@/server/auth";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function PageGuidePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!["admin", "retention", "copywriter"].includes(user.role))
    return (
      <Shell breadcrumb="Page guide">
        <p className="card p-6 bodySm text-tertiary">The page guide is for the people who write the knowledge base.</p>
      </Shell>
    );
  return (
    <Shell breadcrumb="Page guide">
      <PageGuide listed={await listPagesToCheck()} />
    </Shell>
  );
}
