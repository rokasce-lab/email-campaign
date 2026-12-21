"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@aurora-reactkit/components/table";
import { RadioGroup, RadioGroupItem } from "@aurora-reactkit/components/radio-group";
import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Modal, useConfirm } from "@/components/dialog";
import { CanvasBuildRow, OperatorByHandRow } from "@/components/canvas-build";
import { checkCampaignName } from "@/lib/spec/rules";
import type { NamingRules } from "@/lib/rules/team-rules";
import { errorMessage } from "@/lib/error-message";
import { canvasesInBraze, checkBrazeCanvas, checkCanvasByHand, linkBrazeCanvas, uploadAppCopyToBraze, uploadToBraze } from "@/server/actions/braze";
import type { CanvasOutcome, CanvasSummary } from "@/server/braze/canvas";
import type { BrazeStatus, WorkspaceStatus } from "@/server/braze/status";
import { BrazeResults } from "@/components/braze-results";

/**
 * Step 5's hand-over to Braze and to reporting: per workspace, the emails as
 * templates, the app copy as a content block and the Canvas that sends them,
 * then the dashboard the Canvas reports to. Each row says where it stands and
 * has the one button that moves it.
 */

type Note = { tone: "ok" | "warn" | "fail"; lines: string[] };
const TONE = { ok: "text-success", warn: "text-warning", fail: "text-critical" };

const When = ({ at }: { at: string }) => (
  <time dateTime={at} suppressHydrationWarning>
    {new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
  </time>
);

export function BrazePanel({
  campaignId,
  campaignName,
  status,
  emailsReady,
}: {
  campaignId: string;
  campaignName: string;
  status: BrazeStatus;
  /** False until every email is assembled, current and passing. */
  emailsReady: boolean;
}) {
  if (status.workspaces.length === 0 && !status.reporting) return null;
  return (
    <section className="card p-4" aria-labelledby="braze-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="braze-heading" className="bodyMdBold">
          Braze and reporting
        </h2>
        {status.workspaces.length > 0 && (
          <p className="bodyXs text-tertiary">
            Nothing in this section sends or schedules a message. Launching stays in Braze.
          </p>
        )}
      </div>

      {status.workspaces.length > 0 && (
        <div className={`mt-3 grid grid-cols-[minmax(0,1fr)] gap-4 ${status.workspaces.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {status.workspaces.map((w) => (
            <Workspace
              key={w.target}
              campaignId={campaignId}
              campaignName={campaignName}
              workspace={w}
              hasAppCopy={status.variables.length > 0}
              canCopyCanvas={status.canCopyCanvas}
              canUploadAppCopy={status.canUploadAppCopy}
              canBuildCanvas={status.canBuildCanvas}
              canCheckByHand={status.canCheckByHand}
              operator={status.operator}
              naming={status.naming}
              emailsReady={emailsReady}
            />
          ))}
        </div>
      )}

      {status.canUploadAppCopy && status.variables.length > 0 && status.workspaces.length > 0 && (
        <details className="mt-4 bodyXs">
          <summary className="cursor-pointer text-tertiary">
            Variables the app copy block defines ({status.variables.length})
        </summary>
        <p className="mt-2 text-tertiary">
          In a Canvas step, start every field (title, header, body, each button) with the block, then use a variable where its text goes: Braze fills in each field on its own. For example{" "}
          <code className="font-mono">{`{{${status.variables[0].name}}}`}</code>.
        </p>
        <Table size="sm" bordered className="mt-2" aria-label="Variables the app copy block defines">
            <TableHeader>
              <TableHead>Variable</TableHead>
              <TableHead>Send</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead>Field</TableHead>
            </TableHeader>
            <TableBody>
              {status.variables.map((v) => (
                <TableRow key={v.name}>
                  <TableCell className="font-mono bodyXs">{v.name}</TableCell>
                  <TableCell className="bodyXs">{[v.send, v.variant].filter(Boolean).join(" · ")}</TableCell>
                  <TableCell className="bodyXs">{v.channel}</TableCell>
                  <TableCell className="bodyXs">{v.label}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
      )}

      {status.reporting && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-secondary pt-3 bodySm">
          <span className="w-24 shrink-0 font-medium">Reporting</span>
          {"url" in status.reporting ? (
            <a className="text-accent underline" href={status.reporting.url} target="_blank" rel="noopener noreferrer">
              Open this campaign&apos;s dashboard
            </a>
          ) : "waitingFor" in status.reporting ? (
            <span className="text-tertiary">
              The dashboard link appears once the campaign has {status.reporting.waitingFor.join(" and ")}.
            </span>
          ) : (
            <span className="text-critical">{status.reporting.error}</span>
          )}
        </div>
      )}

      {status.results && <BrazeResults campaignId={campaignId} results={status.results} />}
    </section>
  );
}

function Workspace({
  campaignId,
  campaignName,
  workspace: w,
  hasAppCopy,
  canCopyCanvas,
  canUploadAppCopy,
  canBuildCanvas,
  canCheckByHand,
  operator,
  naming,
  emailsReady,
}: {
  campaignId: string;
  campaignName: string;
  workspace: WorkspaceStatus;
  hasAppCopy: boolean;
  canCopyCanvas: boolean;
  canUploadAppCopy: boolean;
  canBuildCanvas: boolean;
  canCheckByHand: boolean;
  operator: BrazeStatus["operator"];
  naming: NamingRules | null;
  emailsReady: boolean;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<"emails" | "appCopy" | "canvas" | null>(null);
  const [notes, setNotes] = useState<Partial<Record<"emails" | "appCopy" | "canvas", Note>>>({});
  /** `check`: picking the Canvas the Operator built, to check it rather than only link it. */
  const [picking, setPicking] = useState<false | "link" | "check">(false);

  const production = w.target === "production";
  const run = (row: "emails" | "appCopy" | "canvas", work: () => Promise<Note>) =>
    start(async () => {
      setBusy(row);
      setNotes((n) => ({ ...n, [row]: undefined }));
      try {
        const note = await work();
        setNotes((n) => ({ ...n, [row]: note }));
        router.refresh();
      } catch (e) {
        setNotes((n) => ({ ...n, [row]: { tone: "fail", lines: [errorMessage(e)] } }));
      } finally {
        setBusy(null);
      }
    });
  /** Production is where customers are: say so before writing there. */
  const sure = async (what: string, effect: string) =>
    !production ||
    (await confirm({
      title: `Upload ${what} to ${w.name}?`,
      body: `This is the production workspace. Nothing is sent or scheduled. ${effect}`,
      confirmLabel: "Upload to production",
    }));

  const uploadEmails = async () => {
    if (!(await sure("the emails", "The templates are created, or updated if they were uploaded before."))) return;
    run("emails", async () => {
      const out = await uploadToBraze(campaignId, w.target);
      if (!out.ok)
        return {
          tone: "fail",
          lines: [`Not uploaded. ${out.message}${out.uploaded.length ? ` ${out.uploaded.length} email(s) were uploaded before this.` : ""}`],
        };
      const verb = { created: "Created", updated: "Updated", unchanged: "Unchanged" } as const;
      return {
        tone: out.warnings.length || out.emails.some((e) => !e.verified) ? "warn" : "ok",
        lines: [
          ...out.emails.map((e) => `${verb[e.action]}: ${e.name}${e.verified ? "" : e.unchecked ? " (not checked)" : " (Braze stored different bytes)"}`),
          ...out.images.map((i) => `${i.action === "uploaded" ? "Image added to the media library" : "Image already in the media library"}: ${i.file}`),
          ...out.warnings,
        ],
      };
    });
  };

  const uploadAppCopy = async () => {
    if (!(await sure("the app copy", "Every message that already includes this block shows the new copy from then on."))) return;
    run("appCopy", async () => {
      const out = await uploadAppCopyToBraze(campaignId, w.target);
      if (!out.ok) return { tone: "fail", lines: [`Not uploaded. ${out.message}`] };
      const verb = { created: "Created", updated: "Updated", unchanged: "Unchanged" } as const;
      return {
        tone: out.verified ? "ok" : "warn",
        lines: [
          `${verb[out.action]}: ${out.blockName}, ${out.variables} variable${out.variables === 1 ? "" : "s"}.`,
          ...(out.verified ? [] : ["Braze stored different content than was sent. Check the block in Braze."]),
        ],
      };
    });
  };

  const canvasNote = (out: CanvasOutcome | null): Note => {
    if (!out) return { tone: "fail", lines: ["No Canvas is linked."] };
    if (!out.ok) return { tone: "fail", lines: [out.message] };
    const steps = out.canvas.steps.length;
    return {
      tone: out.warnings.length ? "warn" : "ok",
      lines: [
        `${out.copied ? "Copied and linked" : "Read from Braze"}: ${out.canvas.name}, ${out.canvas.draft ? "a draft" : "launched"}, ${steps} step${steps === 1 ? "" : "s"}.`,
        ...out.warnings,
        ...out.notes,
      ],
    };
  };

  if (w.error)
    return (
      <div className="rounded-sm border border-secondary p-3">
        <h3 className="bodySmMedium">{w.name}</h3>
        <p className="mt-1 bodyXs text-critical">{w.error}</p>
      </div>
    );

  return (
    <div className="rounded-sm border border-secondary p-3">
      <h3 className="bodySmMedium">{w.name}</h3>
      <dl className="mt-1 divide-y divide-secondary">
        <Row
          label="Emails"
          state={w.emails ? <>{w.emails.count} template{w.emails.count === 1 ? "" : "s"}, last uploaded <When at={w.emails.at} /></> : "Not uploaded yet"}
          done={Boolean(w.emails)}
          note={notes.emails}
        >
          <Button loading={busy === "emails"} startLoader
            type="button"
            variant="accent" appearance="outline" size="sm"
            disabled={pending || !emailsReady}
            title={emailsReady ? undefined : "Assemble the emails first, and fix any that fail."}
            onClick={uploadEmails}
          >
            {busy === "emails" ? "Uploading…" : w.emails ? "Upload again" : "Upload emails"}
          </Button>
        </Row>

        {w.emails && (
          <div className="pb-2.5 pl-3.5 bodyXs">
            <p className="text-tertiary">
              To see the email in different mail clients, open its template in Braze, then Preview &amp; Test, then Inbox Vision.
            </p>
            <ul className="mt-1 space-y-0.5 [overflow-wrap:anywhere]">
              {w.emails.templates.map((t) => (
                <li key={t.id}>
                  {t.name}{" "}
                  {t.url ? (
                    <a className="underline" href={t.url} target="_blank" rel="noreferrer">Open in Braze</a>
                  ) : (
                    <span className="font-mono text-tertiary">{t.id}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {hasAppCopy && (
          <Row
            label="App copy"
            state={w.appCopy ? <>Block <span className="font-mono">{w.appCopy.blockName}</span>, last uploaded <When at={w.appCopy.at} /></> : "Not uploaded yet"}
            done={Boolean(w.appCopy)}
            note={notes.appCopy}
          >
            <Button loading={busy === "appCopy"} startLoader
              type="button"
              variant="accent" appearance="outline" size="sm"
              disabled={pending || !canUploadAppCopy}
              title={canUploadAppCopy ? undefined : "Switched off until the team decides how app copy goes to Braze. Use the app copy sheet in the export for now."}
              onClick={uploadAppCopy}
            >
              {busy === "appCopy" ? "Uploading…" : w.appCopy ? "Upload again" : "Upload app copy"}
            </Button>
          </Row>
        )}

        <Row
          label="Canvas"
          state={
            w.canvas ? (
              <>
                {w.canvas.name} <span className="block font-mono text-tertiary">{w.canvas.id}</span>
              </>
            ) : (
              "Not linked yet"
            )
          }
          done={Boolean(w.canvas)}
          note={notes.canvas}
        >
          {w.canvas && (
            <Button loading={busy === "canvas"} startLoader
              type="button"
              variant="neutral" appearance="outline" size="sm"
              disabled={pending}
              onClick={() => run("canvas", async () => canvasNote(await checkBrazeCanvas(campaignId, w.target)))}
            >
              {busy === "canvas" ? "Reading…" : "Check"}
            </Button>
          )}
          <Button type="button" variant="accent" appearance="outline" size="sm" disabled={pending} onClick={() => setPicking("link")}>
            {w.canvas ? "Change" : "Link a Canvas"}
          </Button>
        </Row>

        {canBuildCanvas && w.emails && (
          <CanvasBuildRow campaignId={campaignId} workspace={w} operator={operator} onBuildByHand={() => setPicking("link")} />
        )}
        {canCheckByHand && w.emails && <OperatorByHandRow campaignId={campaignId} workspace={w} onCheck={() => setPicking("check")} />}
      </dl>

      <CanvasPicker
        open={picking !== false}
        onClose={() => setPicking(false)}
        campaignId={campaignId}
        campaignName={campaignName}
        workspace={picking === "check" ? { ...w, templates: [] } : w}
        canCopy={canCopyCanvas && picking !== "check"}
        naming={naming}
        onPicked={(canvasId, copy, name) => {
          const checking = picking === "check";
          setPicking(false);
          if (checking)
            run("canvas", async () => {
              // The full result shows in the Operator row once the page reloads; here only a refusal.
              const out = await checkCanvasByHand(campaignId, w.target, canvasId);
              return out.ok || out.canvas || out.state === "not_draft"
                ? { tone: out.ok && out.state === "matches" ? "ok" : out.ok ? "warn" : "fail", lines: [`Linked and checked: ${out.canvas?.name ?? canvasId}.`] }
                : { tone: "fail", lines: [out.error] };
            });
          else run("canvas", async () => canvasNote(await linkBrazeCanvas(campaignId, w.target, canvasId, copy, name)));
        }}
      />
    </div>
  );
}

function Row({
  label,
  state,
  done,
  note,
  children,
}: {
  label: string;
  state: React.ReactNode;
  done: boolean;
  note?: Note;
  children: React.ReactNode;
}) {
  return (
    <div className="py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <dt className="flex items-center gap-1.5 bodySmMedium">
            <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${done ? "bg-success" : "bg-neutral-300"}`} />
            {label}
          </dt>
          <dd className={`mt-0.5 pl-3.5 bodyXs [overflow-wrap:anywhere] ${done ? "" : "text-tertiary"}`}>{state}</dd>
        </div>
        <div className="flex shrink-0 gap-2">{children}</div>
      </div>
      {note && (
        <ul role="status" className={`mt-1.5 space-y-0.5 pl-3.5 bodyXs [overflow-wrap:anywhere] ${TONE[note.tone]}`}>
          {note.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Lists the workspace's Canvases, newest first, to pick the one this campaign became. */
function CanvasPicker({
  open,
  onClose,
  campaignId,
  campaignName,
  workspace,
  canCopy,
  naming,
  onPicked,
}: {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  campaignName: string;
  workspace: WorkspaceStatus;
  canCopy: boolean;
  naming: NamingRules | null;
  onPicked: (canvasId: string, copy: boolean, name: string) => void;
}) {
  const [list, setList] = useState<CanvasSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(workspace.canvas?.id ?? "");
  const [copy, setCopy] = useState(false);
  const [template, setTemplate] = useState("");
  const [copyName, setCopyName] = useState(campaignName);
  const nameIssues = checkCampaignName(copyName, naming);
  const nameOk = copyName.trim() !== "" && nameIssues.every((i) => i.level === "rule");
  const nameField = (
    <div className="mt-2 space-y-1">
      <label className="label" htmlFor={`canvas-copy-name-${workspace.target}`}>
        Name of the copy
      </label>
      <Input
        id={`canvas-copy-name-${workspace.target}`}
        size="sm" inputClassName="font-mono"
        value={copyName}
        onChange={(e) => setCopyName(e.target.value)}
      />
      {nameIssues.map((i) => (
        <p key={i.code} className={`bodyXs ${i.level === "limit" ? "text-critical" : "text-warning"}`}>
          {i.message}
        </p>
      ))}
    </div>
  );
  const [attempt, setAttempt] = useState(0);
  const loaded = list !== null;

  // Asked for when the dialog first opens, not on every Output page load.
  useEffect(() => {
    if (!open || loaded) return;
    let stale = false;
    setLoading(true);
    setError(null);
    canvasesInBraze(campaignId, workspace.target)
      .then((out) => {
        if (stale) return;
        if ("error" in out) setError(out.error);
        else setList(out.canvases);
      })
      .catch((e) => !stale && setError(errorMessage(e)))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [open, loaded, attempt, campaignId, workspace.target]);

  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter((c) => !q || c.name.toLowerCase().includes(q) || c.id.toLowerCase() === q).slice(0, 50);
  // A pasted id that is not in the list (an archived Canvas, say) can still be linked.
  const pasted = /^[0-9a-f-]{20,}$/i.test(query.trim()) && !shown.some((c) => c.id === query.trim()) ? query.trim() : "";
  const target = pasted || chosen;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Which Canvas in ${workspace.name}?`}
      description="The Canvas that sends this campaign. Its id is what the reporting link is filtered by."
    >
      {workspace.templates.length > 0 && (
        <div className="mt-4 rounded-sm border border-secondary p-3">
          <label className="label" htmlFor={`canvas-template-${workspace.target}`}>
            Start from a template
          </label>
          <div className="flex flex-wrap gap-2">
            <SelectField
              id={`canvas-template-${workspace.target}`}
              className="min-w-0 flex-1"
              value={template}
              disabled={!canCopy}
              onChange={(value) => setTemplate(value)}
              options={[
                { value: "", label: "Pick a template type" },
                ...workspace.templates.map((t) => ({ value: t.canvasId, label: t.name })),
              ]}
            />
            <Button
              type="button"
              variant="accent" size="sm"
              disabled={!canCopy || !template || !nameOk}
              onClick={() => onPicked(template, true, copyName)}
            >
              Copy and link
            </Button>
          </div>
          {canCopy && nameField}
          <p className="mt-1.5 bodyXs text-tertiary">
            {canCopy ? (
              <>
                Makes a draft copy with this name and links it. The copy still holds the template&apos;s messages: open each step in
                Braze and pick the uploaded template.
              </>
            ) : (
              "Copying is switched off. An admin can turn it on with BRAZE_CANVAS_DUPLICATE."
            )}
          </p>
        </div>
      )}

      <label className="label mt-4" htmlFor={`canvas-search-${workspace.target}`}>
        {workspace.templates.length > 0 ? "Or link a Canvas that already exists: search by name, or paste its id" : "Search by name, or paste a Canvas id"}
      </label>
      <Input
        id={`canvas-search-${workspace.target}`}
        size="sm"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
      />
      <div className="mt-2 max-h-64 overflow-y-auto rounded-sm border border-secondary">
        {loading && <p className="p-3 bodyXs text-tertiary">Reading the Canvases in {workspace.name}…</p>}
        {error && (
          <p className="p-3 bodyXs text-critical">
            {error}{" "}
            <button type="button" className="underline" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {list && shown.length === 0 && (
          <p className="p-3 bodyXs text-tertiary">
            {pasted ? "Not in the list, but it can be linked by its id." : "No Canvas matches."}
          </p>
        )}
        {shown.length > 0 && (
          <RadioGroup aria-label="Canvases" value={target ?? ""} onChange={setChosen} className="w-full gap-0">
            {shown.map((c) => (
              <div key={c.id} className={`px-3 py-2 hover:bg-primary ${target === c.id ? "bg-accent-subtle/60" : ""}`}>
                <RadioGroupItem
                  value={c.id}
                  label={
                    <span className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 bodySm">
                      <span className="min-w-0 flex-1 break-words">{c.name}</span>
                      {c.lastEdited && (
                        <span className="shrink-0 bodyXs text-tertiary" suppressHydrationWarning>
                          {new Date(c.lastEdited).toLocaleDateString()}
                        </span>
                      )}
                    </span>
                  }
                />
              </div>
            ))}
          </RadioGroup>
        )}
      </div>
      {list && list.length > shown.length && !q && (
        <p className="mt-1 bodyXs text-tertiary">Showing the 50 edited most recently of {list.length}. Search to find others.</p>
      )}

      {canCopy && (
        <div className="mt-3">
          <Checkbox
            className="shrink-0"
            checked={copy}
            onChange={setCopy}
            label={
              <span className="bodySm">
                Start a new Canvas as a copy of this one
                <span className="block bodyXs text-tertiary">
                  The copy is a draft and still holds the base Canvas&apos;s messages. Open each step in Braze and pick the uploaded template.
                </span>
              </span>
            }
          />
        </div>
      )}
      {canCopy && copy && nameField}

      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="neutral" appearance="outline" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" variant="accent" size="sm" disabled={!target || (copy && !nameOk)} onClick={() => onPicked(target, copy, copyName)}>
          {copy ? "Copy and link" : "Link this Canvas"}
        </Button>
      </div>
    </Modal>
  );
}
