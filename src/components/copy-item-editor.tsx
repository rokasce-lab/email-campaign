"use client";

import { Badge } from "@aurora-reactkit/components/badge";
import { Note } from "@/components/note";
import { SelectField } from "@/components/select-field";
import { Textarea } from "@aurora-reactkit/components/textarea";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useMemo, useState } from "react";
import { fieldLabel } from "@/lib/field-labels";
import { blankPayload } from "@/lib/schemas/blank";
import { findingKey, walkFields } from "@/lib/schemas/copy";
import type { CopyField, CopyPayload, LintFinding } from "@/lib/schemas/copy";
import type { Channel, ReasonCode } from "@/lib/schemas/types";
import type { CampaignSpec } from "@/lib/spec/schema";
import { suggestionsForItem } from "@/server/actions/ai";
import { addQuotableFact } from "@/server/actions/campaigns";
import type { CommentView } from "@/server/actions/comments";
import { saveCopyVersion, setItemStatus } from "@/server/actions/copy";
import { dismissFinding, overrideFinding, skipRule } from "@/server/actions/rule-exceptions";
import { ruleLabel } from "@/lib/rules/rule-states";
import type { Rederived } from "@/server/copy/rederive";
import { CommentThread } from "@/components/comment-thread";
import { EmailFields, FieldCommentContext, NotificationFields } from "@/components/copy-fields";
import { REGENERATE_VOIDS_APPROVAL } from "@/components/copy-generation";
import { CHANNEL_LABEL, type ItemView } from "@/components/copy-items";
import { LintList } from "@/components/lint-list";
import { ReasonPicker } from "@/components/reason-picker";
import { Tabs } from "@/components/tabs";
import { useAction } from "@/components/use-action";
import { useConfirm } from "@/components/dialog";
import { VersionTimeline, type VersionRow } from "@/components/version-timeline";

export function ItemEditor({
  campaignId,
  item,
  urlOptions,
  sender,
  disclaimers,
  canEdit,
  canApprove,
  comments,
  canComment,
  versions,
  onDirtyChange,
  canEditBrief,
  canSetAside = false,
  deal,
  inReview,
  generating,
  regenerate,
  groupLabel,
  onPreview,
  panelBeside = false,
}: {
  campaignId: string;
  item: ItemView;
  urlOptions: Array<{ key: string; label: string }>;
  /** The brief's sender, whose team signs a blank email. */
  sender?: string;
  disclaimers: Array<{ id: string; label: string }>;
  canEdit: boolean;
  canApprove: boolean;
  comments: CommentView[];
  canComment: boolean;
  versions: VersionRow[];
  onDirtyChange: (dirty: boolean) => void;
  canEditBrief: boolean;
  /** The viewer may move the campaign on, and so may override or dismiss a finding, or skip its rule. */
  canSetAside?: boolean;
  deal: CampaignSpec["details"]["deal"] | null;
  inReview: boolean;
  /** A draft is being written; saving now would race it. */
  generating: boolean;
  /** Regenerate this email's shared-row group; null when not available. */
  regenerate: (() => void) | null;
  groupLabel: string | null;
  /** Opens the send at full size. */
  onPreview: () => void;
  /** On a wide screen, put the guardrails, comments and history beside the fields instead of under them. */
  panelBeside?: boolean;
}) {
  const initial = useMemo(
    () => item.payload ?? blankPayload(item.channel, sender),
    [item.payload, item.channel, sender],
  );
  const [payload, setPayload] = useState<CopyPayload>(initial);
  const [lint, setLint] = useState<LintFinding[]>(item.lint);
  const { pending, error, run } = useAction();
  const [dirty, setDirty] = useState(false);

  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  // Saving an email can rewrite derived fields on its notifications. Say so —
  // otherwise the copywriter finds other items changed and no reason given.
  const [alsoUpdated, setAlsoUpdated] = useState<Rederived[]>([]);

  const markDirty = (next: boolean) => {
    setDirty(next);
    onDirtyChange(next);
  };
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // A new stored version (this save, a regenerate, a line edited on the send
  // view) replaces the form only when it holds no unsaved typing; otherwise
  // the typing stays and the form says a newer version exists.
  const [shownVersionId, setShownVersionId] = useState(item.versionId);
  if (shownVersionId !== item.versionId && !dirty) {
    setShownVersionId(item.versionId);
    setPayload(initial);
    setLint(item.lint);
  }
  const newerSaved = shownVersionId !== item.versionId;
  // Findings re-checked without a new version (an override or skip withdrawn
  // elsewhere on the page) replace the shown ones the same way.
  const storedLint = JSON.stringify(item.lint);
  const [shownLint, setShownLint] = useState(storedLint);
  if (shownLint !== storedLint && !dirty) {
    setShownLint(storedLint);
    setLint(item.lint);
  }

  const save = () =>
    run(async () => {
      // The action returns the guardrail findings for the version it just
      // wrote, so the feedback the copywriter acts on is never one save behind.
      const result = await saveCopyVersion({
        contentItemId: item.id,
        payload,
      });
      setLint(result.findings);
      setSavedVersion(result.versionNo);
      setAlsoUpdated(result.rederived);
      markDirty(false);
    });

  const change = (updater: (draft: CopyPayload) => void) => {
    setPayload((p) => {
      const next = structuredClone(p);
      updater(next);
      return next;
    });
    markDirty(true);
  };

  // "Add $4.89 to the fact sheet": the remedy for the commonest finding, from
  // the finding itself. Retention only — the fact sheet is theirs.
  const confirm = useConfirm();
  const [factNote, setFactNote] = useState<string | null>(null);

  // The panels under the editor are tabs. "Comment" beside a field opens the
  // Comments tab with that field chosen, which is the mind map's "comment
  // sections next to each item".
  const [panel, setPanel] = useState("guardrails");
  const [commentOn, setCommentOn] = useState<{ path: string; n: number } | null>(null);
  const fields = useMemo(() => walkFields(payload), [payload]);
  const fieldComments = useMemo(
    () =>
      canComment
        ? {
            pathOf: (field: CopyField) =>
              fields.find((f) => f.field === field)?.path,
            comment: (path: string) => {
              setPanel("comments");
              setCommentOn((c) => ({ path, n: (c?.n ?? 0) + 1 }));
            },
          }
        : null,
    [canComment, fields],
  );
  // Overriding a finding or skipping its rule always carries the person's reason; dismissing a warning may.
  const [settingAside, setSettingAside] = useState<{ finding: LintFinding; kind: "override" | "dismiss" | "skip" } | null>(null);
  const [asideReason, setAsideReason] = useState("");
  const aside = useAction();
  const setAside = () =>
    aside.run(async () => {
      if (!settingAside) return;
      const { finding, kind } = settingAside;
      if (kind === "override" || kind === "dismiss") {
        const result = await (kind === "override" ? overrideFinding : dismissFinding)({
          contentItemId: item.id,
          versionId: item.versionId ?? "",
          rule: finding.rule,
          fieldPath: finding.fieldPath ?? null,
          findingKey: findingKey(finding),
          reason: asideReason,
        });
        setLint(result.findings);
      } else {
        const result = await skipRule({ campaignId, rule: finding.rule, reason: asideReason });
        setLint(result.findings[item.id] ?? []);
      }
      setSettingAside(null);
      setAsideReason("");
    });
  const fails = lint.filter((l) => l.level === "fail").length;
  const openComments = comments.filter((c) => !c.resolvedAt).length;
  const addFact = (value: string) =>
    run(async () => {
      setFactNote(null);
      const result = await addQuotableFact({
        campaignId,
        contentItemId: item.id,
        value,
      });
      if (!result.ok) {
        setFactNote(result.reason);
        return;
      }
      if (result.findings) setLint(result.findings);
      setFactNote(
        result.revertedToDetails
          ? `Added “${value}” to the fact sheet and re-checked. The campaign is back at step 1; press “Continue to visuals” in the header to resume.`
          : `Added “${value}” to the fact sheet and re-checked.`,
      );
    });

  return (
    <div
      className={`flex flex-col gap-4 ${
        panelBeside ? "xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(380px,520px)] xl:items-start xl:gap-x-6" : ""
      }`}
    >
      <div className="card p-5 xl:col-start-1">
        <div className="flex items-center justify-between gap-4">
          <h2 className="bodyMdBold">
            {item.touchpointName} — {CHANNEL_LABEL[item.channel]}
            {item.variantLabel ? ` — ${item.variantLabel}` : ""}
          </h2>
          <span className="flex items-center gap-3 bodyXs text-tertiary">
            {item.channel === "email" && item.versionNo !== null && (
              <Button type="button" variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold" onClick={onPreview}>
                Preview
              </Button>
            )}
            {item.channel !== "email" && item.versionNo !== null && (
              <span title="Notification copy is derived from its email. Regenerate the email to change it.">
                derived from the email
              </span>
            )}
            {regenerate && (
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm" className="min-h-7 px-3 py-1 bodyXsBold"
                title={groupLabel ? `Regenerates ${groupLabel}` : undefined}
                onClick={async () => {
                  if (
                    item.status === "approved" &&
                    !(await confirm({
                      title: "Regenerate this email?",
                      body: REGENERATE_VOIDS_APPROVAL,
                      confirmLabel: "Regenerate this email",
                    }))
                  )
                    return;
                  regenerate();
                }}
              >
                Regenerate this email
              </Button>
            )}
            {(savedVersion ?? item.versionNo) != null
              ? `v${savedVersion ?? item.versionNo}`
              : "not saved yet"}
          </span>
        </div>

        <div className="mt-4 space-y-4">
          <FieldCommentContext.Provider value={fieldComments}>
          {payload.channel === "email" ? (
            <EmailFields
              payload={payload}
              change={change}
              urlOptions={urlOptions}
              disclaimers={disclaimers}
              canEdit={canEdit}
            />
          ) : (
            <NotificationFields
              payload={payload}
              change={change}
              urlOptions={urlOptions}
              canEdit={canEdit}
              titleLimit={item.titleLimit}
              bodyLimit={item.bodyLimit}
            />
          )}
          </FieldCommentContext.Provider>
        </div>

        {(canEdit || canApprove) && (
          <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-secondary pt-4">
            {canEdit && (
              <Button loading={pending} startLoader
                type="button"
                variant="accent" size="sm"
                disabled={pending || !dirty || generating}
                title={generating ? "A draft is being written — wait for it to finish before saving" : undefined}
                onClick={save}
              >
                {pending ? "Saving…" : "Save new version"}
              </Button>
            )}
            {dirty && (
              <span className="bodyXs text-warning">
                Unsaved changes
              </span>
            )}
            {newerSaved && (
              <span className="bodyXs text-warning">
                A newer version was saved while you were editing; saving yours replaces it.{" "}
                <button type="button" className="underline" onClick={() => markDirty(false)}>
                  Discard yours and show it
                </button>
              </span>
            )}
            {canApprove && <StatusButtons item={item} />}
            {error && (
              <span role="alert" className="basis-full bodySm text-critical">
                {error}
              </span>
            )}
          </div>
        )}
        {alsoUpdated.length > 0 && (
          <Note tone="accent" className="mt-3">
            Also updated from this email:{" "}
            {alsoUpdated
              .map(
                (r) =>
                  `${CHANNEL_LABEL[r.block as Channel] ?? r.block} ${fieldLabel(r.fieldPath).toLowerCase()}`,
              )
              .join(", ")}
            . Those fields follow the email until someone edits them.
          </Note>
        )}
      </div>

      <div className="empty:hidden xl:col-start-1">
        <SuggestionsPanel key={item.versionId} contentItemId={item.id} />
      </div>

      <div className={panelBeside ? "xl:sticky xl:top-4 xl:col-start-2 xl:row-span-2 xl:row-start-1" : ""}>
      <Tabs
        label="About this item"
        dense
        active={panel}
        onActiveChange={setPanel}
        tabs={[
          {
            id: "guardrails",
            label: "Guardrails",
            // A dismissed warning stays listed but has been read, so it is not counted.
            badge: fails || lint.filter((l) => !l.dismissed).length,
            badgeTone: fails ? "fail" : "warn",
            content: (
              <div className="card p-5">
                <h3 className="bodyMdBold">Guardrails</h3>
                <p className="mb-3 mt-1 bodyXs text-tertiary">
                  Re-checked on every save, whether the copy was typed or generated.
                  Blocking findings stop the campaign advancing.
                </p>
                <LintList
                  findings={lint}
                  addFact={canEditBrief ? { deal, onAdd: addFact } : undefined}
                  setAside={
                    canSetAside && !dirty && !newerSaved
                      ? {
                          onOverride: (finding) => setSettingAside({ finding, kind: "override" }),
                          onDismiss: (finding) => setSettingAside({ finding, kind: "dismiss" }),
                          onSkip: (finding) => setSettingAside({ finding, kind: "skip" }),
                        }
                      : undefined
                  }
                />
                {settingAside && (
                  <form
                    className="mt-2 space-y-2 rounded-sm border border-secondary bg-primary p-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setAside();
                    }}
                  >
                    <label className="block bodyXsMedium">
                      {settingAside.kind === "override"
                        ? `Why may “${ruleLabel(settingAside.finding.rule)}” be let through here?`
                        : settingAside.kind === "dismiss"
                          ? `Why can “${ruleLabel(settingAside.finding.rule)}” stand here? (optional)`
                          : `Why does “${ruleLabel(settingAside.finding.rule)}” not apply to this campaign?`}
                      <Input
                        size="sm" wrapperClassName="mt-1"
                        required={settingAside.kind !== "dismiss"}
                        autoFocus
                        maxLength={300}
                        value={asideReason}
                        onChange={(e) => setAsideReason(e.target.value)}
                        placeholder={
                          settingAside.kind === "override"
                            ? "One line, e.g. legal approved this wording for the renewal campaign."
                            : settingAside.kind === "dismiss"
                              ? "Leave empty, or one line, e.g. the partner's name is spelled in capitals."
                              : "One line, e.g. this campaign has no offer, so there is no price to quote."
                        }
                      />
                    </label>
                    <p className="bodyXs text-tertiary">
                      {settingAside.kind === "override"
                        ? "Your name and reason are recorded and shown to reviewers. Editing this field brings the finding back."
                        : settingAside.kind === "dismiss"
                          ? "The warning stays listed as dismissed. Your name and any reason are recorded and shown to reviewers. Editing this field brings it back."
                          : "Silences this rule on every item of this campaign only. Your name and reason are recorded and shown to reviewers."}
                    </p>
                    <div className="flex gap-2">
                      <Button loading={aside.pending} startLoader type="submit" variant="accent" appearance="outline" size="sm" disabled={aside.pending || (settingAside.kind !== "dismiss" && !asideReason.trim())}>
                        {aside.pending
                          ? "Saving…"
                          : settingAside.kind === "override"
                            ? "Override"
                            : settingAside.kind === "dismiss"
                              ? "Dismiss"
                              : "Doesn’t apply here"}
                      </Button>
                      <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={aside.pending} onClick={() => setSettingAside(null)}>
                        Cancel
                      </Button>
                    </div>
                    {aside.error && (
                      <p role="alert" className="bodyXs text-critical">
                        {aside.error}
                      </p>
                    )}
                  </form>
                )}
                {factNote && (
                  <Note tone="accent" className="mt-2">{factNote}</Note>
                )}
                {dirty && (
                  <p className="mt-2 bodyXs text-warning">
                    These reflect the last saved version — save to re-check.
                  </p>
                )}
              </div>
            ),
          },
          {
            id: "comments",
            label: "Comments",
            badge: openComments,
            badgeTone: "warn",
            content: (
              <CommentThread
                campaignId={campaignId}
                versionId={item.versionId}
                fieldPaths={fields.map((f) => f.path)}
                comments={comments}
                canComment={canComment}
                inReview={inReview}
                startOn={commentOn}
              />
            ),
          },
          {
            id: "history",
            label: "History",
            badge: versions.length,
            content: <VersionTimeline key={versions[0]?.id} versions={versions} />,
          },
        ]}
      />
      </div>
    </div>
  );
}

function StatusButtons({ item }: { item: ItemView }) {
  const { pending, error, run } = useAction();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [line, setLine] = useState("");
  const [reasonCode, setReasonCode] = useState<ReasonCode>("other");
  const lines = useMemo(
    () => walkFields(item.payload).filter((f) => f.field.source !== "library").map((f) => f.path),
    [item.payload],
  );
  // One vocabulary with the gate card: an item is approved, needs changes, or
  // is reopened. "Ready for copywriter" only while it is still a draft.
  const next: Array<[ItemView["status"], string]> = [
    ["in_review", item.status === "approved" || item.status === "changes_requested" ? "Reopen" : "Ready for copywriter"],
    ["changes_requested", "Needs changes"],
    ["approved", "Approve"],
  ];
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2" role="group" aria-label="Item status">
      {next
        .filter(([s]) => s !== item.status)
        .map(([s, label]) => (
          <Button
            key={s}
            type="button"
            variant="neutral" appearance="outline" size="sm"
            disabled={pending}
            onClick={() =>
              s === "changes_requested"
                ? setAsking(true)
                : run(async () => {
                    await setItemStatus(item.id, s);
                  })
            }
          >
            {label}
          </Button>
        ))}
      {asking && (
        <form
          className="basis-full space-y-2 rounded-sm border border-secondary bg-primary p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await setItemStatus(item.id, "changes_requested", { body: reason, fieldPath: line || null, versionId: item.versionId ?? "", reasonCode });
              setAsking(false);
              setReason("");
              setLine("");
              setReasonCode("other");
            });
          }}
        >
          <label className="block bodyXsMedium">
            What should change?
            <Textarea
              size="sm" wrapperClassName="mt-1"
              required
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Tell the requester what to change, e.g. the offer line must name the renewal price."
            />
          </label>
          <ReasonPicker value={reasonCode} onChange={setReasonCode} />
          <label className="block bodyXsMedium">
            Which line (optional)
            <SelectField
              className="mt-1"
              value={line}
              onChange={(value) => setLine(value)}
              options={[
                { value: "", label: fieldLabel("") },
                ...lines.map((p) => ({ value: p, label: fieldLabel(p) })),
              ]}
            />
          </label>
          <div className="flex gap-2">
            <Button loading={pending} startLoader type="submit" variant="accent" appearance="outline" size="sm" disabled={pending || !reason.trim()}>
              {pending ? "Saving…" : "Send request"}
            </Button>
            <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <span role="alert" className="basis-full text-right bodyXs text-critical">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * What the model said about its own work.
 *
 * These notes were already being generated and returned, and then thrown away
 * — the copywriter had the draft but not the reasoning behind it. Shown here
 * rather than in a toast because they matter during review, not at the moment
 * generation finishes.
 */
function SuggestionsPanel({ contentItemId }: { contentItemId: string }) {
  const [notes, setNotes] = useState<
    Array<{ fieldPath: string; kind: string; text: string }> | null
  >(null);

  useEffect(() => {
    let live = true;
    suggestionsForItem(contentItemId)
      .then((n) => live && setNotes(n))
      .catch(() => live && setNotes([]));
    return () => {
      live = false;
    };
  }, [contentItemId]);

  if (!notes || notes.length === 0) return null;

  return (
    <div className="card space-y-2 p-4">
      <h3 className="bodyMdBold">
        AI notes
        <span className="ml-2 bodyXs font-normal text-tertiary">
          why the draft says what it says — not part of the copy
        </span>
      </h3>
      <ul className="space-y-2">
        {notes.map((note, i) => (
          <li key={i} className="bodyXs">
            <Badge appearance="subtle" size="sm" className="mr-2">
              {note.kind}
            </Badge>
            {note.fieldPath && (
              <span className="mr-2 body2xs text-tertiary">
                {fieldLabel(note.fieldPath)}
              </span>
            )}
            <span className="text-primary">{note.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
