import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import { rulesProposal } from "@/lib/rules/team-rules";
import { callCost, gatewayClient } from "@/server/ai/gateway";
import type { RulePage } from "./sources";

/**
 * The sections the AI reads. The voice, the visual guidance and the examples
 * are read from the page as written (./guidance.ts), and the template slots
 * from its table (./template-slots.ts), so the AI is not asked for them and
 * cannot answer them.
 */
const aiSections = rulesProposal.pick({ naming: true, footerBlocks: true, buttonColours: true });
export type AiReading = z.infer<typeof aiSections>;

export type Extraction =
  | { ok: true; proposal: AiReading; meta: { model: string; costUsdMicros: number | null; latencyMs: number } }
  | { ok: false; error: string };
export type RulesExtractor = (page: RulePage) => Promise<Extraction>;

const SYSTEM = `You read one page of a retention team's internal rules and record the rules it states, for software that checks campaigns against them.

Record only what the page states. A section the page does not cover is null.

naming: how Braze email templates are named.
- parts: in order. For each part choose the kind that matches what the page says the part holds:
  oneOf: a closed list of values (list them in values, e.g. V, P, L, NA)
  literal: one fixed value added in some cases (e.g. DP; put it in values)
  word: one token with no hyphen or underscore (e.g. a segment such as EB or Expired)
  words: one or more tokens joined by hyphens or underscores (e.g. a campaign type, which may add a product: Xsell-DedicatedIP)
  yearQuarter: like 25Q2
  month: a month written in full
  deal: like 2y64, 2y0.99, 6m4.69
  send: Main, Reminder-1, Reminder-2
- optional: true when the page says the part can be skipped or applies only sometimes.
- scope: "email" for the parts that differ between the emails of one campaign (the send, DP); "campaign" for the rest.
- note: the page's condition for the part, if any, in a short sentence.
- examples: every full example name on the page, exactly as written.

footerBlocks: the names of the content blocks the page lists as email footers, without the {{content_blocks.\${...}}} wrapper.

buttonColours: the button colour, as #RRGGBB, for transactional emails and for marketing emails. A kind of email the page gives no colour for is null; null for the whole section when it gives neither.`;

const TOOL = "record_rules";

/** The AI sometimes answers a page with no colours as two nulls rather than none: that is no colours, not a broken page. */
function withoutEmptyColours(input: unknown): unknown {
  const colours = (input as { buttonColours?: { transactional?: unknown; marketing?: unknown } | null } | null)?.buttonColours;
  return colours && colours.transactional == null && colours.marketing == null ? { ...(input as object), buttonColours: null } : input;
}

/** The tool's input is the app's own schema, so the model cannot answer in a shape the app does not read. */
function inputSchema(): Anthropic.Tool.InputSchema {
  const { $schema: _drop, ...schema } = z.toJSONSchema(aiSections, { io: "input" }) as Record<string, unknown>;
  return schema as Anthropic.Tool.InputSchema;
}

function pageBlock(page: RulePage): Anthropic.ContentBlockParam {
  return page.content.type === "pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: page.content.data.toString("base64") } }
    : { type: "text", text: `The page as Confluence stores it (HTML):\n\n${page.content.html}` };
}

export const anthropicExtractor: RulesExtractor = async (page) => {
  const gateway = gatewayClient();
  if (!gateway.ok) return { ok: false, error: gateway.reason };
  const { client, model } = gateway;
  const started = Date.now();
  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model,
      max_tokens: 4000,
      system: SYSTEM,
      tools: [{ name: TOOL, description: "Record the rules this page states.", input_schema: inputSchema() }],
      tool_choice: { type: "tool", name: TOOL },
      messages: [
        { role: "user", content: [pageBlock(page), { type: "text", text: `The page is titled "${page.title}". Record its rules.` }] },
      ],
    });
  } catch (e) {
    return { ok: false, error: `The AI could not read the page: ${(e as Error).message}` };
  }
  const call = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === TOOL);
  if (!call) return { ok: false, error: "The AI did not record any rules for this page." };
  const parsed = aiSections.safeParse(withoutEmptyColours(call.input));
  if (!parsed.success)
    return { ok: false, error: `The AI's reading did not fit the rules format: ${parsed.error.issues[0]?.message ?? "unknown"}` };
  return { ok: true, proposal: parsed.data, meta: { model, costUsdMicros: callCost(response.usage), latencyMs: Date.now() - started } };
};

let override: RulesExtractor | null = null;
export const rulesExtractor = (): RulesExtractor => override ?? anthropicExtractor;
export function __setRulesExtractorForTests(extractor: RulesExtractor | null): void {
  override = extractor;
}
