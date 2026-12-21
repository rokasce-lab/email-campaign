import { envFlag } from "@/server/env";
import type { BrazeTarget } from "./client";

/**
 * Braze's assistant, BrazeAI Operator, as Operator Connect offers it on
 * Braze's hosted MCP server: an instruction in, a job id out; the job's reply
 * later, as free text; a running job can be cancelled. A job takes minutes,
 * remembers nothing of earlier jobs, applies its changes as it goes with no
 * approval step, cannot launch anything, and counts against a company-wide
 * daily limit that Braze does not publish.
 *
 * The app needs only these three calls, so they sit behind this interface:
 * `./operator-mcp.ts` speaks MCP to Braze, signed in through
 * `./operator-signin.ts`, and the tests use a fake. Nothing else in the app
 * talks to Operator.
 */

export type OperatorFailure = {
  ok: false;
  /**
   * `limit`: the daily limit is reached. `signin`: the app's Braze sign-in is
   * missing or no longer accepted. `refused`: Braze answered and said no.
   * `unreachable`: no answer at all.
   */
  kind: "limit" | "signin" | "refused" | "unreachable";
  message: string;
};

/** Where a job stands. The reply is the assistant's own words: shown to people, never taken as proof of what it did. */
export type OperatorJob =
  | { state: "running"; reply: string }
  | { state: "finished"; reply: string }
  | { state: "failed"; reply: string }
  | { state: "cancelled"; reply: string };

export interface OperatorClient {
  send(instruction: string): Promise<{ ok: true; jobId: string } | OperatorFailure>;
  result(jobId: string): Promise<({ ok: true } & OperatorJob) | OperatorFailure>;
  cancel(jobId: string): Promise<{ ok: true } | OperatorFailure>;
}

/** Off until the build has been checked against a real workspace on the work machine. */
export const canvasBuildEnabled = (): boolean => {
  try {
    return envFlag("BRAZE_CANVAS_BUILD", false);
  } catch {
    return false;
  }
};

const WORKSPACE_ENV: Record<BrazeTarget, string> = {
  uat: "BRAZE_OPERATOR_WORKSPACE_ID",
  production: "BRAZE_PROD_OPERATOR_WORKSPACE_ID",
};

/**
 * The workspace's id as the MCP server's `get_workspaces` gives it, which its
 * other tools take. A workspace without one is not offered the build.
 */
export const operatorWorkspaceId = (target: BrazeTarget): string | null => process.env[WORKSPACE_ENV[target]]?.trim() || null;

/** What a workspace still needs before the build can be offered there, or null when nothing. */
export const operatorSetupGap = (target: BrazeTarget): string | null =>
  operatorWorkspaceId(target) ? null : `Set ${WORKSPACE_ENV[target]} to this workspace's id from Braze's MCP server.`;

/**
 * How a client for one workspace is made. The real one by default; tests put
 * their fake here. Kept as a replaceable function rather than a constructor
 * call so the sign-in can be swapped without touching the build.
 */
export const operatorConnection: { open: (target: BrazeTarget) => Promise<OperatorClient | { error: string }> } = {
  open: async (target) => {
    const workspaceId = operatorWorkspaceId(target);
    if (!workspaceId) return { error: operatorSetupGap(target)! };
    const { mcpOperator } = await import("./operator-mcp");
    return mcpOperator(workspaceId);
  },
};
