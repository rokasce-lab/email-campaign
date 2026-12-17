"use server";

import { revalidatePath } from "next/cache";
import { DEFAULT_HUB, knowledgeHub, type KnowledgeHub } from "@/lib/knowledge/hub";
import { requireRole } from "@/server/auth";
import { clearHub, getHub, knowledgeHubEnabled, writeHub } from "@/server/knowledge/store";
import { syncHub, type SyncReport } from "@/server/knowledge/sync";
import { userError } from "@/server/user-error";

/** DEMO. Saves the whole hub. The requester and the copy editor keep it; an admin always may. */
export async function saveKnowledgeHub(input: unknown): Promise<KnowledgeHub> {
  const user = await requireRole("retention", "copywriter");
  if (!knowledgeHubEnabled()) throw userError("The knowledge hub demo is switched off.");
  const hub = knowledgeHub.parse(input);
  const unnamed = [...hub.deals, ...hub.audiences, ...hub.types, ...hub.angles].find((r) => !r.name.trim());
  if (unnamed) throw userError("Every entry needs a name.");
  await writeHub(hub, user.id);
  revalidatePath("/knowledge");
  return hub;
}

/** Reads every section's page now. A page that is wrong changes nothing and says why. */
export async function syncKnowledgeHub(): Promise<{ hub: KnowledgeHub; report: SyncReport }> {
  const user = await requireRole("retention", "copywriter");
  if (!knowledgeHubEnabled()) throw userError("The knowledge hub demo is switched off.");
  const report = await syncHub(user.id);
  revalidatePath("/knowledge");
  return { hub: await getHub(), report };
}

/** Back to the examples the demo ships with. */
export async function resetKnowledgeHub(): Promise<KnowledgeHub> {
  await requireRole("retention", "copywriter");
  if (!knowledgeHubEnabled()) throw userError("The knowledge hub demo is switched off.");
  await clearHub();
  revalidatePath("/knowledge");
  return DEFAULT_HUB;
}
