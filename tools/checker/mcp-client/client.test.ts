import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import test from "node:test";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { EmulateHarness } from "../src/emulate/server.ts";
import { buildSpanTree, findAncestors, isErrorStatus, isModelCallSpan, isToolSpan, spanKey } from "../src/evaluator/tree.ts";
import { startSentryLocal } from "../src/receiver/sentry-local.ts";

function orderServer() {
  const server = new McpServer({ name: "orders", version: "1.0.0" });
  server.registerTool("getOrder", { inputSchema: { orderId: z.string() } }, ({ orderId }) =>
    orderId === "1042"
      ? { content: [{ type: "text", text: "Tracking ID PKG-42" }] }
      : { isError: true, content: [{ type: "text", text: "Unknown order" }] },
  );
  server.registerTool("trackPackage", { inputSchema: { trackingId: z.string() } }, ({ trackingId }) => ({
    content: [{ type: "text", text: `${trackingId} reached Toronto` }],
  }));
  return server;
}

for (const scenario of ["call-tools", "tool-failure"]) {
  test(`${scenario} propagates the client's trace to every MCP request for a tool`, async (t) => {
    await using receiver = await startSentryLocal(scenario);
    const model = new EmulateHarness({ services: ["ai"] });
    await model.start();
    t.after(() => model.close());
    const failure = scenario === "tool-failure";
    const calls = [
      { name: "getOrder", arguments: { orderId: failure ? "0000" : "1042" } },
      ...(failure ? [] : [{ name: "trackPackage", arguments: { trackingId: "PKG-42" } }]),
    ];
    await model.loadScenarioRules({
      rules: [
        ...calls.map((call) => ({
          id: call.name,
          times: 1,
          match: { model: "*" },
          reply: [{ type: "tool_call", ...call }],
        })),
        { id: "answer", times: 1, match: { hasToolResult: true }, reply: [{ type: "text", text: failure ? "Order not found" : "Reached Toronto" }] },
      ],
    });

    const requests: { name: string; trace: string }[] = [];
    const http = createServer(async (req, res) => {
      if (req.method !== "POST") return res.writeHead(405).end();
      const message = (await json(req)) as { method: string; params: { name: string } };
      if (message.method === "tools/call") {
        requests.push({ name: message.params.name, trace: String(req.headers["sentry-trace"]) });
      }
      const server = orderServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.once("close", () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(req, res, message);
    }).listen(0, "127.0.0.1");
    await once(http, "listening");
    t.after(() => http[Symbol.asyncDispose]());
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    await promisify(execFile)(process.execPath, ["--import", "./instrument.mjs", "client.ts", scenario, url], {
      cwd: import.meta.dirname,
      env: {
        MODEL_BASE_URL: model.modelBaseUrl,
        OPENROUTER_API_KEY: "emulated",
        SENTRY_DSN: receiver.dsn,
      },
      timeout: 30_000,
    });

    assert.deepEqual(requests.map((r) => r.name), calls.map((call) => call.name));
    const turns = model.getRecordedCalls();
    assert.equal(turns.length, calls.length + 1);
    assert.ok(turns.every((turn) => !turn.headers["sentry-trace"]));
    assert.match(turns.at(-1)!.rawBody, failure ? /Unknown order/ : /PKG-42 reached Toronto/);
    const { spans, events, logs, failures } = await receiver.finish();
    assert.deepEqual(failures, []);
    const tree = buildSpanTree(spans, events, logs);
    const root = tree.spans.find((span) => span.op === "cli");
    assert.ok(root);
    assert.equal(tree.spans.filter(isModelCallSpan).length, turns.length);
    const conversations = new Set(tree.spans.filter(isModelCallSpan).map((s) => s.data["gen_ai.conversation.id"]));
    assert.equal(conversations.size, 1);
    assert.ok([...conversations][0]);
    for (const { name, trace } of requests) {
      const [traceId, parentId] = trace.split("-");
      assert.equal(traceId, root.trace_id);
      const parent = tree.byKey.get(spanKey(traceId, parentId));
      assert.ok(parent);
      const chain = [parent, ...findAncestors(parent, tree.byKey)];
      assert.ok(chain.includes(root));
      const tool = chain.find(isToolSpan);
      assert.ok(tool);
      assert.equal(tool.data["gen_ai.tool.name"], name);
      assert.equal(isErrorStatus(tool), failure);
      if (failure) assert.equal(tool.data["error.type"], "tool_error");
    }
  });
}
