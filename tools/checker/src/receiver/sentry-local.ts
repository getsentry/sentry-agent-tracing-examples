import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { appendCapture, emptyCapture, envelopeLine } from "./capture.ts";

const cli = join(import.meta.dirname, "../../node_modules/.bin/sentry");

// Local sessions require a non-zero port. Sharing the default could attach to a user's receiver.
async function freePort() {
  await using socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  return String((socket.address() as AddressInfo).port);
}

export async function startSentryLocal(label: string, capturePath?: string) {
  const home = await mkdtemp(join(tmpdir(), "checker-sentry-"));
  const controller = new AbortController();
  async function local(...args: string[]) {
    const { stdout } = await promisify(execFile)(cli, ["local", ...args, "--json"], {
      // Keep the pinned CLI's daemon, credentials and cache separate from other CLI versions.
      env: {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"),
        SENTRY_CLI_NO_TELEMETRY: "1",
        SENTRY_CLI_NO_UPDATE_CHECK: "1",
      },
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }

  async function stop() {
    controller.abort();
    try {
      await local("daemon", "stop");
    } finally {
      // The daemon can still be writing its Node code cache when the stop command returns.
      try {
        await rm(home, { recursive: true, force: true, maxRetries: 5 });
      } catch (error) {
        console.warn(`Could not remove Sentry Local cache at ${home}:`, error);
      }
    }
  }

  try {
    const session: { id: string; dsn: string; streamUrl: string; maxEnvelopes: number } =
      await local("session", "create", label, "--host", "127.0.0.1", "--port", await freePort());
    const capture = emptyCapture();
    if (capturePath) await writeFile(capturePath, "");
    // `sentry local envelope view` asks the daemon the same thing, but starts a CLI process for each envelope.
    const { host, port, token } = JSON.parse(await readFile(join(home, "config/sentry/local-control-plane.json"), "utf8"));
    const seen = new Set<string>();
    async function readEnvelope(id: string) {
      if (seen.has(id)) return;
      // The event summary omits parent IDs and fields checked by the privacy rules.
      const response = await fetch(`http://${host}:${port}/_local/v1/sessions/${session.id}/envelopes/${id}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`Reading envelope ${id} returned HTTP ${response.status}`);
      const { data } = await response.json();
      const line = envelopeLine(Buffer.from(data, "base64"), session.id);
      appendCapture(capture, line, capturePath);
      seen.add(id);
    }

    // Eve and Flue inspect intermediate results before the scenario can finish.
    const response = await fetch(session.streamUrl, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`Sentry Local stream returned HTTP ${response.status}`);
    const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream());
    let lastDelivery = 0;
    let reads = Promise.resolve();
    function streamFailed(error: Error) {
      if (!controller.signal.aborted) capture.failures.push(`Sentry Local stream failed: ${error.message}`);
    }
    const streaming = (async () => {
      for await (const { id } of events) {
        if (!id) continue;
        // A slow read must not hide later arrivals from the quiet-period timer.
        lastDelivery = Date.now();
        reads = reads.then(() => readEnvelope(id)).catch(streamFailed);
      }
    })().catch(streamFailed);

    return {
      dsn: session.dsn,
      baseUrl: new URL(session.streamUrl).origin,
      async finish() {
        // Closing immediately rejects late SDK deliveries with HTTP 410.
        const exited = Date.now();
        while (true) {
          const until = Math.min(exited + 15_000, Math.max(exited, lastDelivery) + 2_000);
          const remaining = until - Date.now();
          if (remaining <= 0) break;
          await delay(remaining);
        }
        await local("session", "close", session.id);
        await streaming;
        await reads;
        // Closing keeps the raw envelopes available. Reconcile any final deliveries with the stream.
        const { envelopes } = await local("envelope", "list", session.id);
        if (envelopes.length >= session.maxEnvelopes) throw new Error("Sentry Local reached its retention limit");
        for (const { id } of envelopes) await readEnvelope(id);
        return capture;
      },
      [Symbol.asyncDispose]: stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
