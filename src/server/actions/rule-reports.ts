"use server";

import { z } from "zod";
import { requireRole } from "@/server/auth";
import { reviewReasons, ruleNoise, type ReasonRow, type RuleNoiseRow } from "@/server/rules/reports";

/**
 * The admin's two read-only reports on the rules (server/rules/reports.ts):
 * how often each rule fires and is set aside, and what reviewers comment on.
 */

const DAY = 864e5;
const days = z.number().int().min(1).max(3660);

/** Each rule per product over the last `period` days. */
export async function ruleNoiseReport(period: unknown): Promise<RuleNoiseRow[]> {
  await requireRole("admin");
  return ruleNoise(new Date(Date.now() - days.parse(period) * DAY));
}

/** Review comments per product per month, for this month and the `months` before it. */
export async function reviewReasonSummary(months: unknown = 12): Promise<ReasonRow[]> {
  await requireRole("admin");
  const now = new Date();
  return reviewReasons(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - z.number().int().min(0).max(120).parse(months), 1)));
}
