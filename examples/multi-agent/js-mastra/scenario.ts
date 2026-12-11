/** Starts the app, plays one scenario through POST /events, and stops the app. */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

// scenario -> the message to send
const SCENARIOS: Record<string, string> = {
  delegate: "Plan a party for 40 guests on Dec 18: I need a venue and food.",
  "tool-failure": "Please cancel my venue booking BK-404.",
};

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

const message = SCENARIOS[process.argv[2] ?? ""];
if (!message) throw new Error(`Pick a scenario: ${Object.keys(SCENARIOS).join(", ")}`);

const port = await freePort();
const url = `http://localhost:${port}`;
const app = spawn("node", ["--import", "./instrument.mjs", "app.ts"], {
  env: { ...process.env, PORT: String(port) },
  stdio: "inherit",
});
try {
  for (let tries = 0; !(await fetch(`${url}/health`).catch(() => null))?.ok; tries++) {
    if (app.exitCode !== null || tries === 120) throw new Error("The app did not become ready.");
    await sleep(250);
  }

  const eventId = `event-${randomUUID().slice(0, 8)}`;
  const response = await fetch(`${url}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ eventId, message }),
  });
  const { reply } = await response.json();
  console.log(`${eventId}: ${response.status} ${reply}`);
  if (response.status !== 200 || !reply) throw new Error("Expected HTTP 200 and a reply.");
} finally {
  app.kill();
  await once(app, "exit");
}
