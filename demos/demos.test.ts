/** Uses each demo in Chrome, through the Worker and the demo's container. The model's replies are scripted. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

import { type Browser, chromium } from "playwright-core";

import { EmulateHarness } from "../tools/checker/src/emulate/server.ts";
import { parse } from "../tools/checker/node_modules/yaml/dist/index.js";

const WORKER = "http://127.0.0.1:48787";
const scripts = (example: string) => parse(readFileSync(`../examples/${example}/emulate.yaml`, "utf8"));

const model = new EmulateHarness({ services: ["ai"] });
const received: Buffer[] = [];
let browser: Browser;

const cleanup: (() => unknown)[] = [];
after(async () => {
  for (const undo of cleanup.reverse()) await undo();
});

before(
  async () => {
    await model.start();
    cleanup.push(() => model.close());
    await model.loadScenarioRules({
      rules: [
        ...scripts("classifier/js-ai-sdk-decide").route.rules,
        ...scripts("chat/js-ai-sdk")["two-turns"].rules,
      ],
    });

    // The scripted model answers only on localhost, which the containers can't reach.
    const { host } = new URL(model.modelBaseUrl);
    const door = createServer((req, res) => {
      const forward = request(model.modelBaseUrl + req.url, { method: req.method, headers: { ...req.headers, host } });
      forward.on("response", (reply) => reply.pipe(res.writeHead(reply.statusCode!, reply.headers)));
      req.pipe(forward);
    }).listen(0, "0.0.0.0");
    await once(door, "listening");
    cleanup.push(() => door.close());

    // Stands in for Sentry.
    const sentry = createServer(async (req, res) => {
      const body = await buffer(req);
      received.push(req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body);
      res.end("{}");
    }).listen(0, "0.0.0.0");
    await once(sentry, "listening");
    cleanup.push(() => sentry.close());

    const dsn = `http://public@host.docker.internal:${(sentry.address() as AddressInfo).port}/1`;
    const vars = {
      OPENROUTER_API_KEY: "scripted",
      SENTRY_DSN: dsn,
      STOREFRONT_SENTRY_DSN: dsn,
      MODEL_BASE_URL: `http://host.docker.internal:${(door.address() as AddressInfo).port}`,
    };
    const flags = Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
    // Otherwise test messages count toward the daily limit of `pnpm dev`.
    const state = mkdtempSync(join(tmpdir(), "agent-demos-"));
    cleanup.push(() => rmSync(state, { recursive: true, force: true }));
    const worker = spawn(
      "node_modules/.bin/wrangler",
      ["dev", "--port", new URL(WORKER).port, "--persist-to", state, ...flags],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
    cleanup.push(async () => {
      worker.kill();
      await once(worker, "exit");
    });
    while (!(await fetch(WORKER).catch(() => null))?.ok) {
      assert.equal(worker.exitCode, null, "wrangler dev stopped");
      await sleep(500);
    }

    browser = await chromium.launch({ channel: "chrome" });
    cleanup.push(() => browser.close());
  },
  // The first build of the image with every example takes about 15 minutes.
  { timeout: 1_800_000 },
);

test("an email gets a reply and a link to its own trace", { timeout: 240_000 }, async () => {
  // Someone opens the store first. Both demos share one Worker, and the store reports only errors.
  assert.ok((await fetch(`${WORKER}/storefront/robots.txt`)).ok);
  const page = await browser.newPage();
  await page.goto(`${WORKER}/ticket-router/#refund`);
  await page.getByRole("button", { name: "Send email" }).click();
  // Scraps gives links that look like buttons the button role.
  const trace = page.getByRole("button", { name: "Open the trace in Sentry" });
  const traceUrl = await trace.getAttribute("href", { timeout: 90_000 });
  const answer = await page.getByRole("article").innerText();
  assert.match(answer, /Team\s+billing\s+Reply\s.*order 1042/);

  const [traceId] = model.getRecordedCalls()[0].headers["sentry-trace"].split("-");
  assert.equal(new URL(traceUrl!).pathname, `/explore/traces/trace/${traceId}/`);
});

test("the storefront's assistant finds a product and links to the chat in Sentry", { timeout: 120_000 }, async () => {
  const page = await browser.newPage();
  // The browser sends its events through the store. Keep them out of the real project.
  await page.route("**", (route) =>
    route.request().headers()["content-type"]?.includes("sentry-envelope") ? route.abort() : route.fallback(),
  );
  await page.goto(`${WORKER}/`);
  await page.getByRole("link", { name: "Next.js and AI SDK" }).click();
  await page.getByRole("button", { name: "Open the store" }).click();
  const ask = page.getByRole("button", { name: "Ask the assistant" });
  await ask.waitFor({ timeout: 90_000 });
  // The button is visible before the page's code has loaded.
  await page.waitForLoadState("networkidle");
  await ask.click();
  await page.getByRole("button", { name: "Find me a hoodie" }).click();
  await page.getByText("Here is the Acme Hoodie from our storefront catalog.").waitFor();

  const chat = await page.getByRole("link", { name: "Open this chat in Sentry" }).getAttribute("href");
  assert.match(chat!, /\/explore\/conversations\/\w+\/$/);

  // The product card's link and image live under /storefront too.
  await page.getByRole("dialog").getByRole("link", { name: /Acme Hoodie/ }).click();
  await page.waitForURL(`${WORKER}/storefront/product/acme-hoodie`);
  const image = page.getByRole("img", { name: "Acme Hoodie" }).first();
  await image.waitFor();
  assert.ok(await image.evaluate((img: any) => img.decode().then(() => img.naturalWidth > 0)));
});

test("examples in other languages run from the list and link to their traces", { timeout: 240_000 }, async () => {
  const page = await browser.newPage();
  await page.goto(`${WORKER}/`);
  // The first one needs PostgreSQL in its container, and the second an OpenTelemetry Collector.
  const runs = [
    { example: "rag/python-langchain", scenario: "answer", name: "Python and LangChain", run: "Ask about a repaired bike", answer: "17 days", traces: 1 },
    { example: "background/rust-rig", scenario: "run", name: "Rust and Rig", run: "Find two items", answer: "B14: Bay 1", traces: 2 },
  ];
  for (const { example, scenario, name, run, answer, traces } of runs) {
    await model.resetForScenario();
    await model.loadScenarioRules({ rules: scripts(example)[scenario].rules });
    await page.getByRole("link", { name }).click();
    await page.getByRole("button", { name: `Run: ${run}` }).click();
    await page.locator("pre").getByText(answer).waitFor({ timeout: 90_000 });
    const links = await page.locator('a[href*="/explore/traces/trace/"]').evaluateAll((all: any[]) => all.map((a) => a.href));
    assert.equal(links.length, traces);
    for (const link of links) {
      const traceId = new URL(link).pathname.split("/").at(-2)!;
      // Rust sends OpenTelemetry, which holds the ID as bytes.
      assert.ok(received.some((body) => body.includes(traceId) || body.includes(traceId, 0, "hex")), `Sentry never got ${traceId}`);
    }
  }
});
