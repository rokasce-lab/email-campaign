import { eq } from "drizzle-orm";
import { DEFAULT_HUB, knowledgeHub, type KnowledgeHub } from "@/lib/knowledge/hub";
import { db } from "@/server/db";
import { settings } from "@/server/db/schema";
import { envFlag } from "@/server/env";

/** DEMO. The knowledge hub is one settings row; until someone saves it, the examples stand in. */
const KEY = "demoKnowledgeHub";

export const knowledgeHubEnabled = (): boolean => {
  try {
    return envFlag("DEMO_KNOWLEDGE_HUB", false);
  } catch {
    return false;
  }
};

export async function getHub(): Promise<KnowledgeHub> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, KEY) });
  const parsed = row ? knowledgeHub.safeParse(row.value) : null;
  return parsed?.success ? parsed.data : DEFAULT_HUB;
}

export async function writeHub(hub: KnowledgeHub, userId: string | null): Promise<void> {
  const existing = await db.query.settings.findFirst({ where: eq(settings.key, KEY) });
  if (existing)
    await db
      .update(settings)
      .set({ value: hub as never, versionNo: existing.versionNo + 1, updatedBy: userId, updatedAt: new Date() })
      .where(eq(settings.key, KEY));
  else await db.insert(settings).values({ key: KEY, value: hub as never, updatedBy: userId });
}

export async function clearHub(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, KEY));
}
