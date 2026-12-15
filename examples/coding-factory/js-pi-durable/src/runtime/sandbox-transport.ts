import type { Transport, TransportEvents } from "@earendil-works/pi-env";

import type { SandboxObject } from "./sandbox-object.ts";

/**
 * A pi-env transport from an agent object to the ticket's Sandbox object: a WebSocket the
 * Sandbox relays to pi-env's daemon. Binary frames are the daemon's stdout, text its stderr.
 */
export function sandboxTransport(sandbox: DurableObjectStub<SandboxObject>) {
  return async (
    daemonToken: string,
    events: TransportEvents
  ): Promise<Transport> => {
    const response = await sandbox.fetch(
      `https://sandbox/daemon?daemonToken=${daemonToken}`,
      {
        headers: { upgrade: "websocket" },
      }
    );
    const socket = response.webSocket;
    if (!socket) {
      throw new Error(
        `The sandbox refused the daemon socket: HTTP ${response.status} ${await response.text()}`
      );
    }
    socket.accept();
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        events.log(event.data);
      } else {
        events.data(new Uint8Array(event.data as ArrayBuffer));
      }
    });
    socket.addEventListener("close", (event) =>
      events.end(`sandbox socket closed (${event.code}) ${event.reason}`)
    );
    socket.addEventListener("error", () => events.end("sandbox socket error"));
    return {
      write: (bytes) => socket.send(bytes),
      close: () => socket.close(1000, "done"),
    };
  };
}
