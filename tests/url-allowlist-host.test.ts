import { describe, expect, it } from "vitest";
import { briefFacts } from "@/lib/schemas/brief";
import { checkUrls } from "@/server/guardrails/urls";
import { allowedLink } from "@/server/rules/check-tables";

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

describe("a site a page allows", () => {
  const none = briefFacts.parse({ urls: [] });
  const site = allowedLink("nordvpn.com");
  const page = allowedLink("https://support.nordvpn.com/billing");
  const allowed = ["url" in site ? site.url : "", "url" in page ? page.url : ""];
  const flaggedWith = (text: string) => checkUrls(text, none, "body", allowed).filter((f) => f.rule === "url_allowlist").map((f) => f.span);

  it("allows every page on it, written with www. or without, as a full link or bare", () => {
    expect(allowed[0]).toBe("https://nordvpn.com");
    expect(flaggedWith("See https://www.nordvpn.com/pricing")).toEqual([]);
    expect(flaggedWith("See https://nordvpn.com/pricing")).toEqual([]);
    expect(flaggedWith("See www.nordvpn.com/pricing")).toEqual([]);
  });

  it("keeps an allowed address to its own page and the pages under it, with www. or without", () => {
    expect(flaggedWith("See https://support.nordvpn.com/billing/refunds")).toEqual([]);
    expect(flaggedWith("See https://www.support.nordvpn.com/billing")).toEqual([]);
    expect(flaggedWith("See https://support.nordvpn.com/other")).toEqual(["https://support.nordvpn.com/other"]);
    expect(flaggedWith("See https://nordvpn.support.com/billing")).toEqual(["https://nordvpn.support.com/billing"]);
  });

  it("allows no other site, nor its look-alikes, nor a link with credentials", () => {
    expect(flaggedWith("See https://www.nordvpn.com.evil.io/x")).toEqual(["https://www.nordvpn.com.evil.io/x"]);
    expect(flaggedWith("See https://nordvpn.com@evil.io/x")).toEqual(["https://nordvpn.com@evil.io/x"]);
    expect(flaggedWith("See https://www.nordvpn.com:8443/x")).toEqual(["https://www.nordvpn.com:8443/x"]);
  });

});

describe("www. on a fact-sheet link", () => {
  it("is the same site, so copy may write it either way", () => {
    expect(flagged("See https://www.nordvpn.com/pricing")).toEqual([]);
    expect(flagged("Go to https://www.nordvpn.com/deal/winter?utm_source=email")).toEqual([]);
    const www = briefFacts.parse({ urls: [{ key: "deal", label: "Deal", url: "https://www.nordvpn.com/deal/winter" }] });
    const flaggedWww = (text: string) => checkUrls(text, www, "body").filter((f) => f.rule === "url_allowlist").map((f) => f.span);
    expect(flaggedWww("Go to https://nordvpn.com/deal/winter")).toEqual([]);
  });

  it("still holds the link to the page the fact sheet names, to https, and to no other site", () => {
    const deepOnly = briefFacts.parse({ urls: [{ key: "deal", label: "Deal", url: "https://nordvpn.com/deal/winter" }] });
    const flaggedDeep = (text: string) => checkUrls(text, deepOnly, "body").filter((f) => f.rule === "url_allowlist").map((f) => f.span);
    expect(flaggedDeep("See https://www.nordvpn.com/pricing")).toEqual(["https://www.nordvpn.com/pricing"]);
    expect(flaggedDeep("See http://www.nordvpn.com/deal/winter")).toEqual(["http://www.nordvpn.com/deal/winter"]);
    expect(flaggedDeep("See https://www.nordvpn.com.evil.io/deal/winter")).toEqual(["https://www.nordvpn.com.evil.io/deal/winter"]);
    expect(flaggedDeep("See https://www2.nordvpn.com/deal/winter")).toEqual(["https://www2.nordvpn.com/deal/winter"]);
  });

  it("does not let an internal host through, whatever the fact sheet says", () => {
    const internal = briefFacts.parse({ urls: [{ key: "doc", label: "Doc", url: "https://docs.google.com/document/d/1" }] });
    const found = checkUrls("See https://www.docs.google.com/document/d/1", internal, "body").map((f) => f.rule);
    expect(found).toEqual(["url_forbidden_host"]);
  });
});
