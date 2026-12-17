import { describe, expect, it } from "vitest";
import { brazeEmailTemplatesUrl } from "@/server/braze/dashboard";

const NAME = "V-Upgrade-Complete-26Q4-December-2y98.16-Main";

describe("the Braze email templates link", () => {
  it("opens the workspace's template list filtered to the template's name", () => {
    const url = new URL(brazeEmailTemplatesUrl("https://dashboard-07.braze.com/", "679774581ae290006047d481", NAME)!);
    expect(url.origin + url.pathname).toBe(
      "https://dashboard-07.braze.com/engagement/templates_and_media/email_templates/679774581ae290006047d481",
    );
    expect(url.searchParams.get("globalFilter")).toBe(NAME);
  });

  it("leaves a malformed workspace id out of the path", () => {
    const url = new URL(brazeEmailTemplatesUrl("https://dashboard-07.braze.com", "../admin", NAME)!);
    expect(url.pathname).toBe("/engagement/templates_and_media/email_templates");
  });

  it("gives no link without a dashboard address", () => {
    expect(brazeEmailTemplatesUrl(undefined, undefined, NAME)).toBeNull();
    expect(brazeEmailTemplatesUrl("  ", undefined, NAME)).toBeNull();
  });

  it("gives no link for an address that is not a Braze dashboard", () => {
    expect(brazeEmailTemplatesUrl("https://rest.iad-07.braze.com", undefined, NAME)).toBeNull();
    expect(brazeEmailTemplatesUrl("http://dashboard-07.braze.com", undefined, NAME)).toBeNull();
    expect(brazeEmailTemplatesUrl("https://evil.example/dashboard-07.braze.com", undefined, NAME)).toBeNull();
  });
});
