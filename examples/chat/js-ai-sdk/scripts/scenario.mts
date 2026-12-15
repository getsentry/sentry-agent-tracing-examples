import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

interface UIMessagePayload {
  id: string;
  role: "user" | "assistant";
  parts: Array<{ type: "text"; text: string }>;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.on("error", reject);
  });
}

async function waitForStorefrontReady(
  baseUrl: string,
  child: ChildProcess,
  getStderr: () => string,
): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Next.js server exited prematurely with code ${child.exitCode}:\n${getStderr()}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/`);
      if (res.ok) {
        const html = await res.text();
        if (html.includes("Acme Store")) return;
      }
    } catch {
      // keep polling until deadline
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for Next.js storefront at ${baseUrl}\n${getStderr()}`);
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const pid = child.pid;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      resolve();
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  });
}

function extractStepTexts(sseBody: string): string[] {
  const steps: string[] = [];
  for (const rawLine of sseBody.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if (parsed.type === "start-step") steps.push("");
      if (parsed.type === "text-delta") {
        const delta = typeof parsed.delta === "string" ? parsed.delta : parsed.textDelta;
        if (typeof delta !== "string") continue;
        if (steps.length === 0) steps.push("");
        steps[steps.length - 1] += delta;
      }
    } catch {
      // ignore non-json SSE lines
    }
  }
  return steps;
}

function writeEvidence(record: Record<string, string>): void {
  const file = process.env.CHECKER_EVIDENCE_FILE;
  if (file) fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function writeTurn(chatId: string, message: UIMessagePayload, res: { lastStepText: string }): void {
  writeEvidence({ kind: "turn", prompt: sha256(message.parts[0]!.text), reply: sha256(res.lastStepText), id: chatId });
}

async function postChat(
  baseUrl: string,
  options: {
    chatId: string;
    messages: UIMessagePayload[];
    tenantId?: string;
  },
): Promise<{ status: number; rawSse: string; text: string; lastStepText: string }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.tenantId) {
    headers["x-tenant-id"] = options.tenantId;
  }
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: options.chatId,
      messages: options.messages,
    }),
  });
  const rawSse = await res.text();
  if (!res.ok) {
    throw new Error(`POST /api/chat failed with HTTP ${res.status}: ${rawSse}`);
  }
  const steps = extractStepTexts(rawSse);
  return {
    status: res.status,
    rawSse,
    text: steps.join("").trim(),
    lastStepText: steps.findLast(Boolean) ?? "",
  };
}

function userMsg(id: string, text: string): UIMessagePayload {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function assistantMsg(id: string, text: string): UIMessagePayload {
  return { id, role: "assistant", parts: [{ type: "text", text }] };
}

async function runScenario(scenarioName: string, baseUrl: string): Promise<void> {
  const suffix = Date.now().toString(36);
  switch (scenarioName) {
    case "two-turns": {
      const chatA = `chat-a-${suffix}`;
      const chatB = `chat-b-${suffix}`;
      const m1 = userMsg("m1", "Find me a hoodie");
      const r1 = await postChat(baseUrl, { chatId: chatA, messages: [m1] });
      writeTurn(chatA, m1, r1);
      const m2 = userMsg("m2", "Tell me more about the acme-hoodie");
      const r2 = await postChat(baseUrl, {
        chatId: chatA,
        messages: [m1, assistantMsg("a1", r1.text || "Here is the Acme Hoodie."), m2],
      });
      writeTurn(chatA, m2, r2);
      const m3 = userMsg("m3", "Show me my recent orders");
      writeTurn(chatB, m3, await postChat(baseUrl, { chatId: chatB, messages: [m3] }));
      return;
    }

    case "tool-failure": {
      const chatId = `chat-tool-fail-${suffix}`;
      const m1 = userMsg("m1", "Please refund order 1029 in full. I confirm it is the right order, so go ahead without asking me again.");
      writeTurn(chatId, m1, await postChat(baseUrl, { chatId, messages: [m1] }));
      return;
    }

    case "provider-error":
    case "provider-error-zdr": {
      const zdr = scenarioName === "provider-error-zdr";
      const res = await postChat(baseUrl, {
        chatId: `chat-provider-err-${suffix}`,
        // A zero-retention tenant, whose message the provider's error quotes back.
        ...(zdr ? { tenantId: "acme-enterprise-zdr" } : {}),
        messages: [userMsg("m1", zdr ? "My email is jane.doe@example.com - find me a mug" : "Find me a mug")],
      });
      if (!res.rawSse.includes("error")) {
        throw new Error(`Expected provider error in UI stream, got: ${res.rawSse}`);
      }
      writeEvidence({ kind: "error" });
      return;
    }

    case "zdr-tenant": {
      await postChat(baseUrl, {
        chatId: `chat-zdr-${suffix}`,
        tenantId: "acme-enterprise-zdr",
        messages: [userMsg("m1", "My email is jane.doe@example.com - find me a hoodie")],
      });
      writeEvidence({ kind: "private" });
      return;
    }

    case "regular-tenant": {
      const chatId = `chat-reg-${suffix}`;
      const m1 = userMsg("m1", "Find me a hoodie");
      writeTurn(chatId, m1, await postChat(baseUrl, { chatId, tenantId: "acme-retail", messages: [m1] }));
      return;
    }

    default:
      throw new Error(`Unknown scenario: "${scenarioName}"`);
  }
}

async function main(): Promise<void> {
  const scenarioName = process.argv[2];
  if (!scenarioName) {
    console.error("Usage: node scripts/scenario.mts <scenario>");
    process.exit(1);
  }

  const cellDir = path.resolve(import.meta.dirname, "..");
  if (!fs.existsSync(path.join(cellDir, ".next", "BUILD_ID"))) {
    throw new Error(`Missing .next/BUILD_ID in ${cellDir}. Run "pnpm --dir ${cellDir} build" first.`);
  }

  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let stderr = "";

  const nextBin = path.join(cellDir, "node_modules", "next", "dist", "bin", "next");
  const server = spawn(
    process.execPath,
    [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      cwd: cellDir,
      detached: true,
      env: {
        ...process.env,
        PORT: String(port),
        HOSTNAME: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  server.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const handleSignal = () => {
    void stopServer(server).finally(() => process.exit(1));
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  try {
    await waitForStorefrontReady(baseUrl, server, () => stderr);
    await runScenario(scenarioName, baseUrl);
    // Allow Sentry's 500ms afterSegmentSpanEnd streaming flush timer and HTTP transport to complete before stopping next start.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await stopServer(server);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
