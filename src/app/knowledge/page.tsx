import { notFound, redirect } from "next/navigation";
import { KnowledgeHubEditor } from "@/components/knowledge-hub";
import { Shell } from "@/components/shell";
import { BLOCK_LABELS, type BlockKind } from "@/lib/schemas/blocks";
import { DEFAULT_BLOCK_LIMITS } from "@/lib/schemas/field-registry";
import { db } from "@/server/db";
import { disclaimers as disclaimerTable, exampleLibrary } from "@/server/db/schema";
import { getCurrentUser } from "@/server/auth";
import { getConfig } from "@/server/config";
import { getHub, knowledgeHubEnabled } from "@/server/knowledge/store";
import { confluenceConfig } from "@/server/knowledge/confluence";

export const dynamic = "force-dynamic";

/** DEMO. The knowledge hub, shown only while DEMO_KNOWLEDGE_HUB is on. */
export default async function KnowledgePage() {
  if (!knowledgeHubEnabled()) notFound();
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // Counts only: the libraries themselves stay on the Control surface, with its own rights.
  const [hub, config, disclaimers, examples] = await Promise.all([
    getHub(),
    getConfig(),
    db.$count(disclaimerTable),
    db.$count(exampleLibrary),
  ]);

  const confluence = confluenceConfig();

  return (
    <Shell breadcrumb="Knowledge hub">
      <KnowledgeHubEditor
        initial={hub}
        canEdit={["admin", "retention", "copywriter"].includes(user.role)}
        existing={{
          voiceCharter: config.voiceCharter,
          limits: (Object.keys(DEFAULT_BLOCK_LIMITS) as BlockKind[])
            .filter((k) => k !== "email")
            .map((k) => ({ channel: BLOCK_LABELS[k], title: DEFAULT_BLOCK_LIMITS[k].titleLimit, body: DEFAULT_BLOCK_LIMITS[k].bodyLimit })),
          disclaimers,
          examples,
          confluence: { connected: Boolean(confluence) && !(confluence && "error" in confluence), error: confluence && "error" in confluence ? confluence.error : null },
        }}
      />
    </Shell>
  );
}
