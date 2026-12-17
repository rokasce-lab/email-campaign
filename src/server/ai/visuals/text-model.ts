import Anthropic from "@anthropic-ai/sdk";
import { gatewayClient } from "@/server/ai/gateway";

/** One plain text answer from the copy model: the visual description draft and the icon picks. */
export type AskText = (args: { system: string; user: string; maxTokens: number }) => Promise<string>;

let override: AskText | null | undefined;
export function __setTextModelForTests(ask: AskText | null | undefined): void {
  override = ask;
}

export function textModel(): { ok: true; ask: AskText } | { ok: false; reason: string } {
  if (override === null) return { ok: false, reason: "text model disabled for tests" };
  if (override) return { ok: true, ask: override };
  const gateway = gatewayClient();
  if (!gateway.ok) return gateway;
  const { client, model } = gateway;
  return {
    ok: true,
    async ask({ system, user, maxTokens }) {
      const response = await client.messages.create({
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
      });
      return response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
    },
  };
}
