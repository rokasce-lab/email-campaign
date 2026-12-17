import { eq } from "drizzle-orm";
import { templateKitOf, type TemplateKitId } from "@/lib/template-kits";
import { db } from "@/server/db";
import { workstreams } from "@/server/db/schema";

/** The email template kit of a campaign's product, as Admin → Products set it. */
export async function productTemplateKit(productId: string | null | undefined): Promise<TemplateKitId> {
  const row = productId ? await db.query.workstreams.findFirst({ where: eq(workstreams.id, productId), columns: { templateKit: true } }) : undefined;
  return templateKitOf(row?.templateKit);
}
