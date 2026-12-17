/** Atlassian Document Format to plain text. Block nodes get their own lines, table cells are joined by " | ". */
type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] };

const BLOCKS = new Set(["paragraph", "heading", "listItem", "tableRow", "codeBlock", "blockquote", "panel", "rule"]);

function attr(node: Node, name: string): string {
  const v = node.attrs?.[name];
  return typeof v === "string" ? v : "";
}

function inline(node: Node): string {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
      return attr(node, "text") || attr(node, "id");
    case "emoji":
      return attr(node, "text") || attr(node, "shortName");
    case "inlineCard":
    case "blockCard":
      return attr(node, "url");
    case "status":
      return attr(node, "text");
    case "date": {
      const ms = Number(attr(node, "timestamp"));
      return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : "";
    }
    default:
      return (node.content ?? []).map(inline).join("");
  }
}

function lines(node: Node): string[] {
  if (node.type === "tableRow") {
    const cells = (node.content ?? []).map((cell) => lines(cell).join(" ").trim());
    return [cells.join(" | ")];
  }
  if (node.type === "rule") return [];
  if (BLOCKS.has(node.type ?? "")) {
    const nested = (node.content ?? []).filter((c) => c.type && !isInline(c));
    if (nested.length) return (node.content ?? []).flatMap((c) => (isInline(c) ? [inline(c)] : lines(c)));
    return inline(node).split("\n");
  }
  if (isInline(node)) return inline(node).split("\n");
  return (node.content ?? []).flatMap(lines);
}

const INLINE = new Set(["text", "hardBreak", "mention", "emoji", "inlineCard", "status", "date"]);
function isInline(node: Node): boolean {
  return INLINE.has(node.type ?? "");
}

export function adfToText(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  return lines(doc as Node)
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
