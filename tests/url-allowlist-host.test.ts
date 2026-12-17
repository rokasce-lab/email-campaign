import { describe, expect, it } from "vitest";
import { briefFacts } from "@/lib/schemas/brief";
import { checkUrls } from "@/server/guardrails/urls";

const facts = briefFacts.parse({
  urls: [
    { key: "home", label: "Home", url: "https://nordvpn.com" },
    { key: "deal", label: "Deal", url: "https://nordvpn.com/deal/winter" },
  ],
});
const flagged = (text: string) => checkUrls(text, facts, "body").filter((f) => f.rule === "url_allowlist").map((f) => f.span);

describe("the link check", () => {
  it("passes the fact sheet's links, pages under them, and added tracking", () => {
    expect(flagged("Visit https://nordvpn.com.")).toEqual([]);
    expect(flagged("See https://nordvpn.com/pricing")).toEqual([]);
    expect(flagged("Go to https://nordvpn.com/deal/winter?utm_source=email")).toEqual([]);
    expect(flagged("Write to support@nordvpn.com or open nordvpn.com")).toEqual([]);
  });

  it("fails a link whose host only starts like an allowed one", () => {
    expect(flagged("https://nordvpn.com.evil.io/login")).toEqual(["https://nordvpn.com.evil.io/login"]);
    expect(flagged("https://nordvpn.com@evil.io/x")).toEqual(["https://nordvpn.com@evil.io/x"]);
    expect(flagged("https://nord")).toEqual(["https://nord"]);
  });

  it("fails a link written without https:// that the fact sheet doesn't have", () => {
    expect(flagged("Renew at www.evil-phish.com/renew today")).toEqual(["www.evil-phish.com/renew"]);
    expect(flagged("Renew at evil.io/renew")).toEqual(["evil.io/renew"]);
  });

  it("does not read prices, versions or Liquid as links", () => {
    expect(flagged("Only $3.39 a month, version 2.0, hi {{${first_name} | default: 'there'}} and {{custom_attribute.${plan.name}}}")).toEqual([]);
  });
});

describe("domains written without https://", () => {
  const deepOnly = briefFacts.parse({ urls: [{ key: "deal", label: "Deal", url: "https://nordvpn.com/deal/winter" }] });
  const flaggedDeep = (text: string) => checkUrls(text, deepOnly, "body").filter((f) => f.rule === "url_allowlist").map((f) => f.span);
  it("passes a mention of a fact-sheet link's own site", () => {
    expect(flaggedDeep("Visit nordvpn.com today or NordVPN.com, or www.nordvpn.com/deal/winter")).toEqual([]);
  });
  it("fails any other site, whatever its ending", () => {
    expect(flaggedDeep("Renew at evil.ru/renew, bad.cc or x.to")).toEqual(["evil.ru/renew", "bad.cc", "x.to"]);
  });
  it("does not read abbreviations as sites", () => {
    expect(flaggedDeep("e.g. at 9 a.m., i.e. today, in the U.S. and the U.K.")).toEqual([]);
  });
});
