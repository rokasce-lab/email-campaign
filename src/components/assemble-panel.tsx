"use client";

import { Note } from "@/components/note";
import { Button } from "@aurora-reactkit/components/button";
import Link from "next/link";
import { useState, useTransition } from "react";
import { fixTarget } from "@/lib/output-fix-links";
import { errorMessage } from "@/lib/error-message";
import { assembleCampaign } from "@/server/actions/render";
import { BrazePanel } from "@/components/braze-panel";
import { InboxTestPanel } from "@/components/inbox-test-panel";
import type { InboxTestView } from "@/server/braze/inbox-test";
import type { BrazeStatus } from "@/server/braze/status";
import type { BrazeOutput, ValidationReport } from "@/lib/schemas/types";
import { previewHtml } from "@/lib/preview-html";
import { Segmented } from "@/components/segmented";

export type RenderRow = {
  id: string;
  html: string;
  plainText: string;
  htmlHash: string;
  status: string;
  report: ValidationReport;
  touchpointKey: string;
  variantKey: string;
  /** Resolved from the brief on the server — a reader never sees a key. */
  touchpointName: string;
  variantLabel: string;
  /** False once the copy it was built from has a newer version. */
  current: boolean;
};

/** Step 5, Output: assemble, look at each email, download the export. */

/** What assembly turned into Braze Liquid, in one line. */
const brazeLine = (b: BrazeOutput): string =>
  [
    b.tokens.length ? `Liquid: ${b.tokens.join(", ")} in place of the deal values` : "Liquid: no deal values quoted",
    b.contentBlock && "content block included",
    b.dpBranch && "main and DP in one body",
    b.translated && "translation tags on every copy slot",
  ]
    .filter(Boolean)
    .join(" · ");

export function AssemblePanel({
  campaignId,
  renders,
  previewImages,
  canAssemble,
  canExport,
  exportNote,
  campaignName,
  braze,
  inboxTest,
}: {
  campaignId: string;
  renders: RenderRow[];
  /** Email image src to the app's copy of the file, for the preview only. */
  previewImages: Record<string, string>;
  canAssemble: boolean;
  canExport: boolean;
  /** Why the export is closed, in words, or null when nothing needs saying. */
  exportNote: string | null;
  campaignName: string;
  /** Where the campaign stands in Braze and reporting; null when it can't be handed over yet. */
  braze: BrazeStatus | null;
  /** The inbox test, for whoever may send one; null when there is nothing to show. */
  inboxTest: InboxTestView | null;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState(renders[0]?.id ?? null);
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [dark, setDark] = useState(false);
  const [showText, setShowText] = useState(false);

  // Fall back to the first render so the preview appears right after the
  // first assemble instead of waiting for a click.
  const current = renders.find((r) => r.id === selected) ?? renders[0] ?? null;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3 p-4">
        {canAssemble && (
          <Button loading={pending} startLoader
            type="button"
            variant="accent" size="sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setMessage(null);
                try {
                  const r = await assembleCampaign(campaignId);
                  setMessage(
                    `${r.rendered} render(s) passed validation, ${r.failed} failed.`,
                  );
                } catch (e) {
                  setMessage(errorMessage(e));
                }
              })
            }
          >
            {pending ? "Assembling…" : "Assemble HTML"}
          </Button>
        )}
        {canExport ? (
          <>
            <ExportButton campaignId={campaignId} only="templates" label="Download email templates (.zip)" />
            <ExportButton campaignId={campaignId} label="Download all (.zip)" />
          </>
        ) : (
          renders.length > 0 && exportNote && (
            <span className="bodyXs text-tertiary">{exportNote}</span>
          )
        )}
        {message && (
          <span className="bodySm text-tertiary">{message}</span>
        )}
        {renders.some((r) => !r.current) && (
          <span className="bodySm text-critical">
            The copy changed after some emails were assembled. Assemble again before exporting.
          </span>
        )}
      </div>

      {braze && (
        <BrazePanel
          campaignId={campaignId}
          campaignName={campaignName}
          status={braze}
          emailsReady={renders.length > 0 && renders.every((r) => r.current && r.status !== "failed")}
        />
      )}

      {inboxTest && <InboxTestPanel campaignId={campaignId} view={inboxTest} />}

      {renders.length === 0 ? (
        <p className="card p-6 bodySm text-tertiary">
          Nothing assembled yet. Assembly needs approved copy and, if the
          template has an image slot, an approved hero.
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside
            className="card divide-y divide-secondary self-start overflow-hidden lg:sticky lg:top-4"
            aria-label="Assembled emails"
          >
            {renders.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelected(r.id)}
                aria-current={r.id === current?.id ? "true" : undefined}
                className={`w-full border-l-2 px-3 py-2.5 text-left hover:bg-primary ${
                  r.id === current?.id
                    ? "border-l-accent bg-accent-subtle/60"
                    : "border-l-transparent"
                }`}
              >
                <p className="bodySmMedium">
                  {[r.touchpointName || r.touchpointKey, r.variantLabel || null]
                    .filter(Boolean)
                    .join(" · ") || "Email"}
                </p>
                <p className="bodyXs">
                  <span
                    className={
                      r.report.errors.length
                        ? "text-critical"
                        : "text-success"
                    }
                  >
                    {r.report.errors.length
                      ? `${r.report.errors.length} blocking`
                      : "validated"}
                  </span>
                  {r.report.warnings.length > 0 && (
                    <span className="text-warning">
                      {" "}
                      · {r.report.warnings.length} to check
                    </span>
                  )}
                  {!r.current && (
                    <span className="text-critical"> · out of date</span>
                  )}
                </p>
              </button>
            ))}
          </aside>

          {current && (
            <div className="min-w-0 space-y-4">
              <div className="card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Segmented
                    label="Preview width"
                    value={width}
                    onChange={setWidth}
                    options={[{ value: "desktop", label: "Desktop" }, { value: "mobile", label: "Mobile" }]}
                  />
                  <Segmented
                    label="Colour scheme"
                    value={dark ? "dark" : "light"}
                    onChange={(v) => setDark(v === "dark")}
                    options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
                  />
                  <Segmented
                    label="Format"
                    value={showText ? "text" : "html"}
                    onChange={(v) => setShowText(v === "text")}
                    options={[{ value: "html", label: "HTML" }, { value: "text", label: "Plain text" }]}
                  />
                  <span
                    className="ml-auto font-mono bodyXs text-tertiary"
                    title="Size of the HTML and the start of its hash"
                  >
                    {(current.report.stats.bytes / 1024).toFixed(1)} KB ·{" "}
                    {current.htmlHash.slice(0, 12)}
                  </span>
                </div>

                <div
                  className="mt-3 overflow-x-auto rounded-sm p-3"
                  style={{ background: dark ? "#111318" : "#eef1f5" }}
                >
                  {showText ? (
                    <pre className="w-full overflow-x-auto whitespace-pre-wrap rounded-xs bg-secondary p-4 bodyXs">
                      {current.plainText}
                    </pre>
                  ) : (
                    <iframe
                      title="Email preview"
                      // Same origin so the session cookie reaches /api/assets;
                      // scripts stay blocked without allow-scripts.
                      sandbox="allow-same-origin"
                      srcDoc={previewHtml(current.html, previewImages)}
                      style={{
                        display: "block",
                        margin: "0 auto",
                        width: width === "desktop" ? 680 : 390,
                        height: 720,
                        border: 0,
                        background: "#fff",
                        colorScheme: dark ? "dark" : "light",
                      }}
                    />
                  )}
                </div>
              </div>

              <ReportCard campaignId={campaignId} report={current.report} />
            </div>
          )}
        </div>
      )}

    </div>
  );
}

/**
 * Fetches the ZIP rather than linking to it, so a refusal (wrong state, wrong
 * role) shows here instead of navigating away to a bare text page.
 */
function ExportButton({ campaignId, only, label }: { campaignId: string; only?: "templates"; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/campaigns/${campaignId}/export${only ? `?only=${only}` : ""}`);
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      const blob = await res.blob();
      const name =
        res.headers
          .get("Content-Disposition")
          ?.match(/filename="([^"]+)"/)?.[1] ?? "export.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button loading={busy} startLoader type="button" variant="neutral" appearance="outline" size="sm" disabled={busy} onClick={download}>
        {busy ? "Preparing…" : label}
      </Button>
      {error && <span role="alert" className="bodyXs text-critical">{error}</span>}
    </span>
  );
}

function FixLinkFor({ campaignId, rule }: { campaignId: string; rule: string }) {
  const target = fixTarget(campaignId, rule);
  if (!target) return null;
  return (
    <Link href={target.href} className="ml-2 font-medium underline underline-offset-2">
      {target.text}
    </Link>
  );
}

function ReportCard({ campaignId, report }: { campaignId: string; report: ValidationReport }) {
  return (
    <div className="card space-y-3 p-5">
      <h3 className="bodyMdBold">Validation report</h3>
      {report.braze && (
        <p className="bodyXs text-tertiary">{brazeLine(report.braze)}</p>
      )}
      {report.errors.length === 0 && report.warnings.length === 0 && (
        <p className="bodyXs text-success">Everything passes.</p>
      )}
      {report.errors.map((e, i) => (
        <Note key={i} tone="critical">
          <span className="font-medium uppercase">Blocks</span> {e.detail}
          {e.span && <code className="ml-1 rounded-xs bg-secondary/70 px-1">{e.span}</code>}
          <FixLinkFor campaignId={campaignId} rule={e.rule} />
        </Note>
      ))}
      {report.warnings.map((w, i) => (
        <Note key={i} tone="warning">
          <span className="font-medium uppercase">Check</span> {w.detail}
          {w.span && <code className="ml-1 rounded-xs bg-secondary/70 px-1">{w.span}</code>}
          <FixLinkFor campaignId={campaignId} rule={w.rule} />
        </Note>
      ))}
      <p className="bodyXs text-tertiary">
        {report.stats.imageCount} image(s) · {report.stats.linkCount} link(s) ·{" "}
        {(report.stats.bytes / 1024).toFixed(1)} KB of the 102 KB Gmail limit
      </p>
    </div>
  );
}
