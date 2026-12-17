import { describe, expect, it } from "vitest";
import { NOT_READ, RULE_GUIDES } from "@/lib/rules/page-guide";
import { rulesFor, slotKitsFor, teamRules, templateSlotProblems, type TemplateSlotRow } from "@/lib/rules/team-rules";
import { KIT_INFO, TEMPLATE_KITS, type TemplateKitId } from "@/lib/template-kits";
import { pageReport } from "@/server/rules/page-check";
import { NO_SET } from "@/server/rules/reading";
import { readTemplateSlots } from "@/server/rules/template-slots";
import { assemble, DEFAULT_FOOTER_SNIPPET, type AssembleInput } from "@/server/templates/assemble";
import { BADGE_STRIP_MARK } from "@/server/templates/blocks";
import { KITS } from "@/server/templates/kits";
import { applyTemplateSlots, honouredSlots, type SlotInputs } from "@/server/templates/slots";
import { validateRender } from "@/server/templates/validate";
import type { EmailCopy } from "@/lib/schemas/copy";
import { NO_BADGE } from "@/lib/spec/schema";
import { HEYPOLO_DISCLAIMER, heypoloEmail, heypoloFacts } from "./fixtures";
import { NORDPASS_EXAMPLES } from "./nordpass-examples";

const VPN = { id: "vpn", name: "NordVPN", slug: "nordvpn", templateKit: "nordvpn" };
const PASS = { id: "pass", name: "NordPass", slug: "nordpass", templateKit: "nordpass" };
const FONTS = "block:V-Asian_Fonts_Pack_LOC";

describe("the slots each template declares", () => {
  it("are on the kit itself, as the rules screen and the import know them", () => {
    for (const id of TEMPLATE_KITS) expect(KITS[id].slots).toBe(KIT_INFO[id].slots);
  });

  it.each(TEMPLATE_KITS)("%s: are only the ones its markup can honour", (id) => {
    const kit = KITS[id];
    const ids = kit.slots.map((s) => s.id);
    // A badge needs the kit's own badge design; NordPass has none.
    expect(ids.includes("badge")).toBe(Boolean(kit.badgeStrip));
    // Each block slot is a shell block on a line of its own, and each such block has a slot.
    expect(ids.filter((s) => s.startsWith("block:"))).toEqual(kit.shellBlocks.map((b) => `block:${b}`));
    expect(ids).toContain("footer");
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("checking a page's template slots against a template", () => {
  const rows = (...pairs: Array<[string, string]>): TemplateSlotRow[] => pairs.map(([slot, value]) => ({ slot, value }));

  it("accepts every value each slot declares, on the template that declares it", () => {
    for (const kit of TEMPLATE_KITS)
      for (const slot of KIT_INFO[kit].slots) {
        const values = slot.values === "contentBlock" ? ["V-footer-general-without-socials_LOC", "p-footer-upsell-dragdrop"] : slot.values.map((v) => v.value);
        for (const value of values) expect(templateSlotProblems(rows([slot.id, value]), [kit]), `${kit} ${slot.id} ${value}`).toEqual([]);
      }
  });

  it("refuses a slot the product's template doesn't have, naming it and what it has", () => {
    expect(templateSlotProblems(rows(["badge", "personal_offer"]), ["nordpass"])).toEqual([
      'The NordPass email template has no slot "Badge". It has: Default footer.',
    ]);
    expect(templateSlotProblems(rows(["Logo", "White"]), ["nordvpn"])).toEqual([
      'The NordVPN email template has no slot "Logo". It has: Badge, Default footer, V-Asian_Fonts_Pack_LOC.',
    ]);
  });

  it("refuses a value outside the slot's list, naming the slot, the value and what it can be", () => {
    expect(templateSlotProblems(rows(["badge", "Gold"]), ["nordvpn"])).toEqual(['"Badge" is "Gold". It can be: None, Personal offer, Black Friday.']);
    expect(templateSlotProblems(rows([FONTS, "Sometimes"]), ["nordvpn"])).toEqual(['"V-Asian_Fonts_Pack_LOC" is "Sometimes". It can be: Shown, Left out.']);
    expect(templateSlotProblems(rows(["footer", "<div>Footer</div>"]), ["nordpass"])).toEqual([
      '"Default footer" is "<div>Footer</div>". It takes the name of a Braze content block, such as V-footer-general-without-socials_LOC.',
    ]);
  });

  it("refuses a slot set twice, one with no value, and a value with no slot", () => {
    expect(templateSlotProblems(rows(["badge", "none"], ["badge", "black_friday"], ["footer", ""], ["", "Shown"]), ["nordvpn"])).toEqual([
      '"Badge" is set more than once. Keep one row for it.',
      '"Default footer" has no value.',
      'A row has the value "Shown" and no slot.',
    ]);
  });

  it("checks a page for all products against every template that has the slot", () => {
    const all = slotKitsFor("all", [VPN, PASS]);
    expect(all).toEqual(["nordvpn", "nordpass"]);
    expect(templateSlotProblems(rows(["badge", "black_friday"], ["footer", "V-footer-a_LOC"]), all)).toEqual([]);
    expect(templateSlotProblems(rows(["badge", "Gold"]), all)).toEqual(['"Badge" is "Gold". It can be: None, Personal offer, Black Friday.']);
    expect(slotKitsFor(PASS.id, [VPN, PASS])).toEqual(["nordpass"]);
    // A product saved before it had a template choice is on the default one.
    expect(slotKitsFor("x", [{ id: "x", name: "X", slug: "x" }])).toEqual(["nordvpn"]);
  });
});

describe("reading the Template slots table", () => {
  const table = (rows: string[][], head = ["Slot", "Value"]) =>
    `<h2>Template slots</h2><table><tbody><tr>${head.map((h) => `<th><p><strong>${h}</strong></p></th>`).join("")}</tr>${rows
      .map((r) => `<tr>${r.map((c) => `<td><p>${c}</p></td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;

  it("reads each row as the slot and value the template declares, whatever their case and spacing", () => {
    const html = table([
      ["badge", "black friday"],
      ["Default Footer", "{{content_blocks.${V-footer-transactional_LOC}}}"],
      ["{{content_blocks.${V-Asian_Fonts_Pack_LOC}}}", "LEFT OUT"],
      ["", ""],
    ]);
    expect(readTemplateSlots(html)).toEqual([
      { slot: "badge", value: "black_friday" },
      { slot: "footer", value: "V-footer-transactional_LOC" },
      { slot: FONTS, value: "left_out" },
    ]);
  });

  it("keeps the page's own words for what no template knows, so the check can quote them", () => {
    const read = readTemplateSlots(table([["Logo", "White"], ["Badge", "Gold"]]))!;
    expect(read).toEqual([
      { slot: "Logo", value: "White" },
      { slot: "badge", value: "Gold" },
    ]);
    expect(templateSlotProblems(read, ["nordvpn"])).toEqual([
      'The NordVPN email template has no slot "Logo". It has: Badge, Default footer, V-Asian_Fonts_Pack_LOC.',
      '"Badge" is "Gold". It can be: None, Personal offer, Black Friday.',
    ]);
  });

  it("finds nothing on a page without a Slot and Value table", () => {
    expect(readTemplateSlots("<h2>Badges</h2><p>Personal offer for EB.</p>")).toBeNull();
    expect(readTemplateSlots(table([["Badge", "None"]], ["Name", "Code"]))).toBeNull();
    expect(readTemplateSlots(table([["Badge", "None", "x"]], ["Slot", "Value", "Note"]))).toBeNull();
  });

  it("reads the guide's example as the guide says, and the template takes it", () => {
    const [head, ...rows] = RULE_GUIDES.templateSlots.example.map((line) => line.split(" | "));
    expect(readTemplateSlots(table(rows, head))).toEqual(RULE_GUIDES.templateSlots.reads.templateSlots);
    expect(templateSlotProblems(RULE_GUIDES.templateSlots.reads.templateSlots!, ["nordvpn"])).toEqual([]);
  });
});

describe("checking a knowledge-base page", () => {
  const origin = { kind: "confluence" as const, pageId: "1", version: 2 };
  const read = (templateSlots: TemplateSlotRow[]) => ({ proposal: { ...NO_SET, templateSlots }, problems: [] });
  const slots = (r: ReturnType<typeof pageReport>) => r.rules.find((x) => x.section === "templateSlots");

  it("says a slot the page's product can't take can't be used, and why", () => {
    const badge = read([{ slot: "badge", value: "personal_offer" }]);
    expect(slots(pageReport({ title: "Knowledge base (Pass)", html: "", origin }, badge, teamRules.parse({}), [VPN, PASS]))).toEqual({
      section: "templateSlots",
      state: "blocked",
      problems: ['The NordPass email template has no slot "Badge". It has: Default footer.'],
    });
    expect(slots(pageReport({ title: "Knowledge base (VPN)", html: "", origin }, badge, teamRules.parse({}), [VPN, PASS]))).toMatchObject({ state: "waiting" });
  });

  it("counts the table's heading as read, and points a page's badges and layout headings to it", () => {
    const html = "<h2>Template slots</h2><p>See the table.</p><h2>Badges</h2><p>Personal offer for EB.</p><h2>Logo</h2><p>White.</p>";
    const report = pageReport({ title: "Knowledge base (VPN)", html, origin }, read([{ slot: "badge", value: "none" }]), teamRules.parse({}), [VPN]);
    expect(report.notRead).toEqual([
      { id: "badges", headings: ["Badges"] },
      { id: "layout", headings: ["Logo"] },
    ]);
    for (const id of ["badges", "layout"]) expect(NOT_READ.find((t) => t.id === id)?.instead).toContain("Template slots");
  });
});

describe("a product's template slots", () => {
  it("come from its own page first, slot by slot, with the page for all products filling the rest", () => {
    const rules = teamRules.parse({
      all: { templateSlots: [{ slot: "badge", value: "personal_offer" }, { slot: "footer", value: "V-footer-a_LOC" }] },
      products: { pass: { templateSlots: [{ slot: "footer", value: "p-footer-upsell-dragdrop" }] } },
    });
    expect(rulesFor(rules, "pass").templateSlots).toEqual({ badge: "personal_offer", footer: "p-footer-upsell-dragdrop" });
    expect(rulesFor(rules, "vpn").templateSlots).toEqual({ badge: "personal_offer", footer: "V-footer-a_LOC" });
    expect(rulesFor(teamRules.parse({}), "vpn").templateSlots).toEqual({});
  });

  it("are left out of a template that doesn't have them, or doesn't take the value", () => {
    const set = { badge: "personal_offer", footer: "p-footer-upsell-dragdrop", [FONTS]: "left_out", logo: "white" };
    expect(honouredSlots("nordpass", set)).toEqual({ footer: "p-footer-upsell-dragdrop" });
    expect(honouredSlots("nordvpn", { ...set, badge: "gold" })).toEqual({ [FONTS]: "left_out", footer: "p-footer-upsell-dragdrop" });
  });
});

/* ------------------------------------------------------------ assembly */

const hero = {
  src: "https://cdn.example.com/hero-heypolo-26q3-1200x675.png",
  alt: "A family checking arrival alerts on a phone",
  width: 1200,
  height: 675,
  href: "https://heypolo.com/campaigns/privacy",
};

/** One email per template: the NordVPN fixture, and NordPass's own image-and-CTA export. */
const BASE: Record<TemplateKitId, AssembleInput> = {
  nordvpn: {
    templateKey: "plain+standard",
    copy: heypoloEmail() as EmailCopy,
    facts: heypoloFacts,
    disclaimerText: HEYPOLO_DISCLAIMER,
    hero,
    footerSnippet: DEFAULT_FOOTER_SNIPPET,
  },
  nordpass: { ...NORDPASS_EXAMPLES.find((e) => e.name === "image-and-cta")!.input, kit: "nordpass" },
};

/** The campaign's own choices: a spec campaign that names no footer and picks no badge, with no shell block switched off. */
const OPEN: SlotInputs = { badge: null, footer: "", settingsFooter: DEFAULT_FOOTER_SNIPPET, shellBlocksOff: [] };

/** Builds an email the way the app does: the slots applied to the campaign's choices, then the ordinary assembly. */
function built(kit: TemplateKitId, set: Record<string, string>, own: Partial<SlotInputs> = {}) {
  const base = BASE[kit];
  const applied = applyTemplateSlots(kit, set, { ...OPEN, footer: base.footerSnippet, ...own });
  const input: AssembleInput = {
    ...base,
    footerSnippet: applied.footer,
    shellBlocksOff: applied.shellBlocksOff,
    ...(applied.badge?.kind === "built" && { badge: applied.badge.badge }),
  };
  const result = assemble(input);
  const report = validateRender({
    html: result.html,
    plainText: result.plainText,
    templateKey: base.templateKey,
    facts: base.facts,
    subject: result.subject,
    preheader: result.preheader,
    expectedDisclaimer: base.disclaimerText,
    campaignSlug: "slots",
    imagesArePublic: true,
    footer: applied.footer,
    contentBlocks: [],
    badge: applied.badge,
    kit,
  });
  return { applied, input, result, report };
}

/** Every value of every slot each template declares, as one rule each. */
const EACH_VALUE = TEMPLATE_KITS.flatMap((kit) =>
  KIT_INFO[kit].slots.flatMap((slot) =>
    (slot.values === "contentBlock" ? ["V-footer-general-without-socials_LOC"] : slot.values.map((v) => v.value)).map(
      (value) => [`${kit} ${slot.id}=${value}`, kit, slot.id, value] as const,
    ),
  ),
);

describe("assembly with template slots", () => {
  it.each(TEMPLATE_KITS)("%s: with no slot set, gives back the campaign's own choices and the same bytes", (kit) => {
    const own: SlotInputs = { badge: { kind: "described", text: "A new strip" }, footer: null, settingsFooter: "{{content_blocks.${S}}}", shellBlocksOff: ["V-Asian_Fonts_Pack_LOC"] };
    expect(applyTemplateSlots(kit, {}, own)).toEqual({ slots: {}, badge: own.badge, footer: own.settingsFooter, shellBlocksOff: own.shellBlocksOff });
    expect(applyTemplateSlots(kit, {}, OPEN)).toEqual({ slots: {}, badge: null, footer: "", shellBlocksOff: [] });
    const { input, result } = built(kit, {});
    expect(input).toEqual({ ...BASE[kit], shellBlocksOff: [] });
    expect(result.html).toBe(assemble(BASE[kit]).html);
  });

  it.each(EACH_VALUE)("%s: renders the golden bytes and passes the render validation", (_name, kit, slot, value) => {
    const { applied, result, report } = built(kit, { [slot]: value }, slot === "footer" ? { footer: "" } : {});
    expect(applied.slots).toEqual({ [slot]: value });
    expect(report.errors).toEqual([]);
    expect(result.html).toMatchSnapshot();
    // Same inputs, same bytes.
    expect(built(kit, { [slot]: value }, slot === "footer" ? { footer: "" } : {}).result.hash).toBe(result.hash);
  });

  it("puts the default badge in when the campaign picks none, and leaves it to the campaign otherwise", () => {
    const strips = (html: string) => html.split(BADGE_STRIP_MARK).length - 1;
    expect(strips(built("nordvpn", { badge: "personal_offer" }).result.html)).toBe(1);
    expect(built("nordvpn", { badge: "personal_offer" }).result.html).toContain("Personal offer");
    expect(strips(built("nordvpn", { badge: "none" }).result.html)).toBe(0);

    const picked = built("nordvpn", { badge: "personal_offer" }, { badge: { kind: "built", badge: "black_friday" } });
    expect(picked.result.html).toContain("Black Friday");
    expect(picked.result.html).not.toContain(">Personal offer<");
    // A badge described in words has no design: the email goes without one, the default included.
    const described = built("nordvpn", { badge: "personal_offer" }, { badge: { kind: "described", text: "A purple strip" } });
    expect(strips(described.result.html)).toBe(0);
    expect(described.report.errors).toEqual([]);
  });

  it("leaves the default badge out of a campaign that picks No badge, and puts it in one that picks nothing", () => {
    const strips = (html: string) => html.split(BADGE_STRIP_MARK).length - 1;
    expect(applyTemplateSlots("nordvpn", { badge: "black_friday" }, { ...OPEN, badge: NO_BADGE }).badge).toBeNull();
    const none = built("nordvpn", { badge: "black_friday" }, { badge: NO_BADGE });
    expect(strips(none.result.html)).toBe(0);
    expect(none.report.errors).toEqual([]);
    expect(none.result.html).toBe(assemble(BASE.nordvpn).html);
    expect(applyTemplateSlots("nordvpn", { badge: "black_friday" }, OPEN).badge).toEqual({ kind: "built", badge: "black_friday" });
    // With no page default, No badge is what no pick always was.
    expect(applyTemplateSlots("nordvpn", {}, { ...OPEN, badge: NO_BADGE })).toEqual(applyTemplateSlots("nordvpn", {}, OPEN));
  });

  it("uses the default footer only where the campaign names none, before the one in Settings", () => {
    const set = { footer: "V-footer-transactional_LOC" };
    const ref = "{{content_blocks.${V-footer-transactional_LOC}}}";
    expect(built("nordvpn", set, { footer: "" }).applied.footer).toBe(ref);
    expect(built("nordvpn", set, { footer: null }).applied.footer).toBe(ref);
    expect(built("nordvpn", set, { footer: "{{content_blocks.${Own_LOC}}}" }).applied.footer).toBe("{{content_blocks.${Own_LOC}}}");
    const html = built("nordvpn", set, { footer: "" }).result.html;
    expect(html.split(ref)).toHaveLength(2);
    expect(html).not.toContain(DEFAULT_FOOTER_SNIPPET);
  });

  it("shows or leaves out a shell block for the product, before the switch in Settings", () => {
    const line = "{{content_blocks.${V-Asian_Fonts_Pack_LOC}}}";
    expect(built("nordvpn", { [FONTS]: "left_out" }).result.html).not.toContain(line);
    expect(built("nordvpn", { [FONTS]: "shown" }, { shellBlocksOff: ["V-Asian_Fonts_Pack_LOC"] }).result.html).toContain(line);
    expect(built("nordvpn", {}, { shellBlocksOff: ["V-Asian_Fonts_Pack_LOC"] }).result.html).not.toContain(line);
    expect(applyTemplateSlots("nordvpn", { [FONTS]: "left_out" }, { ...OPEN, shellBlocksOff: ["V-Asian_Fonts_Pack_LOC"] }).shellBlocksOff).toEqual(["V-Asian_Fonts_Pack_LOC"]);
  });

  it("leaves a NordPass email as it is for a slot only NordVPN has", () => {
    const { applied, result } = built("nordpass", { badge: "personal_offer", [FONTS]: "left_out" });
    expect(applied.slots).toEqual({});
    expect(result.html).toBe(assemble(BASE.nordpass).html);
  });
});
