"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { workstreams } from "@/server/db/schema";
import { requireRole } from "@/server/auth";
import { DP_ATTRIBUTE_PATTERN, isTemplateKit } from "@/lib/template-kits";
import { logEvent } from "@/server/workflow/engine";

/**
 * Products are the `workstreams` rows a campaign is created under, and the AI's
 * past examples are picked per product. There is no delete: campaigns and
 * examples point at them.
 */
type Outcome = { ok: true } | { ok: false; error: string };

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);

async function clash(name: string, exceptId: string | null): Promise<string | null> {
  const all = await db.select().from(workstreams);
  const other = all.find((w) => w.id !== exceptId && (w.name.toLowerCase() === name.toLowerCase() || w.slug === slugOf(name)));
  return other ? `"${other.name}" is already in the list.` : null;
}

export async function addProduct(rawName: string): Promise<Outcome> {
  const user = await requireRole("admin");
  const name = rawName.trim();
  if (!slugOf(name)) return { ok: false, error: "Give the product a name with letters or digits." };
  const taken = await clash(name, null);
  if (taken) return { ok: false, error: taken };
  await db.insert(workstreams).values({ name, slug: slugOf(name) });
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "products", added: name } });
  revalidatePath("/admin");
  revalidatePath("/campaigns");
  return { ok: true };
}

/** The slug stays as it was, so nothing that already points at the product changes. */
export async function renameProduct(id: string, rawName: string): Promise<Outcome> {
  const user = await requireRole("admin");
  const name = rawName.trim();
  if (!slugOf(name)) return { ok: false, error: "Give the product a name with letters or digits." };
  const row = await db.query.workstreams.findFirst({ where: eq(workstreams.id, id) });
  if (!row) return { ok: false, error: "That product no longer exists." };
  const taken = await clash(name, id);
  if (taken) return { ok: false, error: taken };
  await db.update(workstreams).set({ name }).where(eq(workstreams.id, id));
  await logEvent({ actorId: user.id, type: "settings.updated", payload: { key: "products", renamed: { from: row.name, to: name } } });
  revalidatePath("/admin");
  revalidatePath("/campaigns");
  return { ok: true };
}

/**
 * The product's email template and the custom attribute its DP branch tests.
 * Its campaigns' emails show as out of date until they are assembled again.
 */
export async function saveProductTemplate(id: string, input: { templateKit: string; dpAttribute: string }): Promise<Outcome> {
  const user = await requireRole("admin");
  const dpAttribute = input.dpAttribute.trim();
  if (!isTemplateKit(input.templateKit)) return { ok: false, error: "Pick one of the email templates the app has." };
  if (!DP_ATTRIBUTE_PATTERN.test(dpAttribute))
    return { ok: false, error: "The DP attribute is one Braze attribute name: letters, digits, _ and -, as in vpn_user." };
  const row = await db.query.workstreams.findFirst({ where: eq(workstreams.id, id) });
  if (!row) return { ok: false, error: "That product no longer exists." };
  await db.update(workstreams).set({ templateKit: input.templateKit, dpAttribute }).where(eq(workstreams.id, id));
  await logEvent({
    actorId: user.id,
    type: "settings.updated",
    payload: { key: "products", product: row.name, templateKit: input.templateKit, dpAttribute },
  });
  revalidatePath("/admin");
  revalidatePath("/campaigns");
  return { ok: true };
}
