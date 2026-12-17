import { eq } from "drizzle-orm";
import { axesFor, touchpointsFor, type BriefPayload } from "@/lib/schemas/brief";
import { variantDisplayLabel } from "@/lib/schemas/variant-key";
import { db } from "@/server/db";
import { contentVersions } from "@/server/db/schema";

/**
 * What the subject and preheader inbox test sends, for the export's sheet and
 * for the Output step's panel. The mind map's rule for the bot: "Each
 * subjectline gets sent with all available preheaders and same HTML to all
 * selected inboxes". So every email (one send's HTML for one variant) has
 * each of its subject options paired with each distinct preheader written for
 * that send, across all its variants.
 */
export type InboxTestEmail = {
  sendKey: string;
  send: string;
  variant: string;
  subjects: string[];
  preheader: string;
};

/** Each email's subjects with the preheaders of its send; one empty preheader when the send has none. */
export function inboxTestPairs<T extends InboxTestEmail>(emails: T[]): Array<T & { preheaders: string[] }> {
  const preheaders = new Map<string, string[]>();
  for (const e of emails) {
    const preheader = e.preheader.trim();
    const known = preheaders.get(e.sendKey) ?? [];
    if (preheader && !known.includes(preheader)) preheaders.set(e.sendKey, [...known, preheader]);
  }
  return emails.map((e) => ({
    ...e,
    subjects: e.subjects.map((s) => s.trim()).filter(Boolean),
    preheaders: preheaders.get(e.sendKey) ?? [""],
  }));
}

/** The assembled emails as the inbox test knows them, each with the render it came from. */
export async function inboxTestEmails<R extends { contentVersionId: string; touchpointKey: string; variantKey: string }>(
  renders: R[],
  brief: BriefPayload | null,
): Promise<Array<InboxTestEmail & { render: R }>> {
  const axes = brief ? axesFor(brief) : [];
  const sendNames = new Map((brief ? touchpointsFor(brief) : []).map((t) => [t.key, t.name || t.key]));
  const emails: Array<InboxTestEmail & { render: R }> = [];
  for (const render of renders) {
    const version = await db.query.contentVersions.findFirst({ where: eq(contentVersions.id, render.contentVersionId) });
    const copy = version?.payload;
    if (copy?.channel !== "email") continue;
    emails.push({
      render,
      sendKey: render.touchpointKey,
      send: sendNames.get(render.touchpointKey) ?? render.touchpointKey,
      variant: variantDisplayLabel(axes, render.variantKey),
      subjects: copy.subjectOptions.map((s) => s.text),
      preheader: copy.preheader.text,
    });
  }
  return emails;
}

const cell = (value: string) =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export function inboxTestCsv(emails: InboxTestEmail[]): string {
  const rows = [
    ["send", "variant", "subject", "preheader"],
    ...inboxTestPairs(emails).flatMap((e) =>
      e.subjects.flatMap((subject) => e.preheaders.map((preheader) => [e.send, e.variant, subject, preheader])),
    ),
  ];
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
