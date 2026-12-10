// Prototype P2: runs pi-durable's ExecutionEnv conformance suite against the
// ticket sandbox. The environment is pi-env's daemon inside the sandbox image,
// reached through the Sandbox Durable Object's exec stdio (P2_TARGET=worker) or
// through `docker exec` on a local copy of the same image (P2_TARGET=docker).
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { registerEnvConformance } from "@earendil-works/pi-durable/testing";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { afterAll, describe, expect, it } from "vitest";
import { webSocketTransport } from "./p2-websocket-transport.ts";

const target = process.env.P2_TARGET ?? "worker";

function openConnection(): Connection {
  if (target === "docker") {
    const container = process.env.P2_DOCKER_CONTAINER ?? "factory-sandbox-p2";
    return new Connection({ command: ["docker", "exec", "-i", container, "pi-env"] });
  }
  const url = process.env.P2_WORKER_URL;
  const token = process.env.PROTO_TOKEN;
  if (!url || !token) {
    throw new Error("P2_WORKER_URL and PROTO_TOKEN are required when P2_TARGET=worker");
  }
  const sandbox = process.env.P2_SANDBOX ?? `p2-${Date.now()}`;
  return new Connection({ transport: webSocketTransport({ url, token, sandbox }) });
}

const connection = openConnection();
let caseNumber = 0;

afterAll(() => connection.close());

registerEnvConformance(
  { describe, expect, it },
  `pi-env daemon in the ticket sandbox (${target})`,
  async (use) => {
    caseNumber += 1;
    const cwd = `/workspace/conformance-${process.pid}-${caseNumber}`;
    const root = new RemoteExecutionEnv({ connection, id: `sandbox:${target}`, cwd: "/workspace" });
    getOrThrow(await root.createDir(cwd, { recursive: true }, BACKGROUND_CONTEXT));
    try {
      await use(new RemoteExecutionEnv({ connection, id: `sandbox:${target}`, cwd }));
    } finally {
      await root.remove(cwd, { recursive: true, force: true }, BACKGROUND_CONTEXT);
    }
  },
  { listFiles: true },
);
