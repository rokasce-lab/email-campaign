import { afterEach, describe, expect, it, vi } from "vitest";
import { brazeCall, brazeError, type BrazeConfig } from "@/server/braze/client";

const config: BrazeConfig = {
  key: "test-key",
  endpoint: "https://rest.iad-07.braze.com",
  workspace: "Braze UAT",
  workspaceId: "rest.iad-07.braze.com#test",
};

/** A reply whose body breaks off, as when Braze's edge closes the socket mid-answer. */
const cutOff = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"body":"<html'));
        controller.error(new TypeError("terminated"));
      },
    }),
    { status: 200 },
  );

describe("a Braze call", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a reply cut off mid-body as no answer, instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(cutOff()));
    const reply = await brazeCall(config, "GET", "/templates/email/info", { query: { email_template_id: "t1" } });
    expect(reply.status).toBe(0);
    expect(brazeError(reply)).toBe("Braze couldn't be reached: the connection closed before Braze finished answering");
  });

  it("never lets Next.js cache an answer, so a read-back is what Braze holds now", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await brazeCall(config, "GET", "/templates/email/info", { query: { email_template_id: "t1" } });
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
  });
});
