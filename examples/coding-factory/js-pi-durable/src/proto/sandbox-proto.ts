import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { Connection, RemoteExecutionEnv, type Transport, type TransportEvents } from "@earendil-works/pi-env";
import { DurableObject } from "cloudflare:workers";
import type { ProtoEnv } from "./proto-env.ts";

const PI_ENV = "/usr/local/bin/pi-env";
const decoder = new TextDecoder();

/**
 * One ticket sandbox: a Durable Object and its Container. pi-env's daemon runs in the container,
 * and its stdin and stdout are the byte stream pi-env's `Connection` speaks, so pi-durable's
 * `RemoteExecutionEnv` works on the container without SSH or an open port.
 */
export class SandboxProto extends DurableObject<ProtoEnv> {
  #container(): Container {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("SandboxProto has no container binding");
    }
    if (!container.running) {
      const image = container.images.SandboxImage;
      if (!image) {
        throw new Error(`No SandboxImage image; found ${Object.keys(container.images).join(", ")}`);
      }
      container.start({ image, entrypoint: ["sleep", "infinity"], enableInternet: false });
    }
    return container;
  }

  /** Relays one pi-env daemon session over a WebSocket, for the conformance suite run from outside. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const daemonToken = new URL(request.url).searchParams.get("daemonToken");
    if (!daemonToken || !/^[0-9a-f]+$/.test(daemonToken)) {
      return new Response("daemonToken must be hex", { status: 400 });
    }
    const process = await this.#container().exec([PI_ENV, "serve", "--token", daemonToken], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();
    // Binary frames arrive as Blobs by default on current compatibility dates.
    server.binaryType = "arraybuffer";
    const stdin = process.stdin!.getWriter();
    server.addEventListener("message", (event) => {
      const bytes =
        typeof event.data === "string" ? new TextEncoder().encode(event.data) : new Uint8Array(event.data);
      stdin.write(bytes).catch(() => server.close(1011, "stdin closed"));
    });
    server.addEventListener("close", () => {
      stdin.close().catch(() => undefined);
      process.kill();
    });
    const relay = async () => {
      await Promise.all([
        pump(process.stdout!, (chunk) => server.send(chunk)),
        pump(process.stderr!, (chunk) => server.send(decoder.decode(chunk))),
      ]);
      const code = await process.exitCode;
      server.close(1000, `pi-env exited with ${code}`);
    };
    this.ctx.waitUntil(relay().catch((error: unknown) => server.close(1011, String(error).slice(0, 120))));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Uses the sandbox as pi-durable's ExecutionEnv from inside this Durable Object. */
  async smoke(): Promise<{ wrote: string; exec: { exitCode: number; stdout: string } }> {
    const connection = new Connection({ transport: execTransport(this.#container()) });
    try {
      const env = new RemoteExecutionEnv({ connection, id: `sandbox:${this.ctx.id}`, cwd: "/workspace" });
      getOrThrow(await env.writeFile("smoke.txt", "written by the Sandbox Durable Object\n", BACKGROUND_CONTEXT));
      const wrote = getOrThrow(await env.readTextFile("smoke.txt", BACKGROUND_CONTEXT));
      let stdout = "";
      const result = getOrThrow(
        await env.exec(
          "uname -sm && git --version",
          { onOutput: (text) => (stdout += text) },
          BACKGROUND_CONTEXT,
        ),
      );
      return { wrote, exec: { exitCode: result.exitCode ?? -1, stdout } };
    } finally {
      connection.close();
    }
  }
}

/** A pi-env transport over `container.exec`: the daemon's stdin and stdout are the stream. */
export function execTransport(container: Container) {
  return async (daemonToken: string, events: TransportEvents): Promise<Transport> => {
    const process = await container.exec([PI_ENV, "serve", "--token", daemonToken], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdin = process.stdin!.getWriter();
    void Promise.all([
      pump(process.stdout!, (chunk) => events.data(chunk)),
      pump(process.stderr!, (chunk) => events.log(decoder.decode(chunk))),
    ])
      .then(() => process.exitCode)
      .then(
        (code) => events.end(`pi-env exited with ${code}`),
        (error: unknown) => events.end(String(error)),
      );
    return {
      write: (bytes) => {
        stdin.write(bytes).catch((error: unknown) => events.end(String(error)));
      },
      close: () => {
        stdin.close().catch(() => undefined);
        process.kill();
      },
    };
  };
}

async function pump(stream: ReadableStream, onChunk: (chunk: Uint8Array) => void): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    onChunk(value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer));
  }
}
