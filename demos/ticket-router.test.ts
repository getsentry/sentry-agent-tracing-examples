/** Sends the refund email from the page, through the Worker and its container. The model's replies are scripted. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";

import { EmulateHarness } from "../tools/checker/src/emulate/server.ts";
import { parse } from "../tools/checker/node_modules/yaml/dist/index.js";

const WORKER = "http://127.0.0.1:48787";
const scripts = parse(readFileSync("../examples/classifier/js-ai-sdk-decide/emulate.yaml", "utf8"));

test("an email gets a reply and a link to its own trace", { timeout: 240_000 }, async () => {
  const model = new EmulateHarness({ services: ["ai"] });
  await model.start();
  after(() => model.close());
  await model.loadScenarioRules(scripts.route);

  // The scripted model answers only on localhost, which the container can't reach.
  const { host } = new URL(model.modelBaseUrl);
  const door = createServer((req, res) => {
    const forward = request(model.modelBaseUrl + req.url, { method: req.method, headers: { ...req.headers, host } });
    forward.on("response", (reply) => reply.pipe(res.writeHead(reply.statusCode!, reply.headers)));
    req.pipe(forward);
  }).listen(0, "0.0.0.0");
  await once(door, "listening");
  after(() => door.close());

  const vars = {
    OPENROUTER_API_KEY: "scripted",
    SENTRY_DSN: "http://public@127.0.0.1:9/1",
    MODEL_BASE_URL: `http://host.docker.internal:${(door.address() as AddressInfo).port}`,
  };
  const flags = Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  const worker = spawn("node_modules/.bin/wrangler", ["dev", "--port", new URL(WORKER).port, ...flags], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  after(async () => {
    worker.kill();
    await once(worker, "exit");
  });
  while (!(await fetch(WORKER).catch(() => null))?.ok) {
    assert.equal(worker.exitCode, null, "wrangler dev stopped");
    await sleep(500);
  }

  const browser = await chromium.launch({ channel: "chrome" });
  after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${WORKER}/ticket-router/#refund`);
  await page.getByRole("button", { name: "Send email" }).click();
  // Scraps gives links that look like buttons the button role.
  const trace = page.getByRole("button", { name: "Open the trace in Sentry" });
  const traceUrl = await trace.getAttribute("href", { timeout: 90_000 });
  const answer = await page.getByRole("status").textContent();
  assert.match(answer!, /^Charged twice: billing\. .*order 1042/);

  const [traceId] = model.getRecordedCalls()[0].headers["sentry-trace"].split("-");
  assert.equal(new URL(traceUrl!).pathname, `/explore/traces/trace/${traceId}/`);
});
