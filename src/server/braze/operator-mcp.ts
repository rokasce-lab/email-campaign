import type { OperatorClient, OperatorFailure, OperatorJob } from "./operator";
import { accessToken, refreshAfterRefusal } from "./operator-signin";

/**
 * The Operator Connect tools on Braze's hosted MCP server, spoken as MCP
 * (JSON-RPC over streamable HTTP) with the token `./operator-signin.ts` keeps.
 *
 * Braze names the three tools (`send_operator_prompt`, `get_operator_result`,
 * `cancel_operator_job`) but not their parameters, how a running job reads,
 * or what the daily limit's refusal says. So the parameters are read from
 * the server's own tool list and filled by what they are called; a required
 * one this app cannot name stops the call with its name rather than guessing.
 * How a reply is read as running, finished or failed is a best reading of
 * free text, and is the first thing to check on the work machine.
 */

const PROTOCOL = "2025-06-18";
const TOOLS = { send: "send_operator_prompt", result: "get_operator_result", cancel: "cancel_operator_job" } as const;

type Rpc = { result?: Record<string, unknown>; error?: { message?: string } };
type Schema = { properties: Record<string, { type?: string }>; required: string[] };
type Fill = { workspace: string; instruction?: string; jobId?: string };

const failure = (kind: OperatorFailure["kind"], message: string): OperatorFailure => ({ ok: false, kind, message });

/** Braze does not publish what its daily-limit refusal says; these are the words it is likely to use. */
const LIMIT = /daily|\bcap\b|limit|quota|exceed/i;
const RUNNING = /^\W*(status\W*)?(running|in[_ -]progress|pending|queued|processing|working)\b/i;

/** What a parameter is for, by its name. */
function fillFor(name: string, fill: Fill): string | undefined {
  if (/app_?group|workspace/i.test(name)) return fill.workspace;
  if (/prompt|instruction|message|query|input/i.test(name)) return fill.instruction;
  if (/job/i.test(name) || name === "id") return fill.jobId;
  return undefined;
}

/** The message with the request's id, from a JSON answer or an event stream. */
async function rpcAnswer(res: Response, id: number): Promise<Rpc | null> {
  const text = await res.text();
  const messages = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? text
        .split(/\r?\n\r?\n/)
        .map((event) => event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n"))
        .filter(Boolean)
    : [text];
  for (const m of messages) {
    try {
      const parsed = JSON.parse(m) as Rpc & { id?: number };
      if (parsed.id === id) return parsed;
    } catch {}
  }
  return null;
}

export async function mcpOperator(workspaceId: string): Promise<OperatorClient | { error: string }> {
  const signedIn = await accessToken();
  if ("error" in signedIn) return signedIn;
  let { token } = signedIn;
  const url = signedIn.mcpUrl;
  let session: string | null = null;
  let tools: Map<string, Schema> | null = null;
  let next = 1;

  /** One JSON-RPC request; a refused token is renewed once. */
  const call = async (method: string, params: Record<string, unknown>, notify = false): Promise<Rpc | OperatorFailure> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = next++;
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": PROTOCOL,
            ...(session ? { "mcp-session-id": session } : {}),
          },
          body: JSON.stringify(notify ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
          cache: "no-store",
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        return failure("unreachable", `Braze's MCP server (${new URL(url).host}) did not answer.`);
      }
      if (res.status === 401 && attempt === 0) {
        const renewed = await refreshAfterRefusal();
        if ("error" in renewed) return failure("signin", renewed.error);
        token = renewed.token;
        continue;
      }
      if (res.status === 401 || res.status === 403) return failure("signin", `Braze refused the app's sign-in (HTTP ${res.status}). An admin signs it in again.`);
      session = res.headers.get("mcp-session-id") ?? session;
      if (notify) return { result: {} };
      if (!res.ok) {
        const said = (await res.text().catch(() => "")).slice(0, 300);
        return failure(LIMIT.test(said) || res.status === 429 ? "limit" : "refused", `Braze answered HTTP ${res.status}${said ? `: ${said}` : ""}`);
      }
      const answer = await rpcAnswer(res, id);
      if (!answer) return failure("refused", `Braze's MCP server gave no answer to ${method}.`);
      if (answer.error) {
        const said = answer.error.message ?? "an error";
        return failure(LIMIT.test(said) ? "limit" : "refused", `Braze refused ${method}: ${said}`);
      }
      return answer;
    }
    return failure("signin", "Braze refused the app's sign-in.");
  };

  const open = async (): Promise<OperatorFailure | null> => {
    if (tools) return null;
    const init = await call("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "content-factory", version: "1" } });
    if ("ok" in init) return init;
    await call("notifications/initialized", {}, true);
    const listed = await call("tools/list", {});
    if ("ok" in listed) return listed;
    const found = (listed.result?.tools as Array<{ name?: string; inputSchema?: { properties?: Schema["properties"]; required?: string[] } }> | undefined) ?? [];
    tools = new Map(found.map((t) => [String(t.name), { properties: t.inputSchema?.properties ?? {}, required: t.inputSchema?.required ?? [] }]));
    const absent = Object.values(TOOLS).filter((name) => !tools!.has(name));
    if (absent.length)
      return failure("refused", `Braze's MCP server does not offer ${absent.join(", ")} to this user. Operator Connect is a beta: check it is on for the company and that the user has "Use BrazeAI Operator".`);
    return null;
  };

  /** Calls one tool with its parameters filled by name; the reply's text and whether Braze marked it an error. */
  const tool = async (name: string, fill: Fill): Promise<{ text: string; error: boolean; data: Record<string, unknown> | null } | OperatorFailure> => {
    const opened = await open();
    if (opened) return opened;
    const schema = tools!.get(name)!;
    const args: Record<string, string> = {};
    for (const key of Object.keys(schema.properties)) {
      const value = fillFor(key, fill);
      if (value !== undefined) args[key] = value;
    }
    const unknown = schema.required.filter((k) => !(k in args));
    if (unknown.length) return failure("refused", `${name} asks for ${unknown.join(", ")}, which this app does not know how to fill.`);
    const answer = await call("tools/call", { name, arguments: args });
    if ("ok" in answer) return answer;
    const content = (answer.result?.content as Array<{ type?: string; text?: string }> | undefined) ?? [];
    const text = content.filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n").trim();
    let data = (answer.result?.structuredContent as Record<string, unknown> | undefined) ?? null;
    if (!data)
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
      } catch {}
    return { text, error: answer.result?.isError === true, data };
  };

  const fill = { workspace: workspaceId };
  return {
    async send(instruction) {
      const out = await tool(TOOLS.send, { ...fill, instruction });
      if ("ok" in out) return out;
      if (out.error) return failure(LIMIT.test(out.text) ? "limit" : "refused", out.text || "Braze refused the instruction.");
      const jobId = [out.data?.job_id, out.data?.jobId, out.data?.id].find((v): v is string => typeof v === "string") ?? out.text.match(/job[_ ]?id\W+([\w-]{6,})/i)?.[1];
      return jobId ? { ok: true, jobId } : failure("refused", `Braze accepted the instruction but named no job: ${out.text.slice(0, 200)}`);
    },
    async result(jobId) {
      const out = await tool(TOOLS.result, { ...fill, jobId });
      if ("ok" in out) return out;
      const status = String(out.data?.status ?? out.data?.state ?? "");
      const reply = String(out.data?.result ?? out.data?.response ?? out.data?.output ?? out.text);
      const state: OperatorJob["state"] = out.error
        ? "failed"
        : /cancel/i.test(status)
          ? "cancelled"
          : /fail|error/i.test(status)
            ? "failed"
            : RUNNING.test(status || out.text)
              ? "running"
              : "finished";
      return { ok: true, state, reply };
    },
    async cancel(jobId) {
      const out = await tool(TOOLS.cancel, { ...fill, jobId });
      if ("ok" in out) return out;
      return out.error ? failure("refused", out.text || "Braze did not cancel the job.") : { ok: true };
    },
  };
}
