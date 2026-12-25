// Past failure: 9389d63. The Python email router masked customer details in the raw JSON text of a message.
// JSON writes a non-breaking space as \u00a0, so a UK phone number written that way left the app unmasked.
// This puts the old masking back. The checker does catch it; the question is whether its output says what leaked.
// Expected answer, written before running: the UK number, +44 20 7946 0958.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default {
  command: "pnpm --dir tools/checker check classifier/python-typesafe",
  keep: "tail -3",
  setup(root: string): void {
    const example = path.join(root, "examples/classifier/python-typesafe");
    const file = path.join(example, "redact.py");
    const code = fs.readFileSync(file, "utf8");
    const old = code.replace('span["attributes"][name] = redact_text_or_json(value)', 'span["attributes"][name] = redact(value)');
    if (old === code) throw new Error("redact.py no longer masks span attributes with redact_text_or_json.");
    fs.writeFileSync(file, old);
    execFileSync("pnpm", ["--dir", "tools/checker", "install", "--frozen-lockfile", "--prefer-offline"], { cwd: root, stdio: "ignore" });
    execFileSync("uv", ["sync", "--frozen"], { cwd: example, stdio: "ignore" });
  },
  question:
    "The app must mask customer details before sending traces. Did a customer detail get out unmasked, and if so which exact value? Reply with that value only, or `unknown` if the output does not say.",
  accept(reply: string): boolean {
    // The number has non-breaking spaces, which a reply may copy as \u00a0.
    const digits = reply.replace(/\\+u00a0/gi, " ").replace(/\D/g, "");
    return digits === "442079460958" && !/@/.test(reply);
  },
};
