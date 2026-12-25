// PR 101 (d418019, 448e2c5). The scenario driver waited for Docker in a way that froze Node. The
// local Worker's connection dropped and the next request failed with ECONNRESET, right after the
// ticket had been fixed.
// Expected: while the sandbox starts and the fix is checked, Node keeps answering. A check that
// fails in Docker must still fail the scenario.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const app = path.join(path.resolve(process.argv[2] ?? "."), "examples/coding-factory/js-pi-durable");
const tmp = mkdtempSync(path.join(os.tmpdir(), "factory-docker-"));
const finish = (code: number, line: string): never => {
  rmSync(tmp, { recursive: true, force: true });
  console.log(line);
  process.exit(code);
};
if (!existsSync(path.join(app, "node_modules/miniflare"))) {
  finish(2, `CANNOT RUN: install the packages in ${app} first`);
}
process.on("uncaughtException", (error) => finish(2, `CANNOT RUN: ${error.stack}`));

// A stand-in for the docker command: a first image build and the tests are slow, the rest is quick.
mkdirSync(path.join(tmp, "bin"));
writeFileSync(
  path.join(tmp, "bin/docker"),
  `#!/bin/sh
case "$*" in
  build*) sleep 3; echo sha256:image ;;
  *"node --test"*) sleep 3; exit "\${FAKE_CHECK_EXIT:-0}" ;;
  *) echo ok ;;
esac
`
);
chmodSync(path.join(tmp, "bin/docker"), 0o755);
process.env.PATH = `${path.join(tmp, "bin")}${path.delimiter}${process.env.PATH}`;
delete process.env.FACTORY_SANDBOX_IMAGE;
process.chdir(app);

const { Docker } = await import(pathToFileURL(path.join(app, "scenarios/docker.ts")).href);
const sandbox = new Docker("http://127.0.0.1:9", false);
sandbox.pushes.push("a".repeat(40));

// The Worker now runs in this process's event loop; ask it something every 100 ms.
const server = http.createServer((_, response) => response.end("ok"));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as { port: number };
let last = performance.now();
let longest = 0;
let answered = 0;
const beat = () => {
  const now = performance.now();
  longest = Math.max(longest, now - last);
  last = now;
};
const timer = setInterval(() => {
  beat();
  http.get({ port, host: "127.0.0.1", agent: false }, (response) => {
    response.resume();
    answered += 1;
  });
}, 100);
await new Promise((resolve) => setTimeout(resolve, 300));
longest = 0;
last = performance.now();
sandbox.start();
await sandbox.checkFix();
await new Promise((resolve) => setTimeout(resolve, 150));
beat();
clearInterval(timer);
if (longest > 2000) {
  finish(1, `FAIL: Node was frozen for ${(longest / 1000).toFixed(1)} s during a 3 s Docker step, so the local Worker's connection drops`);
}
if (answered < 10) finish(1, `FAIL: only ${answered} requests were answered while Docker ran`);

process.env.FAKE_CHECK_EXIT = "1";
const rejected = await Promise.resolve()
  .then(() => sandbox.checkFix())
  .then(() => false, () => true);
if (!rejected) finish(1, "FAIL: a fix whose tests fail in Docker was accepted");
finish(0, "PASS: Node keeps answering while Docker starts and checks the fix");
