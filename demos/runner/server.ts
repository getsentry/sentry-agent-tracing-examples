/** Runs the examples inside their container. Each run uses the example's own command from its example.yaml. */

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";

import { EmulateHarness } from "../../tools/checker/src/emulate/server.ts";
import { isAiSpan } from "../../tools/checker/src/evaluator/tree.ts";
import { loadEmulateSeeds, loadExampleManifest, resolveCellDir } from "../../tools/checker/src/manifest.ts";
import { LocalReceiver } from "../../tools/checker/src/receiver/server.ts";
import type { RunResult } from "./result.ts";

const TIME_LIMIT_SECONDS = 180;
/** What the Python and PHP web servers print about each request. */
const SERVER_LOG = /^(INFO: |\[\w{3} \w{3} .+? \d{4}\] ).*\n?/gm;

/** Runs a command, and stops it with everything it started when it takes too long. */
function runCommand(command: string, cwd: string, env: NodeJS.ProcessEnv) {
  const args = ["--kill-after=5", String(TIME_LIMIT_SECONDS), "sh", "-c", command];
  return new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    execFile("timeout", args, { cwd, env, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout, stderr }),
    );
  });
}

async function runExample(id: string, scenario: string): Promise<RunResult> {
  const directory = resolveCellDir(id);
  const example = loadExampleManifest(directory);
  const { run } = example.scenarios[scenario];

  // Passes everything the app sends on to Sentry, and reads the trace IDs on the way.
  const sentry = new LocalReceiver({ forwardDsn: process.env.SENTRY_DSN });
  // Slack and GitHub are local copies, so a run never posts where a person reads.
  const services = example.emulate.filter((name) => name !== "ai");
  const fakes = new EmulateHarness({ services, emulateModel: false, ...loadEmulateSeeds(directory) });
  await sentry.start();
  await fakes.start();
  try {
    await fakes.resetForScenario();
    const captureFile = join(mkdtempSync(join(tmpdir(), "run-")), "capture.ndjson");
    const receiver = sentry.registerRun(scenario, captureFile);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SENTRY_DSN: receiver.dsn,
      SENTRY_LARAVEL_DSN: receiver.dsn,
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: receiver.otlpEndpoint,
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: receiver.otlpHeaders,
      CHECKER_CAPTURE_FILE: captureFile,
      SLACK_API_BASE_URL: fakes.slackBaseUrl,
      GITHUB_API_URL: fakes.githubBaseUrl,
    };
    for (const { env: name, url } of Object.values(example.upstreams)) env[name] = process.env.MODEL_BASE_URL ?? url;
    if (example.row === "rag") {
      execFileSync("sh", ["-c", "pg_ctlcluster 17 main status || pg_ctlcluster 17 main start"]);
      env.DATABASE_URL = "postgresql://postgres@127.0.0.1:5432/postgres";
    }

    const { ok, stdout, stderr } = await runCommand(run, directory, env);
    const { spans, forwardingErrors } = await receiver.finish();
    if (!ok) console.error(`${id} ${scenario} failed\n${stdout}\n${stderr}`);
    for (const error of forwardingErrors) console.error(error);

    const agentSpans = forwardingErrors.length > 0 ? [] : spans.filter(isAiSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
    const traceIds = [...new Set(agentSpans.map((span) => span.trace_id))];
    return { ok, output: stdout.replace(SERVER_LOG, "").trim(), traceIds };
  } finally {
    await Promise.all([sentry.stop(), fakes.close()]);
  }
}

// One run at a time, because an example's runs share its files.
let lastRun: Promise<unknown> = Promise.resolve();

createServer(async (request, response) => {
  // Without text in this answer, Cloudflare drops the connection and the request that follows.
  if (request.url === "/health") return response.end("ok");
  try {
    const { example, scenario } = (await json(request)) as { example: string; scenario: string };
    const run = lastRun.then(() => runExample(example, scenario));
    lastRun = run.catch(() => {});
    response.end(JSON.stringify(await run));
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
}).listen(3000, "0.0.0.0");
