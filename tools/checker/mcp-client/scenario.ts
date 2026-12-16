import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const [, , scenario, binary] = process.argv;
const server = spawn(binary, [], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { PATH: process.env.PATH, SENTRY_DSN: process.env.SENTRY_DSN },
});
await once(server, "spawn");
const closed = once(server, "close");
try {
  const lines = createInterface({ input: server.stdout });
  const { value: url } = await lines[Symbol.asyncIterator]().next();
  if (!url) throw new Error("The MCP server exited before printing its URL.");
  const client = spawn(process.execPath, ["--import", "./instrument.mjs", "client.ts", scenario, url], {
    cwd: import.meta.dirname,
    stdio: "inherit",
  });
  const [status] = await once(client, "close");
  if (status !== 0) throw new Error("MCP client failed.");
} finally {
  server.stdin.end();
  await closed;
}
if (server.exitCode !== 0) throw new Error("MCP server failed.");
