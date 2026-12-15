import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as Sentry from "@sentry/node"; // sentry-manual: flush-on-exit
import { z } from "zod";

function orderServer() {
  const server = new McpServer({ name: "orders", version: "1.0.0" });
  const inputSchema = { lookupKey: z.string() };
  function lookup({ lookupKey }: { lookupKey: string }, text: string) {
    return lookupKey === "demo-known-7R4"
      ? { content: [{ type: "text" as const, text }] }
      : { isError: true, content: [{ type: "text" as const, text: "Order not found" }] };
  }
  server.registerTool("getOrder", { inputSchema }, (args) => lookup(args, "Shipped"));
  server.registerTool("trackPackage", { inputSchema }, (args) => lookup(args, "Toronto sorting centre"));
  return server;
}

const scenario = process.argv[2];
if (!["call-tools", "tool-failure"].includes(scenario)) throw new Error("Choose call-tools or tool-failure");

const http = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/mcp") return res.writeHead(405).end();
  const server = orderServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res);
}).listen(0, "127.0.0.1");
await once(http, "listening");
try {
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "./instrument.mjs", "client.ts", scenario], {
    env: { ...process.env, MCP_URL: url },
  });
  console.log(stdout.trim());
} finally {
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await Sentry.close(5000); // sentry-manual: flush-on-exit
}
