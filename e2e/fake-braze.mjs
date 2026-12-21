/**
 * Preloaded into the Next server (NODE_OPTIONS=--import) so Braze calls to
 * the suite's made-up workspace, https://rest.e2e.braze.com, are answered in
 * memory. Every other request goes through untouched. Only the endpoints the
 * app's allowlist names are faked; nothing here can reach a real Braze.
 * The inbox test's two paths are here too: every user is known with the
 * email `<external id>@example.com`; `e2e-refused` is refused and `e2e-broken`
 * gets no answer, and every other send is accepted.
 */
import fs from "node:fs";
import path from "node:path";

const HOST = "rest.e2e.braze.com";

const plan = (title, slug) =>
  `{%- if plan_item.merchant == 'NORDSEC' and plan_item.displayTitle == '${title}' and plan_item.period.interval == 2 and plan_item.period.unit == 'YEAR' -%}
      {%- assign price_2y_${slug} = currency_symbol | append: plan_item.price.totalDecimal -%}
      {%- assign price_1m-2y_${slug} = currency_symbol | append: plan_item.price.atomicDecimal -%}
      {%- assign price_2y_${slug}_discount = plan_item.price.discount.percentageDiscount -%}
    {%- endif -%}`;

const blocks = new Map([
  [
    "Catalog_retention_p24",
    `{%- assign package_id = 'retention_p24_GEO' -%}
{{content_blocks.\${Pricing_API_call_MAIN}}}
{%- for plan_item in pricing.data.package.plans -%}
${plan("Basic", "basic")}
${plan("Complete", "complete")}
${plan("Complete Max", "completemax")}
{%- endfor -%}`,
  ],
  ["Catalog_retention_p23", fs.readFileSync(path.join(import.meta.dirname, "../tests/fixtures/catalog_retention_p23.liquid"), "utf8")],
  ["Pricing_API_call_MAIN", "{%- assign currency_symbol = '$' -%}{%- assign api_failed = false -%}"],
  ["CurrencyConverter-retention_p23", "{%- assign currency_symbol = '$' -%}"],
  ["V-footer-general-without-socials_LOC", "<p>Footer</p>"],
  ["V-Asian_Fonts_Pack_LOC", "<style></style>"],
  ["LOC_expiresInX_days", "<p>Offer ends soon.</p>"],
]);
const templates = new Map();
const sent = [];
let nextTemplate = 1;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function answer(url, init) {
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  switch (call) {
    case "GET /content_blocks/list":
      return json({ content_blocks: [...blocks.keys()].map((name) => ({ content_block_id: `cb-${name}`, name })) });
    case "GET /content_blocks/info": {
      const name = (url.searchParams.get("content_block_id") ?? "").replace(/^cb-/, "");
      return blocks.has(name) ? json({ name, content: blocks.get(name) }) : json({ message: "not found" }, 404);
    }
    case "POST /templates/email/create": {
      const id = `e2e-template-${nextTemplate++}`;
      templates.set(id, body);
      return json({ email_template_id: id, message: "success" }, 201);
    }
    case "POST /templates/email/update":
      templates.set(body.email_template_id, body);
      return json({ message: "success" });
    case "GET /templates/email/info": {
      const t = templates.get(url.searchParams.get("email_template_id"));
      return t ? json({ ...t, email_template_id: url.searchParams.get("email_template_id") }) : json({ message: "not found" }, 404);
    }
    case "POST /users/export/ids":
      return json({ message: "success", users: body.external_ids.map((id) => ({ external_id: id, email: `${id}@example.com` })) }, 201);
    case "POST /messages/send": {
      const [id] = body.external_user_ids;
      sent.push(id);
      if (id === "e2e-refused") return json({ message: "The user is unsubscribed" }, 400);
      if (id === "e2e-broken") throw new TypeError("terminated");
      return json({ message: "success", dispatch_id: `e2e-dispatch-${sent.length}`, errors: [] }, 201);
    }
    case "POST /media_library/create":
      return json({ new_assets: [{ url: `https://braze-images.example/e2e-${Date.now()}.png` }] }, 201);
    // Any id starting `e2e0ca5e-` is a Canvas, linked by pasting it in the picker
    // (e2e0ca5e-0000-4000-8000-000000000001); one ending `d7af` is still a draft.
    case "GET /canvas/details": {
      const id = url.searchParams.get("canvas_id") ?? "";
      if (!id.startsWith("e2e0ca5e-")) return json({ message: "Canvas not found" }, 404);
      const draft = id.endsWith("d7af");
      return json({
        name: `E2E Canvas ${id}`,
        draft,
        archived: false,
        first_entry: draft ? null : new Date(Date.now() - 3 * 86_400_000).toISOString(),
        last_entry: draft ? null : new Date(Date.now() - 3_600_000).toISOString(),
        steps: [],
        message: "success",
      });
    }
    // Totals only, in the shape of Braze's Canvas summary: nothing about a person.
    case "GET /canvas/data_summary": {
      const id = url.searchParams.get("canvas_id") ?? "";
      if (!id.startsWith("e2e0ca5e-")) return json({ message: "Canvas not found" }, 404);
      return json({
        data: {
          name: `E2E Canvas ${id}`,
          total_stats: { revenue: 0, conversions: 42, conversions_by_entry_time: 40, entries: 1200 },
          variant_stats: {
            "e2e-variant-a": { name: "Variant A", revenue: 0, conversions: 28, conversions_by_entry_time: 27, entries: 600 },
            "e2e-variant-b": { name: "Variant B", revenue: 0, conversions: 14, conversions_by_entry_time: 13, entries: 600 },
          },
          step_stats: {
            "e2e-step-1": {
              name: "Main",
              revenue: 0,
              conversions: 42,
              conversions_by_entry_time: 40,
              messages: { email: [{ sent: 1200, delivered: 1180, opens: 700, unique_opens: 520, clicks: 140, unique_clicks: 96, unsubscribes: 4, bounces: 20 }] },
            },
          },
        },
        message: "success",
      });
    }
    default:
      return json({ message: `the e2e fake Braze does not answer ${call}` }, 400);
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host !== HOST) return realFetch(input, init);
  return answer(url, init);
};
