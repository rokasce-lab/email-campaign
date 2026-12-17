import { describe, expect, it } from "vitest";
import { inboxTestCsv } from "@/server/export/inbox-test";

describe("inboxTestCsv", () => {
  it("sends every subject option of an email with every preheader its send has, quoting where needed", () => {
    const csv = inboxTestCsv([
      { sendKey: "main", send: "Main", variant: "No DP", subjects: ["Renew early", "Save 70%, today"], preheader: "Lock it in" },
      { sendKey: "main", send: "Main", variant: "DP", subjects: ["Your deal is here"], preheader: 'Your "deal" waits' },
      { sendKey: "reminder", send: "Reminder", variant: "No DP", subjects: ["Still time", " "], preheader: "Ends soon" },
    ]);
    expect(csv.split("\r\n")).toEqual([
      "send,variant,subject,preheader",
      "Main,No DP,Renew early,Lock it in",
      'Main,No DP,Renew early,"Your ""deal"" waits"',
      'Main,No DP,"Save 70%, today",Lock it in',
      'Main,No DP,"Save 70%, today","Your ""deal"" waits"',
      "Main,DP,Your deal is here,Lock it in",
      'Main,DP,Your deal is here,"Your ""deal"" waits"',
      "Reminder,No DP,Still time,Ends soon",
      "",
    ]);
  });

  it("lists a preheader once when two variants of a send share it", () => {
    const csv = inboxTestCsv([
      { sendKey: "main", send: "Main", variant: "A", subjects: ["One"], preheader: "Same" },
      { sendKey: "main", send: "Main", variant: "B", subjects: ["Two"], preheader: "Same " },
    ]);
    expect(csv.split("\r\n")).toEqual(["send,variant,subject,preheader", "Main,A,One,Same", "Main,B,Two,Same", ""]);
  });

  it("still lists the subjects of a send with no preheader", () => {
    const csv = inboxTestCsv([{ sendKey: "main", send: "Main", variant: "", subjects: ["Only subject"], preheader: "" }]);
    expect(csv.split("\r\n")).toEqual(["send,variant,subject,preheader", "Main,,Only subject,", ""]);
  });
});
