/**
 * The audit trail in sentences.
 *
 * `events.type` is a stable machine key (`approval.voided`) and `payload` is
 * whatever the writer recorded. Both are right for the database and wrong for
 * a retention manager reading the Activity tab, who should see "Anna signed
 * off the copy" — with the raw record one click away, not in the way.
 */
import { gateLabel } from "@/server/workflow/gates";
import { STATE_LABELS, type CampaignState } from "@/server/workflow/states";
import { PLACEMENT_LABELS, type Placement } from "@/lib/inbox-placement";
import { roleLabel } from "@/lib/roles";
import { ruleLabel } from "@/lib/rules/rule-states";
import { fieldLabel } from "@/lib/field-labels";

type P = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : null);
const state = (v: unknown) =>
  STATE_LABELS[str(v) as CampaignState] ?? (str(v) === "PAUSED" ? "Paused" : str(v));
const gate = (v: unknown) => gateLabel(str(v)).replace(/ sign-off$/, "");

const BUILD_ENDS: Record<string, string> = {
  matches: "matches the campaign",
  differences: "finished with differences",
  not_draft: "came back NOT a draft",
  limit: "stopped at Braze's daily limit",
  timeout: "took too long and was cancelled",
  signin: "could not sign in to Braze",
  failed: "failed",
};

export function describeEvent(type: string, payload: unknown, actor: string | null): string {
  const p = (payload ?? {}) as P;
  const who = actor ?? "The system";
  const n = (v: unknown, one: string, many = `${one}s`) => {
    const k = num(v) ?? 0;
    return `${k} ${k === 1 ? one : many}`;
  };
  switch (type) {
    case "campaign.created":
      return `${who} created the campaign`;
    case "brief.version_created":
      return `${who} saved the brief${p.versionNo ? ` (version ${p.versionNo})` : ""}`;
    case "brief.approved_and_copy_started":
      return `${who} approved the brief and started copy${p.created ? ` — ${n(p.created, "item")} created` : ""}`;
    case "campaign.transition":
      return `${who} moved the campaign from ${state(p.from)} to ${state(p.to)}`;
    case "campaign.paused":
      return `${who} paused the campaign at ${state(p.at)}`;
    case "campaign.resumed":
      return `${who} resumed the campaign at ${state(p.at)}`;
    case "approval.recorded":
      return str(p.gate) === "brief" ? `${who} confirmed the campaign details` : `${who} signed off the ${gate(p.gate)}`;
    case "approval.voided":
      return `${str(p.gate) === "brief" ? gateLabel("brief") : `${gate(p.gate)} sign-off`} voided${p.reason ? `: ${str(p.reason)}` : ""}${
        p.revertedTo ? ` — back to ${state(p.revertedTo)}` : ""
      }`;
    case "content.items_created":
      return `${who} created ${n(p.created, "copy item")} from the brief`;
    case "content.items_pruned":
      return `${n(p.pruned, "empty item")} the brief no longer asks for removed`;
    case "content.items_removed": {
      const labels = Array.isArray(p.labels) ? p.labels.map(str) : [];
      return `${who} removed the copy written for ${labels.join(", ") || "items"} the details no longer ask for`;
    }
    case "content.items_reopened": {
      const count = Array.isArray(p.contentItemIds) ? p.contentItemIds.length : 0;
      return `${count === 1 ? "An approved copy item went" : `${count} approved copy items went`} back to review because the details changed after they were confirmed`;
    }
    case "content.status_changed": {
      const count = Array.isArray(p.contentItemIds) ? p.contentItemIds.length : 1;
      return `${who} marked ${count === 1 ? "an item" : `${count} items`} ${str(p.to).replace(/_/g, " ")}`;
    }
    case "version.created":
      return `${p.authorType === "ai" ? "The AI" : who} wrote version ${p.versionNo ?? "?"} of an item${
        num(p.lintFails) ? ` (${n(p.lintFails, "blocking finding")})` : ""
      }`;
    case "comment.created":
      return `${who} commented${p.targetType === "asset_version" ? " on an image" : p.fieldPath ? ` on ${str(p.fieldPath)}` : ""}`;
    case "comment.resolved":
      return p.by === "ai_revision" ? "The AI revised the copy and resolved a comment" : `${who} resolved a comment`;
    case "comment.reopened":
      return `${who} reopened a comment`;
    case "asset.slot_created":
      return `${who} added an image slot: ${str(p.label) || str(p.kind)}`;
    case "asset.slot_removed":
      return `${who} removed ${p.kind === "reference" ? "a reference image" : "an image slot"}: ${str(p.label) || str(p.kind)}`;
    case "asset.version_created":
      return p.source === "ai"
        ? `${p.placeholder ? "A placeholder" : "The AI"} produced ${str(p.filename) || "an image"}${p.versionNo ? ` (version ${p.versionNo})` : ""} for ${who}`
        : `${who} uploaded ${str(p.filename) || "an image"}${p.versionNo ? ` (version ${p.versionNo})` : ""}`;
    case "ai.visual_failed":
      return `Image generation failed${p.detail ? `: ${str(p.detail).slice(0, 160)}` : ""}`;
    case "asset.version_restored":
      return `${who} switched an image back to ${str(p.filename) || "an earlier version"}${p.versionNo ? ` (version ${p.versionNo})` : ""}`;
    case "asset.approved":
      return `${who} approved an image`;
    case "asset.public_url_set":
      return `${who} recorded a public URL for an image`;
    case "render.assembled":
      return `${who} assembled the HTML — ${n(p.rendered, "render")} passed, ${p.failed ?? 0} failed`;
    case "campaign.exported":
      return str(p.only) === "templates"
        ? `${who} downloaded the email templates (${n(p.emails, "email")})`
        : `${who} exported the campaign (${n(p.emails, "email")}, ${n(p.images, "image")})`;
    case "braze.uploaded":
      return `${who} uploaded ${n(Array.isArray(p.emails) ? p.emails.length : 0, "email")} to ${str(p.workspace) || "Braze"}`;
    case "braze.app_copy_uploaded":
      return `${who} uploaded the app copy to ${str(p.workspace) || "Braze"} as ${str(p.block)}`;
    case "braze.upload_refused":
      return `An upload to Braze was refused${p.message ? `: ${str(p.message)}` : ""}`;
    case "braze.canvas_linked":
      return `${who} linked the Canvas ${str(p.canvas)} in ${str(p.workspace) || "Braze"}`;
    case "braze.canvas_copied":
      return `${who} started the Canvas ${str(p.canvas)} in ${str(p.workspace) || "Braze"} as a copy`;
    case "braze.canvas_build_started":
      return `${who} asked Braze's assistant to ${p.mode === "fix" ? "fix the differences in" : "build"} the draft Canvas ${str(p.canvas)} in ${str(p.workspace) || "Braze"}`;
    case "braze.canvas_build_sent":
      return `Braze's assistant took the Canvas build as job ${str(p.operatorJobId)}`;
    case "braze.canvas_build_finished":
      if (p.manual)
        return `${who} checked the Canvas ${str(p.canvas)} in ${str(p.workspace) || "Braze"}, built with the Operator by hand: it ${BUILD_ENDS[str(p.outcome)] ?? "was checked"}${
          Array.isArray(p.differences) && p.differences.length ? `, ${n(p.differences.length, "difference")} to fix` : ""
        }`;
      return `The Canvas build in ${str(p.workspace) || "Braze"} ${BUILD_ENDS[str(p.outcome)] ?? "ended"}${
        Array.isArray(p.differences) && p.differences.length ? `: ${n(p.differences.length, "difference")} to fix` : ""
      }`;
    case "braze.results_read":
      return `${who} read the Canvas's results from ${str(p.workspace) || "Braze"}: ${n(p.entries, "entry", "entries")}, ${n(p.conversions, "conversion")}`;
    case "braze.test_send_started":
      return `${who} started an inbox test of ${str(p.email) || "an email"}: ${n(p.messages, "email")} from ${str(p.workspace) || "Braze"}`;
    case "braze.test_send_finished":
      return `The inbox test of ${str(p.email) || "an email"} ${p.interrupted ? "was cut off" : "finished"}: ${num(p.accepted) ?? 0} accepted by Braze, ${num(p.failed) ?? 0} failed, ${num(p.unknown) ?? 0} unknown`;
    case "braze.test_send_refused":
      return `An inbox test was refused and nothing was sent${p.message ? `: ${str(p.message)}` : ""}`;
    case "braze.test_placement_recorded":
      return `${who} recorded a test of ${str(p.email) || "an email"} in ${str(p.inbox) || "an inbox"}: ${PLACEMENT_LABELS[str(p.placement) as Placement] ?? str(p.placement)}`;
    case "ai.generation_queued":
      return `${who} asked the AI for a draft${p.hasInstruction ? " with an instruction" : ""}`;
    case "ai.generation_applied":
      return `The AI wrote ${n(p.itemsWritten, "item")}${num(p.missingCells) ? `, ${p.missingCells} not returned` : ""}`;
    case "ai.generation_failed":
      return `The AI draft failed${p.detail ? `: ${str(p.detail).slice(0, 160)}` : ""}`;
    case "ai.generation_rejected":
      return "The AI draft was rejected because it changed a field a person had locked";
    case "rule.overridden":
      return `${who} overrode “${ruleLabel(str(p.rule))}”${p.fieldPath ? ` on ${fieldLabel(str(p.fieldPath)).toLowerCase()}` : ""}: ${str(p.reason)}`;
    case "rule.dismissed":
      return `${who} dismissed the warning “${ruleLabel(str(p.rule))}”${p.fieldPath ? ` on ${fieldLabel(str(p.fieldPath)).toLowerCase()}` : ""}${p.reason ? `: ${str(p.reason)}` : ""}`;
    case "rule.skipped":
      return `${who} set “${ruleLabel(str(p.rule))}” as not applying to this campaign: ${str(p.reason)}`;
    case "rule.exception_withdrawn":
      return `${who} withdrew the ${p.kind === "skip" ? "skip" : p.kind === "dismiss" ? "dismissal" : "override"} of “${ruleLabel(str(p.rule))}”`;
    case "rule.exceptions_lapsed":
      return `The campaign went back to ${state(p.to)}, so ${n(p.count, "guardrail")} set aside at Copywriter review ${num(p.count) === 1 ? "applies" : "apply"} again`;
    case "settings.updated":
      return `${who} changed the ${str(p.key)} setting`;
    case "example.promoted":
      return `${who} promoted ${n(p.created, "example")} into the library`;
    case "example.quality_changed":
      return `${who} marked an example ${str(p.quality)}`;
    case "example.active_changed":
      return `${who} ${p.active ? "restored" : "retired"} an example`;
    case "disclaimer.created":
    case "disclaimer.updated":
      return `${who} ${type.endsWith("created") ? "added" : "updated"} a disclaimer`;
    case "user.created":
      return `${who} added ${str(p.email)} as ${roleLabel(p.role)}`;
    case "user.role_changed":
      return `${who} changed ${str(p.email)} from ${roleLabel(p.from)} to ${roleLabel(p.to)}`;
    case "user.renamed":
      return `${who} renamed ${str(p.email)}`;
    case "user.deactivated":
      return `${who} deactivated ${str(p.email)} — their history is unchanged`;
    case "user.reactivated":
      return `${who} restored access for ${str(p.email)}`;
    case "user.password_reset":
      return p.self
        ? `${who} changed their own password`
        : `${who} set a new password for ${str(p.email)}`;
    default:
      return `${who} · ${type.replace(/[._]/g, " ")}`;
  }
}
