"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { Badge, type BadgeProps } from "@aurora-reactkit/components/badge";
import { Button } from "@aurora-reactkit/components/button";
import { useEffect, useRef, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import type { GenerationStatusView } from "@/server/actions/ai";
import { isRevisable } from "@/server/ai/scope";
import type { CommentView } from "@/server/actions/comments";
import { createContentItems, setItemStatuses } from "@/server/actions/copy";
import type { CopyRights } from "@/server/workflow/rights";
import {
  GenerateArea,
  isGenerating,
  REGENERATE_VOIDS_APPROVAL,
  useGeneration,
} from "@/components/copy-generation";
import { AppMessagePreview } from "@/components/app-message-preview";
import { ItemEditor } from "@/components/copy-item-editor";
import {
  CHANNEL_LABEL,
  changeRequests,
  type ChangeRequestView,
  groupByTouchpoint,
  STATUS_LABEL,
  groupLabelFor,
  type ItemView,
} from "@/components/copy-items";
import { ChangeRequestList } from "@/components/change-requests";
import { blockCardId, SendFields } from "@/components/send-fields";
import { Segmented } from "@/components/segmented";
import { SendPreview } from "@/components/send-preview";
import { useAction } from "@/components/use-action";
import { useConfirm } from "@/components/dialog";
import type { VersionRow } from "@/components/version-timeline";
import type { CampaignSpec } from "@/lib/spec/schema";
import type { AppImages } from "@/lib/spec/app-images";

const STATUS_TONE: Record<string, BadgeProps["variant"]> = {
  draft: "neutral",
  in_review: "warning",
  changes_requested: "critical",
  approved: "success",
};

export function CopyWorkspace({
  campaignId,
  items,
  urlOptions,
  sender,
  disclaimers,
  rights,
  comments,
  ai,
  versions,
  canEditBrief = false,
  canSetAside = false,
  deal,
  inReview = false,
  initialGeneration = null,
  appImages = {},
}: {
  /** The approved modal and content card images, shown in their previews. */
  appImages?: AppImages;
  campaignId: string;
  items: ItemView[];
  /** The brief's fact-sheet links, keyed; the label is what a reader sees. */
  urlOptions: Array<{ key: string; label: string }>;
  sender?: string;
  disclaimers: Array<{ id: string; label: string }>;
  rights: CopyRights;
  comments: CommentView[];
  /** Null when AI is switched off; a reason string when it is off on purpose. */
  ai: { available: boolean; reason: string | null };
  versions: Array<VersionRow & { contentItemId: string }>;
  /** Retention and admins may add a value to the fact sheet from a finding. */
  canEditBrief?: boolean;
  /** The viewer may move the campaign on, and so may override a finding or skip its rule. */
  canSetAside?: boolean;
  /** The spec's Deal, which decides what a finding can add to the fact sheet; null without a spec. */
  deal: CampaignSpec["details"]["deal"] | null;
  /** The campaign is at Copywriter review. */
  inReview?: boolean;
  /** The newest generation job, so a reader arriving mid-run sees progress at once. */
  initialGeneration?: GenerationStatusView | null;
}) {
  const { edit: canEdit, comment: canComment, generate: canGenerate, approveItems: canApprove } = rights;
  // `?item=` opens one item: the links in a refused move's list point here.
  const linked = useSearchParams().get("item");
  const isItem = (id: string | null): id is string => items.some((i) => i.id === id);
  const [selectedId, setSelectedId] = useState(isItem(linked) ? linked : (items[0]?.id ?? null));
  const editor = useRef<HTMLDivElement>(null);
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const [previewing, setPreviewing] = useState(false);
  const [chosenSends, setChosenSends] = useState<ReadonlySet<string>>(new Set());
  const toggleSend = (key: string) =>
    setChosenSends((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const canChooseSends = canGenerate && ai.available;
  const generation = useGeneration(campaignId, initialGeneration);
  const generating = isGenerating(generation.status);
  const itemIds = new Set(items.map((i) => i.id));
  const revisableComments = comments.filter((c) => isRevisable(c, itemIds)).length;

  // Switching items remounts the editor (`key={selected.id}`), which throws
  // away an unsaved draft. Ask first, and warn on navigation too.
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const confirm = useConfirm();
  const select = async (id: string) => {
    if (id === selectedId) return;
    if (
      dirty &&
      !(await confirm({
        title: "Discard unsaved changes?",
        body: "This item has unsaved changes. Switching to another item discards them.",
        confirmLabel: "Discard and switch",
        cancelLabel: "Keep editing",
        tone: "danger",
      }))
    )
      return;
    setDirty(false);
    setSelectedId(id);
  };
  useEffect(() => {
    if (!isItem(linked)) return;
    void select(linked);
    editor.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // Only a new link moves the selection; picking another item by hand does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);

  // The cards show the whole send, so picking a block in the nav must bring
  // its card into view. A ?item= link scrolls through the effect above instead.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const channel = items.find((i) => i.id === selectedId)?.channel;
    if (channel) document.getElementById(blockCardId(channel))?.scrollIntoView({ behavior: "smooth", block: "start" });
    // Only a changed selection scrolls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // The send's email versions (Main, DP), and the one the rows show: the
  // selected email's, or the first when a notification is selected.
  const emailVersions = selected
    ? items.filter((i) => i.touchpointKey === selected.touchpointKey && i.channel === "email")
    : [];
  const variant = selected?.channel === "email" ? selected : (emailVersions[0] ?? selected);

  if (items.length === 0)
    return (
      <div className="card p-8 text-center">
        <p className="bodySm text-tertiary">
          No copy items yet. They are created from the brief&rsquo;s sends and
          variants — one per send × block × variant.
        </p>
        {canGenerate && <CreateItemsButton campaignId={campaignId} />}
      </div>
    );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[260px_minmax(0,1fr)] xl:mx-[calc((100%-min(1600px,100vw-48px))/2)]">
      <aside className="space-y-2">
        {canGenerate && <CreateItemsButton campaignId={campaignId} />}
        {canGenerate && (
          <GenerateArea
            ai={ai}
            hasCopy={items.some((i) => i.versionNo !== null)}
            revisableComments={revisableComments}
            generation={generation}
            items={items}
            chosenSends={chosenSends}
          />
        )}
        {canChooseSends && (
          <p className="px-1 bodyXs text-tertiary">
            Tick sends to redo them with Regenerate selected.
          </p>
        )}
        {groupByTouchpoint(items).map((group) => (
          <div key={group.key} className="space-y-1">
            {canChooseSends ? (
              <div className="px-1">
                <Checkbox
                  checked={chosenSends.has(group.key)}
                  onChange={() => toggleSend(group.key)}
                  aria-label={`Select ${group.name} for regenerating`}
                  label={<span className="bodyXsBold text-tertiary">{group.name}</span>}
                />
              </div>
            ) : (
              <p className="px-1 bodyXsBold text-tertiary">
                {group.name}
              </p>
            )}
            <ul className="card divide-y divide-secondary overflow-hidden">
              {group.items.map((item) => {
            const fails = item.lint.filter((l) => l.level === "fail").length;
            const blocking = comments.filter(
              (c) => c.contentItemId === item.id && !c.resolvedAt && c.blocking,
            ).length;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => select(item.id)}
                  aria-current={item.id === selectedId ? "true" : undefined}
                  className={`w-full border-l-2 px-3 py-2.5 text-left hover:bg-primary ${
                    item.id === selectedId
                      ? "border-l-accent bg-accent-subtle/60"
                      : "border-l-transparent"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="bodySmMedium">
                      {CHANNEL_LABEL[item.channel]}
                    </span>
                    <span className="flex items-center gap-1">
                      {blocking > 0 && (
                        <Badge
                          appearance="subtle" variant="warning" size="sm"
                          title={`${blocking} open comment(s)`}
                        >
                          {blocking} ●
                        </Badge>
                      )}
                      {fails > 0 && (
                        <Badge appearance="subtle" variant="critical" size="sm">
                          {fails}
                        </Badge>
                      )}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span className="bodyXs text-tertiary">
                      {item.variantLabel || "single variant"}
                    </span>
                    <Badge appearance="subtle" variant={STATUS_TONE[item.status]} size="sm">
                      {STATUS_LABEL[item.status]}
                    </Badge>
                  </div>
                </button>
              </li>
            );
              })}
            </ul>
          </div>
        ))}
      </aside>

      {selected && (
        <div ref={editor} className="min-w-0 scroll-mt-4 space-y-6">
          <SendHeader
            name={selected.touchpointName || selected.touchpointKey}
            items={items.filter((i) => i.touchpointKey === selected.touchpointKey)}
            canApprove={canApprove}
            requests={changeRequests(items, comments).filter((r) =>
              items.some((i) => i.id === r.itemId && i.touchpointKey === selected.touchpointKey),
            )}
            onSelect={(id) => void select(id)}
            onPreview={() => setPreviewing(true)}
            regenerate={
              ai.available && canGenerate && !generating
                ? () => generation.start({ kind: "touchpoint", touchpointKey: selected.touchpointKey })
                : null
            }
          />
          {emailVersions.length > 1 && (
            <Segmented
              label="Email version"
              value={variant.variantKey}
              options={emailVersions.map((e) => ({ value: e.variantKey, label: e.variantLabel || "Single version" }))}
              onChange={(key) => {
                const email = emailVersions.find((e) => e.variantKey === key);
                if (email) void select(email.id);
              }}
            />
          )}
          <SendPreview
            open={previewing}
            onClose={() => setPreviewing(false)}
            campaignId={campaignId}
            sendName={selected.touchpointName || selected.touchpointKey}
            items={items.filter((i) => i.touchpointKey === selected.touchpointKey)}
            initialItemId={selected.channel === "email" ? selected.id : null}
            appImages={appImages}
          />
          {/*
            The touchpoint as the brief writes it — a table per block, a column
            per variant. This is the view that makes a 52-item campaign legible;
            the editor below is where a single field is actually changed.
          */}
          <SendFields
            campaignId={campaignId}
            items={items.filter((i) => i.touchpointKey === selected.touchpointKey)}
            variantKey={variant.variantKey}
            variantLabel={variant.variantLabel}
            comments={comments}
            canEdit={canEdit && !generating}
            canComment={canComment}
            generation={generation.status}
            selectedChannel={selected.channel}
            rewrite={
              ai.available && canGenerate && !generating
                ? async (target, instruction, approved) => {
                    if (
                      approved &&
                      !(await confirm({
                        title: "Rewrite this line?",
                        body: REGENERATE_VOIDS_APPROVAL,
                        confirmLabel: "Rewrite",
                      }))
                    )
                      return;
                    generation.start({ kind: "field", ...target }, instruction);
                  }
                : null
            }
          />
          {generation.error && (
            <p role="alert" className="whitespace-pre-wrap bodyXs text-critical">{generation.error}</p>
          )}
          {/*
            An email is looked at in the large preview: beside the editor it could
            only be shown shrunk. An app message is small enough to show as it is.
          */}
          <div
            className={`grid grid-cols-[minmax(0,1fr)] gap-6 ${
              selected.channel === "email" ? "" : "xl:grid-cols-[minmax(0,1fr)_minmax(380px,520px)]"
            }`}
          >
            <ItemEditor
              key={selected.id}
              campaignId={campaignId}
              item={selected}
              urlOptions={urlOptions}
              sender={sender}
              disclaimers={disclaimers}
              canEdit={canEdit}
              canApprove={canApprove}
              onPreview={() => setPreviewing(true)}
              panelBeside={selected.channel === "email"}
              onDirtyChange={setDirty}
              canEditBrief={canEditBrief}
              canSetAside={canSetAside}
              deal={deal}
              inReview={inReview}
              generating={generating}
              regenerate={
                ai.available && canGenerate && !generating && selected.channel === "email" && selected.regenGroupTuple
                  ? () =>
                      generation.start({
                        kind: "emailGroup",
                        touchpointKey: selected.touchpointKey,
                        groupTuple: selected.regenGroupTuple!,
                      })
                  : null
              }
              groupLabel={
                selected.channel === "email" && selected.regenGroupTuple
                  ? groupLabelFor(items, selected)
                  : null
              }
              comments={comments.filter((c) => c.contentItemId === selected.id)}
              canComment={canComment}
              versions={versions.filter((v) => v.contentItemId === selected.id)}
            />
            {selected.channel !== "email" && (
              <div className="xl:sticky xl:top-4 xl:self-start">
                <AppMessagePreview payload={selected.payload} appImages={appImages} onEnlarge={() => setPreviewing(true)} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CreateItemsButton({ campaignId }: { campaignId: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div>
      <Button loading={pending} startLoader
        type="button"
        variant="neutral" appearance="outline" size="sm" className="w-full"
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const n = await createContentItems(campaignId);
              setMsg(n === 0 ? "Already up to date." : `${n} item(s) created.`);
            } catch (e) {
              setMsg(errorMessage(e));
            }
          })
        }
      >
        {pending ? "Working…" : "Create items from brief"}
      </Button>
      {msg && <p className="mt-1 bodyXs text-tertiary">{msg}</p>}
    </div>
  );
}

/**
 * The send's name, and one button for the thirty-four-click problem: approving
 * every item in a send at once. Items stay individually approvable below.
 */
function SendHeader({
  name,
  items,
  canApprove,
  requests,
  onSelect,
  onPreview,
  regenerate,
}: {
  name: string;
  items: ItemView[];
  canApprove: boolean;
  /** What the copywriter asked to change in this send, with who asked. */
  requests: ChangeRequestView[];
  onSelect: (itemId: string) => void;
  /** Opens the send's email and app messages at full size. */
  onPreview: () => void;
  /** Regenerate every cell of this send; null when drafting is unavailable. */
  regenerate: (() => void) | null;
}) {
  const { pending, error, run } = useAction();
  const confirm = useConfirm();
  const remaining = items.filter((i) => i.status !== "approved" && i.versionNo !== null);
  const approved = items.filter((i) => i.status === "approved").length;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="bodyMdBold">{name}</h2>
        <p className="bodyXs text-tertiary">
          {approved} of {items.length} items approved
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="accent" appearance="outline" size="sm" onClick={onPreview}>
          Preview this send
        </Button>
        {regenerate && (
          <Button
            type="button"
            variant="neutral" appearance="outline" size="sm"
            onClick={async () => {
              if (
                approved > 0 &&
                !(await confirm({
                  title: `Regenerate “${name}”?`,
                  body: REGENERATE_VOIDS_APPROVAL,
                  confirmLabel: "Regenerate this send",
                }))
              )
                return;
              regenerate();
            }}
          >
            {items.some((i) => i.versionNo !== null) ? "Regenerate this send" : "Write this send only"}
          </Button>
        )}
        {canApprove && remaining.length > 0 && (
          <div className="text-right">
            <Button
              type="button"
              variant="accent" appearance="outline" size="sm"
              disabled={pending} loading={pending} startLoader
              onClick={() =>
                run(async () => {
                  await setItemStatuses(
                    remaining.map((i) => i.id),
                    "approved",
                  );
                })
              }
            >
              {pending ? "Approving…" : `Approve all in this send (${remaining.length})`}
            </Button>
            {error && <p role="alert" className="mt-1 bodyXs text-critical">{error}</p>}
          </div>
        )}
      </div>
      {requests.length > 0 && (
        <div className="basis-full rounded-sm border border-critical bg-critical-subtle px-3 py-2">
          <p className="mb-1 bodyXsBold text-critical">
            The copywriter asked for changes
          </p>
          <ChangeRequestList requests={requests} onSelect={onSelect} />
        </div>
      )}
    </div>
  );
}
