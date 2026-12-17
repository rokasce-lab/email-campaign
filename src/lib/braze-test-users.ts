import { z } from "zod";

/**
 * An inbox the team owns that the inbox test may send to: its Braze user and
 * that user's email. Before every test the app asks Braze for the user's
 * email and refuses when it isn't this one.
 */
export const brazeTestUser = z.object({
  label: z.string().trim().min(1, "Every test inbox needs a name."),
  externalId: z.string().trim().min(1, "Every test inbox needs a Braze external ID."),
  email: z.string().trim().pipe(z.email("Every test inbox needs a full email address.")),
});

const unique = (values: string[]) => new Set(values).size === values.length;

export const brazeTestUsers = z
  .array(brazeTestUser)
  .refine((rows) => unique(rows.map((r) => r.label.toLowerCase())), { message: "Two test inboxes have the same name." })
  .refine((rows) => unique(rows.map((r) => r.externalId)), { message: "Two test inboxes have the same external ID." });

export type BrazeTestUser = z.infer<typeof brazeTestUser>;
