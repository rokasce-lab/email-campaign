"use client";

import { SelectField } from "@/components/select-field";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/error-message";
import { KIT_INFO, TEMPLATE_KITS, templateKitOf } from "@/lib/template-kits";
import { addProduct, renameProduct, saveProductTemplate } from "@/server/actions/products";

type Product = { id: string; name: string; templateKit: string; dpAttribute: string };
type TemplateSettings = { templateKit: string; dpAttribute: string };

export function Products({ rows }: { rows: Product[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [names, setNames] = useState<Record<string, string>>({});
  const [templates, setTemplates] = useState<Record<string, TemplateSettings>>({});
  const [added, setAdded] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Once the list shows what was saved, the row's own copy has done its job: drop it, so a later change by someone else shows.
  useEffect(() => {
    setTemplates((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([id, t]) => {
          const row = rows.find((r) => r.id === id);
          return row && (templateKitOf(row.templateKit) !== t.templateKit || row.dpAttribute !== t.dpAttribute);
        }),
      ),
    );
  }, [rows]);

  const run = (work: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string, after: () => void) =>
    start(async () => {
      setMsg(null);
      setError(null);
      try {
        const out = await work();
        if (!out.ok) return setError(out.error);
        after();
        setMsg(done);
        router.refresh();
      } catch (e) {
        setError(errorMessage(e));
      }
    });

  return (
    <section className="card p-5">
      <h2 className="bodyMdBold">Products</h2>
      <p className="mb-3 mt-1 bodyXs text-tertiary">
        Picked when a campaign is created, and it cannot change afterwards. The AI&apos;s past examples are chosen from
        campaigns of the same product. Products cannot be removed, because campaigns point at them; rename one instead.
        Each product&apos;s emails are built from its own email template, and their DP version goes to recipients whose
        DP attribute in Braze is true.
      </p>
      <ul className="space-y-2">
        {rows.map((p) => {
          const value = names[p.id] ?? p.name;
          const saved: TemplateSettings = { templateKit: templateKitOf(p.templateKit), dpAttribute: p.dpAttribute };
          const template = templates[p.id] ?? saved;
          return (
            <li key={p.id} className="flex flex-wrap gap-2 border-b border-secondary pb-2 last:border-0">
              <Input
                size="sm" wrapperClassName="min-w-0 flex-1"
                aria-label={`Name of ${p.name}`}
                value={value}
                onChange={(e) => setNames({ ...names, [p.id]: e.target.value })}
              />
              <Button
                type="button"
                variant="accent" appearance="outline" size="sm"
                disabled={pending || value.trim() === p.name}
                onClick={() =>
                  run(() => renameProduct(p.id, value), "Renamed.", () => setNames(({ [p.id]: _gone, ...rest }) => rest))
                }
              >
                Rename
              </Button>
              <div className="flex w-full flex-wrap items-end gap-2 bodyXs">
                <label className="flex flex-col gap-1">
                  Email template
                  <SelectField
                    aria-label={`Email template of ${p.name}`}
                    value={template.templateKit}
                    disabled={pending}
                    onChange={(value) => setTemplates({ ...templates, [p.id]: { ...template, templateKit: value } })}
                    options={TEMPLATE_KITS.map((kit) => ({ value: kit, label: KIT_INFO[kit].name }))}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  DP attribute
                  <Input
                    size="sm" inputClassName="font-mono"
                    aria-label={`DP attribute of ${p.name}`}
                    value={template.dpAttribute}
                    disabled={pending}
                    onChange={(e) => setTemplates({ ...templates, [p.id]: { ...template, dpAttribute: e.target.value } })}
                  />
                </label>
                <Button
                  type="button"
                  variant="accent" appearance="outline" size="sm"
                  disabled={pending || (template.templateKit === saved.templateKit && template.dpAttribute.trim() === saved.dpAttribute)}
                  // The saved values stay on the row: the refreshed list may come after the next edit.
                  onClick={() =>
                    run(
                      () => saveProductTemplate(p.id, template),
                      `Saved ${p.name}'s email template.`,
                      () => setTemplates((all) => ({ ...all, [p.id]: { ...template, dpAttribute: template.dpAttribute.trim() } })),
                    )
                  }
                >
                  Save
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input
          size="sm" wrapperClassName="min-w-0 flex-1"
          aria-label="New product"
          placeholder="NordPass"
          value={added}
          onChange={(e) => setAdded(e.target.value)}
        />
        <Button
          type="button"
          variant="accent" size="sm"
          disabled={pending || !added.trim()}
          onClick={() => run(() => addProduct(added), "Added.", () => setAdded(""))}
        >
          Add a product
        </Button>
      </div>
      {msg && <p className="mt-2 bodyXs text-success">{msg}</p>}
      {error && (
        <p role="alert" className="mt-2 bodyXs text-critical">
          {error}
        </p>
      )}
    </section>
  );
}
