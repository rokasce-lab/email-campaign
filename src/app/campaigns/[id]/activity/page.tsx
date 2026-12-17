import { approvalsForCampaign, campaignEvents } from "@/server/actions/campaigns";
import { gateLabel } from "@/server/workflow/gates";
import { describeEvent } from "@/lib/event-labels";
import { ruleExceptionsFor } from "@/server/actions/rule-exceptions";
import { RuleExceptions } from "@/components/rule-exceptions";

export const dynamic = "force-dynamic";

/** The audit trail. Append-only: every transition, version, approval and export. */
export default async function ActivityPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [events, approvals, exceptions] = await Promise.all([
    campaignEvents(id, 200),
    approvalsForCampaign(id),
    ruleExceptionsFor(id),
  ]);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section>
        <h2 className="mb-3 bodyMdBold">Sign-offs</h2>
        <div className="card divide-y divide-secondary">
          {approvals.length === 0 && (
            <p className="p-4 bodySm text-tertiary">
              No sign-offs recorded yet.
            </p>
          )}
          {approvals.map((a) => (
            <div key={a.id} className="p-4 bodySm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {gateLabel(a.gate)}
                </span>
                <span
                  className={
                    a.voidedAt
                      ? "bodyXs text-critical"
                      : "bodyXs text-success"
                  }
                >
                  {a.voidedAt ? "voided" : "live"}
                </span>
              </div>
              <p className="bodyXs text-tertiary">
                {a.approverName} · {a.createdAt.toLocaleString()}
              </p>
              {a.voidedReason && (
                <p className="mt-1 bodyXs text-critical">
                  {a.voidedReason}
                </p>
              )}
            </div>
          ))}
        </div>
        {/* What reviewers signed off with: the guardrails someone set aside. Withdrawn on the copy tab. */}
        <div className="mt-6 empty:hidden">
          <RuleExceptions exceptions={exceptions} canWithdraw={false} />
        </div>
      </section>

      <section>
        <h2 className="mb-3 bodyMdBold">What happened</h2>
        <div className="card max-h-[36rem] divide-y divide-secondary overflow-y-auto">
          {events.length === 0 && (
            <p className="p-4 bodySm text-tertiary">Nothing has happened yet.</p>
          )}
          {events.map((e) => (
            <div key={e.id} className="p-3 bodyXs">
              <div className="flex items-baseline justify-between gap-2">
                <span>{describeEvent(e.type, e.payload, e.actorName)}</span>
                <span className="shrink-0 text-tertiary">
                  {e.createdAt.toLocaleString()}
                </span>
              </div>
              {e.payload != null && (
                <details className="mt-1">
                  <summary className="cursor-pointer body2xs text-tertiary">
                    details
                  </summary>
                  <pre className="mt-1 whitespace-pre-wrap break-all font-mono body2xs text-tertiary">
                    {e.type} · {JSON.stringify(e.payload)}
                  </pre>
                </details>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
