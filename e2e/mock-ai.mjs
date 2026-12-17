import http from "node:http";

/**
 * A stand-in for the Nexos gateway's Anthropic Messages API, so the suite
 * never reaches a real model. Every call waits MOCK_AI_DELAY_MS, long enough
 * for the UI's "Rewriting… Ns" note to tick, then answers with a short text
 * message. The copy driver cannot read a package out of that text, so an AI
 * run ends as a declined run; the plain-text callers (visual description
 * drafts, icon picks) get the text.
 */
const DELAY_MS = Number(process.env.MOCK_AI_DELAY_MS ?? 6000);

export function startMockAi(port) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      setTimeout(() => {
        if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [], has_more: false }));
          return;
        }
        let model = "e2e-mock";
        try {
          model = JSON.parse(body).model ?? model;
        } catch {}
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: `msg_e2e_${Date.now()}`,
            type: "message",
            role: "assistant",
            model,
            content: [{ type: "text", text: "e2e mock model: no copy here." }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
      }, DELAY_MS);
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
