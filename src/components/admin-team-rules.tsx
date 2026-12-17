"use client";

import { Checkbox } from "@aurora-reactkit/components/checkbox";
import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { useConfirm } from "@/components/dialog";
import { SectionBody } from "@/components/rule-section";
import { RulesImpactPreview } from "@/components/rules-impact";
import type { RuleImport } from "@/server/rules/reading";
import type { Limits } from "@/server/guardrails/lint";
import {
  limitNotices,
  namingProblems,
  RULE_SECTIONS,
  scopeFromTitle,
  sectionCleared,
  sectionHeld,
  scopeLabel,
  slotKitsFor,
  templateSlotProblems,
  type Product,
  SECTION_LABELS,
  type RuleScope,
  type RuleSection,
  type RuleSource,
  type RulesProposal,
  type NamingRules,
  type TeamRules,
} from "@/lib/rules/team-rules";
import {
  proposeRulesFromConfluence,
  proposeRulesFromPdf,
  checkAllRulePages,
  type PageCheck,
  removeAllTeamRules,
  restoreTeamRules,
  saveNamingOptional,
  saveTeamRules,
  type RulesVersion,
} from "@/server/actions/rules";

/** Which naming parts may be left out, chosen here rather than on the page. */
function NamingOptional({ naming, scope }: { naming: NamingRules; scope: RuleScope }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [optional, setOptional] = useState(() => naming.parts.map((p) => p.optional));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const changed = optional.some((o, i) => o !== naming.parts[i].optional);
  const problems = namingProblems({ ...naming, parts: naming.parts.map((p, i) => ({ ...p, optional: optional[i] })) });

  return (
    <fieldset className="space-y-2 rounded-sm border border-secondary p-3">
      <legend className="px-1 bodyXsMedium">Which parts can be left out</legend>
      <ul className="space-y-1 bodyXs">
        {naming.parts.map((p, i) => (
          <li key={`${i}-${p.label}`}>
            <Checkbox
              checked={optional[i]}
              disabled={pending}
              onChange={(on) => {
                const next = [...optional];
                next[i] = on;
                setOptional(next);
                setSaved(false);
                setError(null);
              }}
              label={
                <span className="flex items-center gap-2 bodyXs">
                  <span>
                    {p.label}
                    {p.scope === "email" && <span className="text-tertiary"> (email names only)</span>}
                  </span>
                  <span className="text-tertiary">{optional[i] ? "Optional" : "Required"}</span>
                </span>
              }
            />
          </li>
        ))}
      </ul>
      {changed &&
        problems.map((p) => (
          <p key={p} role="alert" className="bodyXs text-critical">
            {p}
          </p>
        ))}
      {error && (
        <p role="alert" className="bodyXs text-critical">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="accent" appearance="outline" size="sm"
          disabled={pending || !changed || problems.length > 0}
          onClick={() =>
            start(async () => {
              const out = await saveNamingOptional({ scope, parts: naming.parts.map((p, i) => ({ label: p.label, optional: optional[i] })) });
              if (!out.ok) return setError(out.error);
              setSaved(true);
              router.refresh();
            })
          }
        >
          Save optional parts
        </Button>
        {saved && !changed && <span className="bodyXs text-success">Saved.</span>}
      </div>
    </fieldset>
  );
}

const sourceLine = (s: RuleSource) =>
  `From "${s.title}" (${s.origin.kind === "pdf" ? "PDF" : "Confluence"}), imported ${new Date(s.importedAt).toLocaleDateString()} by ${s.importedBy}.`;

const covers = (p: RulesProposal): RuleSection[] => RULE_SECTIONS.filter((s) => sectionHeld(p, s));

/** What a reading would change: the sections it gives, and the ones it clears with a table left with only its first row. */
const changes = (p: RulesProposal): RuleSection[] => RULE_SECTIONS.filter((s) => sectionHeld(p, s) || sectionCleared(p, s));

const EMPTY: RulesProposal = {
  naming: null,
  footerBlocks: null,
  buttonColours: null,
  voice: null,
  visualGuidance: null,
  examples: null,
  templateSlots: null,
  bannedPhrases: null,
  warningPhrases: null,
  allowedLinks: null,
  disclaimerWording: null,
  checks: null,
  limits: null,
};

type Proposal = Extract<RuleImport, { ok: true }>;

/** What stops a reading being saved for these products: its own problems, and template slots their email template doesn't have. */
const problemsFor = (proposal: Proposal, scope: RuleScope | "", products: Product[]): string[] => [
  ...proposal.problems,
  ...(scope && proposal.proposal.templateSlots ? templateSlotProblems(proposal.proposal.templateSlots, slotKitsFor(scope, products)) : []),
];

/** One page's reading beside the rules in use, for the admin to save or discard. */
function ProposalReview({
  proposal,
  rules,
  products,
  onDone,
  scope: chosen,
  onScope,
  discardable = true,
}: {
  proposal: Proposal;
  rules: TeamRules;
  products: Product[];
  onDone: (message: string | null) => void;
  /** Held by the caller when it saves several proposals at once. */
  scope?: RuleScope | "";
  onScope?: (scope: RuleScope | "") => void;
  discardable?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  /** "" until chosen: a page naming a product that isn't in the list must not land on all products unasked. */
  const [own, setOwn] = useState<RuleScope | "">(() => scopeFromTitle(proposal.title, products) ?? "");
  const scope = chosen ?? own;
  const setScope = onScope ?? setOwn;
  const label = (s: RuleScope) => scopeLabel(s, products);
  const setOf = (s: RuleScope) => (s === "all" ? rules.all : (rules.products[s] ?? EMPTY));
  const problems = problemsFor(proposal, scope, products);

  return (
    <div className="space-y-3 rounded-sm border border-secondary p-3">
      <p className="bodySmMedium">What the app read from &quot;{proposal.title}&quot;</p>
      <label className="flex items-center gap-2 bodyXs">
        Applies to
        <SelectField
          className="w-auto"
          value={scope}
          disabled={pending}
          onChange={(value) => setScope(value)}
          options={[
            ...(scope === "" ? [{ value: "", label: "Choose…" }] : []),
            ...["all", ...products.map((p) => p.id)].map((s) => ({ value: s, label: s === "all" ? "All products" : `${label(s)} campaigns` })),
          ]}
        />
      </label>
      {scope === "" && (
        <p role="alert" className="bodyXs text-critical">
          The title names a product that isn&apos;t in the product list. Choose who these rules are for, or add the product under Products first.
        </p>
      )}
      {changes(proposal.proposal).map((s) => (
        <div key={s} className="grid gap-3 md:grid-cols-2">
          <div>
            <p className="bodyXsMedium">
              {SECTION_LABELS[s]}: now{scope && `, for ${label(scope)}`}
            </p>
            <SectionBody section={s} value={scope ? setOf(scope)[s] : null} />
          </div>
          <div>
            <p className="bodyXsMedium">{SECTION_LABELS[s]}: from this page</p>
            {sectionCleared(proposal.proposal, s) ? (
              <p className="bodyXs text-tertiary">None. The page has this table with only its heading row, so saving removes the ones saved before.</p>
            ) : (
              <SectionBody section={s} value={proposal.proposal[s]} />
            )}
          </div>
        </div>
      ))}
      {[...problems, ...(error ? [error] : [])].map((p) => (
        <p key={p} role="alert" className="bodyXs text-critical">
          {p}
        </p>
      ))}
      <RulesImpactPreview
        change={scope ? { kind: "import", title: proposal.title, origin: proposal.origin, proposal: proposal.proposal, scope } : null}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="accent" size="sm"
          disabled={pending || problems.length > 0 || scope === ""}
          onClick={() =>
            start(async () => {
              const out = await saveTeamRules({ title: proposal.title, origin: proposal.origin, proposal: proposal.proposal, scope });
              if (!out.ok) return setError(out.error);
              onDone(out.version === null ? "Saved. The rules are the same as before, so no new version was made." : `Saved as version ${out.version}.`);
              router.refresh();
            })
          }
        >
          Save these rules
        </Button>
        {discardable && (
          <Button type="button" variant="neutral" appearance="outline" size="sm" disabled={pending} onClick={() => onDone(null)}>
            Discard
          </Button>
        )}
      </div>
    </div>
  );
}

const CHECK_LINES: Record<Exclude<PageCheck["status"], "proposal" | "error">, string> = {
  unchanged: "Not changed in Confluence since its rules were last settled. Not read again.",
  "no-rules": "Read: it holds none of the rules the app checks.",
  same: "Read: changed in Confluence, but its rules are the same as the ones in use.",
};

/** Every page under the knowledge base page: only pages changed in Confluence are read, and only changed rules are proposed. */
function CheckAllPages({ rules, products }: { rules: TeamRules; products: Product[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [pages, setPages] = useState<PageCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [scopes, setScopes] = useState<Record<string, RuleScope | "">>({});
  const waiting = (pages ?? []).flatMap((p) => (p.status === "proposal" && !saved[p.id] ? [{ ...p, proposal: p.proposal }] : []));
  const ready = waiting.filter((p) => scopes[p.id] && problemsFor(p.proposal, scopes[p.id], products).length === 0);

  const saveAll = () =>
    start(async () => {
      setError(null);
      for (const p of ready) {
        const out = await saveTeamRules({ title: p.proposal.title, origin: p.proposal.origin, proposal: p.proposal.proposal, scope: scopes[p.id] });
        if (!out.ok) {
          setError(`"${p.title}": ${out.error}`);
          continue;
        }
        const message = out.version === null ? "Saved. The rules are the same as before, so no new version was made." : `Saved as version ${out.version}.`;
        setSaved((s) => ({ ...s, [p.id]: message }));
      }
      router.refresh();
    });

  return (
    <div className="space-y-3 border-t border-secondary pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="accent" appearance="outline" size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              setSaved({});
              try {
                const out = await checkAllRulePages();
                if (!out.ok) return setError(out.error);
                setPages(out.pages);
                setScopes(Object.fromEntries(out.pages.map((p) => [p.id, scopeFromTitle(p.title, products) ?? ""])));
              } catch (e) {
                setError(errorMessage(e));
              }
            })
          }
        >
          Check all knowledge-base pages
        </Button>
        <span className="bodyXs text-tertiary">
          {pending ? "Checking… pages changed in Confluence are read by the AI, which takes a little while each." : "Reads only the pages changed in Confluence since their rules were settled."}
        </span>
      </div>
      {error && (
        <p role="alert" className="bodyXs text-critical">
          {error}
        </p>
      )}
      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="accent" size="sm" disabled={pending || ready.length === 0} onClick={saveAll}>
            Save all {ready.length} {ready.length === 1 ? "page" : "pages"}
          </Button>
          {ready.length < waiting.length && (
            <span className="bodyXs text-tertiary">
              {waiting.length - ready.length} need a product chosen or a problem fixed first, below.
            </span>
          )}
        </div>
      )}
      {pages && (
        <ul className="space-y-3">
          {pages.map((p) => (
            <li key={p.id} className="space-y-1">
              <p className="bodyXs">
                <span className="font-medium">{p.title}</span>
                {p.version !== null && <span className="text-tertiary"> (Confluence version {p.version})</span>}
              </p>
              {saved[p.id] ? (
                <p className="bodyXs text-success">{saved[p.id]}</p>
              ) : p.status === "proposal" ? (
                <ProposalReview
                  proposal={p.proposal}
                  rules={rules}
                  products={products}
                  scope={scopes[p.id] ?? ""}
                  onScope={(scope) => setScopes((s) => ({ ...s, [p.id]: scope }))}
                  discardable={false}
                  onDone={(message) => message && setSaved((s) => ({ ...s, [p.id]: message }))}
                />
              ) : p.status === "error" ? (
                <p role="alert" className="bodyXs text-critical">
                  {p.detail}
                </p>
              ) : (
                <p className="bodyXs text-tertiary">{CHECK_LINES[p.status]}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Every rule gone, to build them again from the pages; the history keeps them for Restore. */
function RemoveAllRules() {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1 border-t border-secondary pt-4">
      <Button
        type="button"
        variant="critical" size="sm"
        disabled={pending}
        onClick={async () => {
          const sure = await confirm({
            title: "Remove all team rules?",
            body: "Every product's naming rules, footer blocks, colours, voice, visual guidance, examples, template slots, lists, checks and limits are removed. Until you import the pages again, campaigns are not checked against them and the AI and the guardrails go back to what Settings has. The next check reads every knowledge-base page again. Your Block, Advise and Off choices under Rule states stay as they are. You can bring these rules back from the history with Restore.",
            confirmLabel: "Remove all rules",
            tone: "danger",
          });
          if (!sure) return;
          start(async () => {
            setError(null);
            const out = await removeAllTeamRules();
            if (!out.ok) return setError(out.error);
            router.refresh();
          });
        }}
      >
        Remove all rules
      </Button>
      <p className="bodyXs text-tertiary">To start again from the knowledge-base pages. The history keeps what you remove.</p>
      {error && (
        <p role="alert" className="bodyXs text-critical">
          {error}
        </p>
      )}
    </div>
  );
}

/** Each change to the rules, newest first, with a way back to any earlier one. */
function RulesHistory({ versions }: { versions: RulesVersion[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<number | null>(null);
  if (versions.length === 0)
    return <p className="bodyXs text-tertiary">No changes recorded yet. Each change to the rules from now on is kept here.</p>;
  const current = versions[0].versionNo;
  return (
    <div className="space-y-2">
      <ol className="space-y-1 bodyXs">
        {versions.map((v) => (
          <li key={v.versionNo} className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">Version {v.versionNo}</span>
            <span className="text-tertiary">
              {new Date(v.createdAt).toLocaleString()}
              {v.createdBy ? ` by ${v.createdBy}` : ""}
            </span>
            <span>{v.summary}</span>
            {v.versionNo === current ? (
              <span className="text-tertiary">(in use)</span>
            ) : (
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    setError(null);
                    const out = await restoreTeamRules(v.versionNo);
                    if (!out.ok) return setError(out.error);
                    setPreviewing(null);
                    router.refresh();
                  })
                }
              >
                Restore
              </Button>
            )}
            {v.versionNo !== current && (
              <Button
                type="button"
                variant="neutral" appearance="outline" size="sm"
                disabled={pending}
                onClick={() => setPreviewing(previewing === v.versionNo ? null : v.versionNo)}
              >
                {previewing === v.versionNo ? "Hide preview" : "Preview"}
              </Button>
            )}
          </li>
        ))}
      </ol>
      {previewing !== null && (
        <div className="space-y-1">
          <p className="bodyXsMedium">Restoring version {previewing}:</p>
          <RulesImpactPreview key={previewing} change={{ kind: "restore", versionNo: previewing }} auto />
        </div>
      )}
      {error && (
        <p role="alert" className="bodyXs text-critical">
          {error}
        </p>
      )}
    </div>
  );
}

export function TeamRulesSetting({
  rules,
  versions,
  products,
  confluenceConnected,
  settingsLimits,
}: {
  rules: TeamRules;
  versions: RulesVersion[];
  products: Product[];
  confluenceConnected: boolean;
  /** Guardrail limits in Settings, to say where a page's limit is not the one campaigns get. */
  settingsLimits: Limits;
}) {
  const scopes: RuleScope[] = ["all", ...products.map((p) => p.id), ...Object.keys(rules.products).filter((id) => !products.some((p) => p.id === id))];
  const setOf = (scope: RuleScope) => (scope === "all" ? rules.all : (rules.products[scope] ?? EMPTY));
  const label = (scope: RuleScope) => scopeLabel(scope, products);
  const hasRules = rules.sources.length > 0 || scopes.some((s) => RULE_SECTIONS.some((k) => setOf(s)[k] !== null));
  const [pending, start] = useTransition();
  const [proposal, setProposal] = useState<Extract<RuleImport, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [page, setPage] = useState("");

  const read = (work: () => Promise<RuleImport>) =>
    start(async () => {
      setError(null);
      setMsg(null);
      setProposal(null);
      try {
        const out = await work();
        if (!out.ok) return setError(out.error);
        setProposal(out);
      } catch (e) {
        setError(errorMessage(e));
      }
    });

  return (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="bodyMdBold">Team rules</h2>
        <p className="mt-1 bodyXs text-tertiary">
          The rules the app checks campaigns against, read from the team&apos;s pages. Export a Confluence page as a PDF and
          upload it here; the AI reads it, you check what it read, and nothing changes until you save. A page replaces only
          the rules it covers, for the products it is for. A page titled &quot;(VPN)&quot; or &quot;(Pass)&quot; is for that
          product, matched by name to the products campaigns are created under; &quot;(General)&quot; is for all of them. A product&apos;s own rules come first, and the rules for all
          products fill in what it leaves out.
        </p>
        <p className="mt-1 bodyXs text-tertiary">
          A Confluence page can also give the copy voice and the visual guidance, under headings named &quot;Voice&quot; and
          &quot;Visual guidance&quot;, and tables of good and not-this examples. These are read from the page as written, not by
          the AI, and the copy and image AI are shown them for the product&apos;s campaigns in place of the voice charter and the
          visual rules in Settings. A PDF gives none of them.
        </p>
        <p className="mt-1 bodyXs text-tertiary">
          Tables on a Confluence page can also give what the guardrails check: lists of banned phrases, warning phrases,
          allowed links and disclaimer wording, limits inside the ranges the app allows, and the team&apos;s own checks, each
          with a good and a not-this example the app tests it against. A product&apos;s list or limit takes the place of the
          one in Settings. A team check only advises until you set it to Block under Rule states.
        </p>
      </div>

      {scopes.map((scope) => {
        const set = setOf(scope);
        const held = covers(set);
        return (
          <div key={scope} className="space-y-2">
            <h3 className="bodyMdBold">{label(scope)}</h3>
            {held.length === 0 && (
              <p className="bodyXs text-tertiary">
                {scope === "all" ? "Nothing imported for every product yet." : `Nothing of its own: ${label(scope)} campaigns use the rules for all products.`}
              </p>
            )}
            <dl className="space-y-3">
              {held.map((s) => {
                const source = rules.sources.find((x) => x.section === s && x.scope === scope);
                const naming = set.naming;
                return (
                  <div key={s}>
                    <dt className="bodySmMedium">{SECTION_LABELS[s]}</dt>
                    <dd className="mt-1 space-y-1">
                      <SectionBody section={s} value={set[s]} />
                      {source && <p className="bodyXs text-tertiary">{sourceLine(source)}</p>}
                      {s === "limits" &&
                        limitNotices(rules, settingsLimits, products, scope).map((notice) => (
                          <p key={notice} role="status" className="bodyXs text-warning">
                            {notice}
                          </p>
                        ))}
                      {s === "naming" && naming && (
                        <NamingOptional key={naming.parts.map((p) => p.label).join("\n")} naming={naming} scope={scope} />
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        );
      })}

      <details className="border-t border-secondary pt-4">
        <summary className="cursor-pointer bodySmMedium">History of changes</summary>
        <div className="mt-2">
          <RulesHistory versions={versions} />
        </div>
      </details>

      {hasRules && <RemoveAllRules />}

      <div className="space-y-2 border-t border-secondary pt-4">
        <label className="label" htmlFor="rules-pdf">
          Read a page exported as PDF
        </label>
        <input
          id="rules-pdf"
          type="file"
          accept="application/pdf"
          disabled={pending}
          className="input bodyXs"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            const fd = new FormData();
            fd.set("file", file);
            read(() => proposeRulesFromPdf(fd));
          }}
        />
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <label className="label" htmlFor="rules-confluence">
              Or read it from Confluence
            </label>
            <Input
              id="rules-confluence"
              size="sm"
              placeholder="Page address or id"
              value={page}
              disabled={!confluenceConnected || pending}
              onChange={(e) => setPage(e.target.value)}
            />
          </div>
          <Button
            type="button"
            variant="accent" appearance="outline" size="sm"
            disabled={!confluenceConnected || pending || !page.trim()}
            onClick={() => read(() => proposeRulesFromConfluence(page))}
          >
            Read the page
          </Button>
        </div>
        {!confluenceConnected && <p className="bodyXs text-tertiary">Confluence isn&apos;t connected yet.</p>}
        {pending && <p className="bodyXs text-tertiary">Reading the page…</p>}
        {error && (
          <p role="alert" className="bodyXs text-critical">
            {error}
          </p>
        )}
        {msg && <p className="bodyXs text-success">{msg}</p>}
      </div>

      {proposal && (
        <ProposalReview
          key={`${proposal.title}-${JSON.stringify(proposal.origin)}`}
          proposal={proposal}
          rules={rules}
          products={products}
          onDone={(message) => {
            setProposal(null);
            if (message) setMsg(message);
          }}
        />
      )}

      {confluenceConnected && <CheckAllPages rules={rules} products={products} />}
    </section>
  );
}
