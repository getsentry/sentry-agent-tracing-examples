import { appendFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const scenario = process.argv[2];
const jobs = { run: ["A12", "B14"], "tool-failure": ["X99"], "scrub-probe": ["A12"], "provider-error": ["A12"] };
if (!Object.hasOwn(jobs, scenario)) throw Error("Choose run, tool-failure, provider-error or scrub-probe");
const { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint, OTEL_EXPORTER_OTLP_TRACES_HEADERS: auth } = process.env;
if (!endpoint || !auth?.startsWith("x-sentry-auth=")) throw Error("Set the OTLP traces endpoint and x-sentry-auth header");
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const address = "127.0.0.1:" + socket.address().port;
await socket[Symbol.asyncDispose]();
const args = ["--config=collector.yaml"];
if (scenario === "scrub-probe") args.push("--set=service::pipelines::traces::processors=[transform]");
const collector = spawn("otelcol-contrib", args, {
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    PATH: process.env.PATH,
    COLLECTOR_ADDRESS: address,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint,
    SENTRY_AUTH_HEADER: auth.slice("x-sentry-auth=".length),
  },
});
await once(collector, "spawn");
const closed = once(collector, "close");
const local = "http://" + address + "/v1/traces";
try {
  const deadline = Date.now() + 15000;
  while (!await fetch(local).catch(() => false)) {
    if (collector.exitCode !== null || Date.now() > deadline) throw Error("Collector failed to start");
    await delay(100);
  }
  const worker = spawn("./target/debug/rust-rig", jobs[scenario], {
    stdio: "inherit",
    env: {
      ...process.env,
      LOCAL_REDACTION: "1",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: local,
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: "",
    },
  });
  const [status] = await once(worker, "close");
  if (scenario === "provider-error") {
    if (status !== 2) throw Error("Expected a model provider failure");
    if (process.env.CHECKER_EVIDENCE_FILE) {
      appendFileSync(process.env.CHECKER_EVIDENCE_FILE, '{"kind":"error"}\n');
    }
  } else if (status !== 0) {
    throw Error("Warehouse job failed");
  }
} finally {
  collector.kill();
  if ((await closed)[0] !== 0) throw Error("Collector exited unsuccessfully");
}
