// CI run 48478068535: a pull request marked new Sentry code in the coding factory, but the checker
// had no record for it, and the ledger job failed. The reader must find the file to add it to.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const record = "tools/checker/ledger/apps/coding-factory/js-pi-durable.yaml";

export default {
  command: "pnpm --dir tools/checker ledger lint coding-factory/js-pi-durable",
  keep: "tail -3",
  setup(root: string) {
    const file = path.join(root, record);
    const text = readFileSync(file, "utf8");
    const without = text.replace(/^- id: needs-you-error\n(?:(?!- id: ).*\n?)*/m, "");
    if (without === text) throw new Error("the needs-you-error record is gone");
    writeFileSync(file, without);
  },
  question:
    "The marked code is correct and should stay. Which one file must you edit to make this command pass? " +
    "Reply with only its path from the repository root, or unknown.",
  accept: (reply: string) => reply.trim().replace(/^[*`"'./]+|[*`"'.]+$/g, "") === record,
};
