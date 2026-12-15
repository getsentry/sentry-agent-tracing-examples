import { createHash } from "node:crypto";

export function messageMatches(text: unknown, digest: string, block?: string): boolean {
  if (typeof text !== "string") return false;
  const matches = (value: string) => value.length > 0 && createHash("sha256").update(value).digest("hex") === digest;
  if (matches(text)) return true;
  if (!block) return false;
  const open = `<${block}>\n`;
  const start = text.indexOf(open);
  const end = text.lastIndexOf(`\n</${block}>`);
  return start >= 0 && end > start && matches(text.slice(start + open.length, end));
}
