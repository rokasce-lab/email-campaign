import { z } from "zod";

/**
 * A kind of campaign (retention, x-sell, …) and the template Canvas a new
 * campaign's Canvas is copied from. UAT and production are separate Braze
 * workspaces, so each has its own Canvas id; either may be empty.
 */
export const canvasTemplate = z
  .object({
    name: z.string().trim().min(1, "Every template type needs a name."),
    uat: z.string().trim().default(""),
    production: z.string().trim().default(""),
  })
  .refine((t) => t.uat !== "" || t.production !== "", {
    message: "Every template type needs a Canvas id for at least one workspace.",
  });

export const canvasTemplates = z
  .array(canvasTemplate)
  .refine((rows) => new Set(rows.map((r) => r.name.toLowerCase())).size === rows.length, {
    message: "Two template types have the same name.",
  });

export type CanvasTemplate = z.infer<typeof canvasTemplate>;
