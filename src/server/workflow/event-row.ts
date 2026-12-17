import type { Tx } from "@/server/db";
import { events } from "@/server/db/schema";

/** An audit event written inside the caller's transaction, so it lands with the rows it describes. */
export function insertEvent(
  tx: Tx,
  args: {
    campaignId: string;
    actorId: string;
    actorType?: "user" | "ai";
    type: string;
    payload: unknown;
  },
): void {
  tx.insert(events)
    .values({
      campaignId: args.campaignId,
      actorType: args.actorType ?? "user",
      actorId: args.actorId,
      type: args.type,
      payload: args.payload as never,
    })
    .run();
}
