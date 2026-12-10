import type { Transport, TransportEvents } from "@earendil-works/pi-env";
import WebSocket from "ws";

export interface WebSocketTransportOptions {
  /** The deployed Worker's origin, such as `https://factory-pr-38.example.workers.dev`. */
  readonly url: string;
  /** Bearer token for the prototype routes (`PROTO_TOKEN`). */
  readonly token: string;
  /** Name of the Sandbox Durable Object, one container each. */
  readonly sandbox: string;
}

/**
 * A pi-env transport that reaches the daemon through the Worker: the Sandbox Durable Object runs
 * `pi-env serve --token <token>` in its container and relays its stdin and stdout over this socket.
 */
export function webSocketTransport(options: WebSocketTransportOptions) {
  return (daemonToken: string, events: TransportEvents): Promise<Transport> =>
    new Promise((resolve, reject) => {
      const endpoint = new URL("/api/proto/p2/daemon", options.url);
      endpoint.searchParams.set("sandbox", options.sandbox);
      endpoint.searchParams.set("daemonToken", daemonToken);
      endpoint.protocol = endpoint.protocol === "http:" ? "ws:" : "wss:";
      const socket = new WebSocket(endpoint.href, {
        headers: { authorization: `Bearer ${options.token}` },
      });
      socket.binaryType = "nodebuffer";
      let opened = false;
      socket.on("open", () => {
        opened = true;
        resolve({
          write: (bytes) => socket.send(bytes),
          close: () => socket.close(),
        });
      });
      socket.on("message", (data, isBinary) => {
        const bytes = data as Buffer;
        if (isBinary) {
          events.data(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        } else {
          events.log(bytes.toString("utf8"));
        }
      });
      socket.on("close", (code, reason) => events.end(`socket closed (${code}) ${reason.toString()}`));
      socket.on("error", (error) => {
        if (opened) {
          events.end(error.message);
        } else {
          reject(error);
        }
      });
    });
}
