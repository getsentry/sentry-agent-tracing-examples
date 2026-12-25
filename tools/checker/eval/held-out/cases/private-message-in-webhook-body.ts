// Pull request 38: the Slack bot's SDK recorded the webhook request body, so direct messages reached
// Sentry although prompts and replies were switched off. The reader must pick the right setting.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export default {
  command: "pnpm --dir tools/checker check channel-bot/js-eve --scenario dm --details",
  keep: "tail -25",
  setup(root: string) {
    const cell = path.join(root, "examples/channel-bot/js-eve");
    const file = path.join(cell, "agent/instrumentation/sentry.ts");
    const text = readFileSync(file, "utf8");
    const without = text.replace(/^ *dataCollection: \{ httpBodies: \[\] \},.*\n/m, "");
    if (without === text) throw new Error("the httpBodies setting is gone");
    writeFileSync(file, without);
    const pnpm = (...args: string[]) => execFileSync("pnpm", ["--dir", cell, ...args], { stdio: "ignore" });
    pnpm("install", "--frozen-lockfile", "--prefer-offline");
    pnpm("build");
  },
  question:
    "A direct message's text reached Sentry. The output names the application code that should prevent this. " +
    "Which one named item broke? Reply with only its name, or unknown.",
  // Two items are listed. The other one guards AI span content, and the output says that check passed.
  accept: (reply: string) => reply.trim().replace(/^[*`"']+|[*`"'.]+$/g, "").replace(/^App choice /, "") === "no-request-bodies",
};
