// Past failure: ac2b6cb. A live run forwards the app's data from the checker to the real Sentry project.
// The envelope's trace header kept the checker's own key ("public"), so Sentry answered 200 and then threw
// every span away. Expected: the forwarded envelope names the destination project's key and DSN everywhere,
// and the spans themselves arrive byte for byte.
// Run: node live-forward-uses-project-key.ts <checkoutRoot>
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(process.argv[2] ?? "");
const checker = path.join(root, "tools/checker");
const { LocalReceiver } = await import(pathToFileURL(path.join(checker, "src/receiver/server.ts")).href);

// A real @sentry/nextjs capture of two chat turns.
const envelopes: string[] = fs
  .readFileSync(path.join(checker, "test/fixtures/js-span-v2/two-turns/capture.ndjson"), "utf8")
  .trimEnd().split("\n").map((row) => JSON.parse(row).rawUtf8);
const sent = envelopes.filter((e) => JSON.parse(e.split("\n", 1)[0]).trace?.public_key);
if (sent.length === 0) throw new Error("The two-turns capture no longer has a trace header with a public key.");

const received: string[] = [];
const sentry = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    received.push((req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
});
await new Promise<void>((resolve) => sentry.listen(0, "127.0.0.1", resolve));
const key = "f00dfacef00dfacef00dfacef00dface";
const dsn = `http://${key}@127.0.0.1:${(sentry.address() as { port: number }).port}/999`;

const receiver = new LocalReceiver({ forwardDsn: dsn });
await receiver.start();
const problems: string[] = [];
try {
  const { projectId } = receiver.registerRun("live-forward");
  for (const envelope of sent) {
    await fetch(`${receiver.baseUrl}/api/${projectId}/envelope/`, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: envelope,
    });
  }
  await receiver.waitForIdle(100, 5000);
  if (received.length !== sent.length) problems.push(`${received.length} of ${sent.length} envelopes reached the project`);
  const bodies = new Set(sent.map((e) => e.slice(e.indexOf("\n"))));
  for (const envelope of received) {
    const header = JSON.parse(envelope.split("\n", 1)[0]);
    if (header.trace?.public_key !== key) {
      problems.push(`trace header names key "${header.trace?.public_key}", not the project's, so Sentry drops the spans`);
    }
    if (header.dsn !== undefined && header.dsn !== dsn) problems.push(`envelope header keeps DSN ${header.dsn}`);
    if (!bodies.has(envelope.slice(envelope.indexOf("\n")))) problems.push("the forwarded spans differ from what the app sent");
  }
} finally {
  await receiver.stop();
  sentry.closeAllConnections();
  sentry.close();
}
if (problems.length) {
  console.log(`FAIL live forwarding: ${[...new Set(problems)].join("; ")}`);
  process.exit(1);
}
console.log(`ok: ${received.length} forwarded envelope(s) carry the destination project's key`);
process.exit(0);
