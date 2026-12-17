import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { acceptExtraction, extractionInput, FILL_FIELD_GUIDE, type Extracted } from "@/lib/jira-fill";
import type { JiraSource } from "@/lib/jira-sources";
import { callCost, gatewayClient } from "@/server/ai/gateway";

export type JiraExtraction =
  | { ok: true; extracted: Extracted; meta: { model: string; costUsdMicros: number | null; latencyMs: number; inputTokens: number } }
  | { ok: false; error: string };
export type JiraExtractor = (sources: JiraSource[]) => Promise<JiraExtraction>;

const SYSTEM = `You read a Jira epic from a retention team and the tasks under it, and record what they state about an email campaign, in the terms of the team's campaign form. A person checks every field against the tickets, so be exact.

The epic holds the plan. Its tasks hold the detail: the message copy, the offer and coupon, the audience and timing, and the Braze setup (message type, sender, segment, template links). Comments hold later decisions. Each ticket is shown under a "=== KEY ===" line.

Record only what the tickets state. A field they do not state is left out. Never guess.

Each field you record has a path, a value, a quote and a source. The quote is the ticket's own words the value came from, copied exactly, short (a phrase or one line). The source is the key of the ticket the quote is from, such as RT-123.

The fields:
{{FIELDS}}

Rules:
- When tickets disagree about a field, take the value from the setup or launch task, or from the latest comment, because that is closest to what is sent. Say the disagreement in notes, with both values and keys.
- Prices, percents, coupon codes and links go in exactly as the ticket writes them, with the currency sign and unit it uses. A percent is the figure and the sign, such as 25%.
- Never take a value the ticket gives as an example, sample or format illustration ("example → Rt26n4…", "e.g."). When codes are unique per user, leave the coupon code empty and say in notes how the codes are delivered.
- messageType is "marketing" when a ticket gives "Message type" as Promotions, or describes a promotion, offer, deal or coupon being sent. Use "transactional" only when a ticket says so.
- campaignName is the name of the Braze campaign, canvas or template, as a ticket writes it. A ticket's own title is not a campaign name, so leave campaignName out unless a ticket gives one.
- sender comes from a "Sender name" or from line. "The NordVPN team" is nordvpn and NordPass is nordpass. Any other name is recorded as written. A product that is merely mentioned is not the sender.
- mainTg is the main audience in a short phrase. mainTopic is what the message is about, in a short phrase taken from the "Main message", not a slogan or a whole sentence. promotedAction is the one action the message asks for.
- channels are only from the list: push is a push message, modal is a modal or fullscreen, "cc" is a content card, plus email and the others listed. Leave channels out if the tickets name none of them.
- If the tickets hold several flows, segments or offers that one form cannot hold, leave that field out and say so in notes. Do not pick one at random.
- Never write a note about something the tickets do not state.

notes: short sentences, each starting with the key it comes from, for what the tickets state that has no field, such as an A/B test, reminders and their dates, the segment and its exclusions, template links and Canvas names, an offer's length, a channel the list lacks, or a disagreement. At most twelve.`.replace("{{FIELDS}}", FILL_FIELD_GUIDE);

const sourcesPrompt = (sources: JiraSource[]) =>
  sources.map((s) => `=== ${s.key} (${s.kind}, ${s.status}) ===\n${s.text}`).join("\n\n");

const TOOL = "record_epic_facts";

function inputSchema(): Anthropic.Tool.InputSchema {
  const { $schema: _drop, ...schema } = z.toJSONSchema(extractionInput, { io: "input" }) as Record<string, unknown>;
  return schema as Anthropic.Tool.InputSchema;
}

export const anthropicJiraExtractor: JiraExtractor = async (sources) => {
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
      tools: [{ name: TOOL, description: "Record what the tickets state for the form.", input_schema: inputSchema() }],
      tool_choice: { type: "tool", name: TOOL },
      messages: [{ role: "user", content: sourcesPrompt(sources) }],
    });
  } catch (e) {
    return { ok: false, error: `The AI could not read the tickets: ${(e as Error).message}` };
  }
  const call = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === TOOL);
  if (!call) return { ok: false, error: "The AI did not record anything for these tickets." };
  return {
    ok: true,
    extracted: acceptExtraction(call.input, sources),
    meta: { model, costUsdMicros: callCost(response.usage), latencyMs: Date.now() - started, inputTokens: response.usage.input_tokens },
  };
};

let override: JiraExtractor | null = null;
export const jiraExtractor = (): JiraExtractor => override ?? anthropicJiraExtractor;
export function __setJiraExtractorForTests(extractor: JiraExtractor | null): void {
  override = extractor;
}
