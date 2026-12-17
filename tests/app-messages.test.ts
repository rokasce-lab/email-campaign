import { describe, expect, it } from "vitest";
import {
  appMessagesCsv,
  pasteReadyFiles,
  tagText,
  translationIdFor,
  type AppMessage,
} from "@/server/export/app-messages";

const message = (over: Partial<AppMessage> & Pick<AppMessage, "fields">): AppMessage => ({
  touchpointKey: "main",
  block: "modal",
  variantKey: "-",
  send: "Main",
  channel: "MODAL",
  variant: "",
  status: "approved",
  ...over,
});

describe("appMessagesCsv", () => {
  it("writes one row per filled field, in the order given", () => {
    const csv = appMessagesCsv([
      message({
        block: "push",
        channel: "PUSH",
        fields: [
          { id: "main_push_title", label: "Title", text: "Your deal ends tomorrow" },
          { id: "main_push_body", label: "Body", text: "Renew now and keep your price." },
        ],
      }),
      message({
        touchpointKey: "reminder",
        send: "Reminder",
        block: "slide_up",
        channel: "SLIDE-UP",
        variant: "A",
        status: "draft",
        fields: [{ id: "reminder_slide_up_body", label: "Body", text: "Last day to renew." }],
      }),
    ]);
    expect(csv.split("\r\n")).toEqual([
      "send,channel,variant,status,field,text",
      "Main,PUSH,,approved,Title,Your deal ends tomorrow",
      "Main,PUSH,,approved,Body,Renew now and keep your price.",
      "Reminder,SLIDE-UP,A,draft,Body,Last day to renew.",
      "",
    ]);
  });

  it("leaves out a field with no text", () => {
    const csv = appMessagesCsv([
      message({ fields: [{ id: "a", label: "Title", text: "Hi" }, { id: "b", label: "Extra text", text: "  " }] }),
    ]);
    expect(csv).toBe("send,channel,variant,status,field,text\r\nMain,MODAL,,approved,Title,Hi\r\n");
  });

  it("quotes commas, quotes and line breaks", () => {
    const csv = appMessagesCsv([message({ fields: [{ id: "a", label: "Body", text: 'Fast, "private"\nand yours' }] })]);
    expect(csv).toContain('Main,MODAL,,approved,Body,"Fast, ""private""\nand yours"\r\n');
  });

  it("is only the header when there is nothing to hand over", () => {
    expect(appMessagesCsv([])).toBe("send,channel,variant,status,field,text\r\n");
  });

  it("adds the translation id and the tagged text when asked", () => {
    const csv = appMessagesCsv(
      [message({ fields: [{ id: "main_modal_title", label: "Title", text: "Hi" }] })],
      true,
    );
    expect(csv.split("\r\n")).toEqual([
      "send,channel,variant,status,field,text,translation_id,tagged",
      "Main,MODAL,,approved,Title,Hi,main_modal_title,{% translation main_modal_title %}Hi{% endtranslation %}",
      "",
    ]);
  });
});

describe("translationIdFor", () => {
  const axes = [
    { key: "vertical", values: [{ key: "a" }, { key: "b" }] },
    { key: "pricing", values: [{ key: "main" }, { key: "dp" }] },
  ];

  it("is <send>_<channel>_<field>, lowercase with underscores", () => {
    expect(translationIdFor(axes, "reminder_1", "slide_up", "pricing=main|vertical=a", "extraText")).toBe(
      "reminder_1_slide_up_extra_text_a",
    );
  });

  it("counts list fields from 1, as the emails do", () => {
    expect(translationIdFor([], "main", "modal", "-", "bodyParagraphs.0")).toBe("main_modal_body_paragraph_1");
    expect(translationIdFor([], "main", "modal", "-", "bullets.2")).toBe("main_modal_bullet_3");
    expect(translationIdFor([], "main", "modal", "-", "cta.label")).toBe("main_modal_cta_label");
  });

  it("ends the DP version in _dp, as the emails do", () => {
    expect(translationIdFor(axes, "main", "push", "pricing=dp|vertical=b", "title")).toBe("main_push_title_b_dp");
    expect(translationIdFor([], "main", "push", "-", "title")).toBe("main_push_title");
  });
});

describe("tagText", () => {
  it("wraps text with a price variable whole, the variable inside the tag as in the emails", () => {
    expect(tagText("main_push_body", "Renew from {{price_1m-2y_basic}}/month")).toEqual({
      tagged: "{% translation main_push_body %}Renew from {{price_1m-2y_basic}}/month{% endtranslation %}",
      ids: ["main_push_body"],
    });
  });

  it("wraps each branch of a DP condition and leaves the if outside every tag", () => {
    const text = "{% if {{custom_attribute.${vpn_user}.DP}} == true %}A special price for you{% else %}Only {{price_1m-2y_basic}}/month{% endif %}";
    const { tagged, ids } = tagText("main_push_body", text);
    expect(tagged).toBe(
      "{% if {{custom_attribute.${vpn_user}.DP}} == true %}{% translation main_push_body_part1 %}A special price for you{% endtranslation %}{% else %}{% translation main_push_body_part2 %}Only {{price_1m-2y_basic}}/month{% endtranslation %}{% endif %}",
    );
    expect(ids).toEqual(["main_push_body_part1", "main_push_body_part2"]);
    for (const inside of tagged.matchAll(/\{% translation \S+ %\}([\s\S]*?)\{% endtranslation %\}/g))
      expect(inside[1]).not.toMatch(/\{%/);
  });

  it("keeps spaces outside the tag and skips a stretch of variables only", () => {
    const { tagged, ids } = tagText("x", "{% if a %} Hi {% endif %} {{price}} {% if b %}{{price}}{% endif %}");
    expect(tagged).toBe("{% if a %} {% translation x_part1 %}Hi{% endtranslation %} {% endif %} {{price}} {% if b %}{{price}}{% endif %}");
    expect(ids).toEqual(["x_part1"]);
  });
});

describe("pasteReadyFiles", () => {
  it("writes one labelled, tagged plain-text file per message, named send-channel-variant", () => {
    const files = pasteReadyFiles([
      message({
        touchpointKey: "reminder_1",
        block: "slide_up",
        channel: "SLIDE-UP",
        variantKey: "pricing=dp",
        variant: "DP",
        send: "Reminder 1",
        fields: [
          { id: "reminder_1_slide_up_body_dp", label: "Body", text: "Last day." },
          { id: "reminder_1_slide_up_extra_text_dp", label: "Extra text", text: " " },
        ],
      }),
    ]);
    expect(files).toEqual([
      {
        path: "app-messages/reminder_1-slide_up-pricing-dp.txt",
        content:
          "Reminder 1 · SLIDE-UP · DP (approved)\nPaste each tagged text into the field named above it.\n\nBody [reminder_1_slide_up_body_dp]\n{% translation reminder_1_slide_up_body_dp %}Last day.{% endtranslation %}\n",
      },
    ]);
  });
});
