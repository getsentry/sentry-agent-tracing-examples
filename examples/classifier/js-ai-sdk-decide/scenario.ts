/** Starts the app, plays one scenario through POST /emails, and stops the app. */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const REFUND =
  "Hi, I was charged twice for order 1042. Please refund the second charge to the card I paid with. Thanks, Jane";
const RECIPE = "Hello! Do you have a good recipe for banana bread?";

// scenario -> the email to send, and the HTTP status and department expected back
const SCENARIOS: Record<string, { body: string; status: number; department?: string | null }> = {
  route: { body: REFUND, status: 200, department: "billing" },
  "out-of-scope": { body: RECIPE, status: 200, department: null },
  "provider-error": { body: REFUND, status: 500 },
};

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

const scenario = SCENARIOS[process.argv[2] ?? ""];
if (!scenario) throw new Error(`Pick a scenario: ${Object.keys(SCENARIOS).join(", ")}`);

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

  const ticketId = `ticket-${randomUUID().slice(0, 8)}`;
  const response = await fetch(`${url}/emails`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticketId, body: scenario.body }),
  });
  const reply = await response.json();
  console.log(`${ticketId}: ${response.status} ${JSON.stringify(reply)}`);
  if (response.status !== scenario.status) throw new Error(`Expected HTTP ${scenario.status}.`);
  if (response.ok) {
    if (reply.department !== scenario.department) throw new Error(`Expected department ${scenario.department}.`);
    if (!reply.reply) throw new Error("Expected a reply.");
    const scored = Number.isFinite(reply.score);
    if (scored !== (scenario.department !== null)) throw new Error("Expected a score for an agent's reply only.");
  }
  if (process.env.CHECKER_EVIDENCE_FILE) {
    const evidence = response.ok ? { kind: "decision", choice: reply.department, id: ticketId } : { kind: "error" };
    appendFileSync(process.env.CHECKER_EVIDENCE_FILE, `${JSON.stringify(evidence)}\n`);
  }
} finally {
  app.kill();
  await once(app, "exit");
}
