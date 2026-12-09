import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { parseEnvelopeBuffer } from "./envelope-parser.ts";
import { parseOtlpPayload } from "./otlp-parser.ts";
import type { CaptureLine, ScenarioCapture } from "./types.ts";

export interface ParsedDsn {
  protocol: string;
  publicKey: string;
  host: string;
  port?: string;
  basePath: string;
  projectId: string;
  envelopeUrl: string;
  otlpTracesUrl: string;
}

export function parseSentryDsn(dsn: string): ParsedDsn {
  const url = new URL(dsn);
  const publicKey = url.username;
  if (!publicKey) {
    throw new Error(`Invalid Sentry DSN (missing public key): ${dsn}`);
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const projectId = segments.pop();
  if (!projectId) {
    throw new Error(`Invalid Sentry DSN (missing project id): ${dsn}`);
  }
  const basePath = segments.length > 0 ? `/${segments.join("/")}` : "";
  const origin = `${url.protocol}//${url.host}${basePath}`;
  return {
    protocol: url.protocol,
    publicKey,
    host: url.hostname,
    ...(url.port ? { port: url.port } : {}),
    basePath,
    projectId,
    envelopeUrl: `${origin}/api/${projectId}/envelope/`,
    otlpTracesUrl: `${origin}/api/${projectId}/integration/otlp/v1/traces`,
  };
}

function decompressBody(raw: Buffer, encoding?: string): Buffer {
  const enc = (encoding ?? "").toLowerCase().trim();
  if (!enc || enc === "identity") return raw;
  if (enc === "gzip") return zlib.gunzipSync(raw);
  if (enc === "br") return zlib.brotliDecompressSync(raw);
  if (enc === "deflate") return zlib.inflateSync(raw);
  return raw;
}

function rewriteAuthHeader(headerValue: string | undefined, publicKey: string): string | undefined {
  if (!headerValue) {
    return `Sentry sentry_version=7, sentry_key=${publicKey}`;
  }
  if (/sentry_key=[^,\s]+/.test(headerValue)) {
    return headerValue.replace(/sentry_key=[^,\s]+/, `sentry_key=${publicKey}`);
  }
  return `${headerValue}, sentry_key=${publicKey}`;
}

function rewriteEnvelopeHeaderDsn(decompressed: Buffer, targetDsn: string): Buffer {
  const nlIndex = decompressed.indexOf(0x0a);
  const firstLine = (nlIndex === -1 ? decompressed : decompressed.subarray(0, nlIndex)).toString("utf8");
  try {
    const parsed = JSON.parse(firstLine) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      let changed = false;
      if ("dsn" in parsed) {
        parsed.dsn = targetDsn;
        changed = true;
      }
      // Relay drops spans as missing_dsc when the trace header's public_key isn't a key of the target project.
      const trace = parsed.trace;
      if (trace && typeof trace === "object" && "public_key" in trace) {
        (trace as Record<string, unknown>).public_key = parseSentryDsn(targetDsn).publicKey;
        changed = true;
      }
      if (!changed) return decompressed;
      const rewrittenLine = Buffer.from(JSON.stringify(parsed), "utf8");
      if (nlIndex === -1) return rewrittenLine;
      return Buffer.concat([rewrittenLine, decompressed.subarray(nlIndex)]);
    }
  } catch {
    // leave unchanged
  }
  return decompressed;
}

function readRequestBuffer(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function matchEnvelopeProject(pathname: string): string | undefined {
  const apiMatch = /^\/api\/([^/]+)\/envelope\/?$/.exec(pathname);
  if (apiMatch) return apiMatch[1];
  const rootMatch = /^\/([^/]+)\/envelope\/?$/.exec(pathname);
  if (rootMatch) return rootMatch[1];
  return undefined;
}

function matchOtlpProject(pathname: string): string | undefined {
  const match = /^\/api\/([^/]+)\/integration\/otlp\/v1\/traces\/?$/.exec(pathname);
  return match ? match[1] : undefined;
}

export class LocalReceiver {
  private server: http.Server | null = null;
  private port = 0;
  private readonly host = "127.0.0.1";
  private readonly captures = new Map<string, ScenarioCapture>();
  private readonly captureFiles = new Map<string, string>();
  private readonly projectToRunId = new Map<string, string>();
  private forwardDsn: ParsedDsn | undefined;
  private forwardDsnRaw: string | undefined;
  private readonly pendingForwards = new Map<
    Promise<void>,
    { runId: string | undefined; controller: AbortController }
  >();
  private lastActivityAt = 0;
  private runCounter = 0;

  constructor(options: { forwardDsn?: string } = {}) {
    if (options.forwardDsn) {
      this.forwardDsnRaw = options.forwardDsn;
      this.forwardDsn = parseSentryDsn(options.forwardDsn);
    }
  }

  get baseUrl(): string {
    return `http://${this.host}:${this.port}`;
  }

  get actualPort(): number {
    return this.port;
  }

  registerRun(runId: string, captureFilePath?: string): { projectId: string; dsn: string; otlpEndpoint: string } {
    this.runCounter++;
    const projectId = String(1000 + this.runCounter);
    this.projectToRunId.set(projectId, runId);
    this.captures.set(runId, {
      spans: [],
      events: [],
      logs: [],
      checkIns: [],
      rawTexts: [],
      failures: [],
      forwardingErrors: [],
    });
    if (captureFilePath) {
      fs.mkdirSync(path.dirname(captureFilePath), { recursive: true });
      fs.writeFileSync(captureFilePath, "", "utf8");
      this.captureFiles.set(runId, captureFilePath);
    }
    return {
      projectId,
      dsn: `http://public@${this.host}:${this.port}/${projectId}`,
      otlpEndpoint: `http://${this.host}:${this.port}/api/${projectId}/integration/otlp/v1/traces`,
    };
  }

  otlpHeaders(): string {
    return "x-sentry-auth=sentry sentry_key=public";
  }

  getCapture(runId: string): ScenarioCapture {
    return (
      this.captures.get(runId) ?? {
        spans: [],
        events: [],
        logs: [],
        checkIns: [],
        rawTexts: [],
        failures: [],
        forwardingErrors: [],
      }
    );
  }

  async waitForIdle(quietMs = 2000, maxWaitMs = 15000): Promise<void> {
    const started = Date.now();
    if (this.lastActivityAt === 0) {
      this.lastActivityAt = started;
    }
    while (true) {
      if (this.pendingForwards.size > 0) {
        const remaining = maxWaitMs - (Date.now() - started);
        if (remaining <= 0) {
          const affectedRuns = new Set<string>();
          for (const entry of this.pendingForwards.values()) {
            if (entry.runId) affectedRuns.add(entry.runId);
            entry.controller.abort();
          }
          for (const runId of affectedRuns) {
            this.captures
              .get(runId)
              ?.forwardingErrors.push("Timed out waiting for Sentry forwarding confirmation.");
          }
          await Promise.allSettled(this.pendingForwards.keys());
          return;
        }
        await Promise.race([
          Promise.allSettled(this.pendingForwards.keys()),
          new Promise((resolve) => setTimeout(resolve, remaining)),
        ]);
        continue;
      }
      const now = Date.now();
      if (now - this.lastActivityAt >= quietMs) return;
      if (now - started >= maxWaitMs) return;
      const waitStep = Math.min(250, Math.max(50, quietMs - (now - this.lastActivityAt)));
      await new Promise((resolve) => setTimeout(resolve, waitStep));
    }
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => {
      this.server!.listen(0, this.host, () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.pendingForwards.size > 0) {
      await Promise.race([
        Promise.allSettled(this.pendingForwards.keys()),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      for (const entry of this.pendingForwards.values()) {
        entry.controller.abort();
      }
      if (this.pendingForwards.size > 0) {
        await Promise.allSettled(this.pendingForwards.keys());
      }
    }
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server!.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    this.server = null;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.baseUrl);
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", port: this.port }));
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    this.lastActivityAt = Date.now();

    const envelopeProject = matchEnvelopeProject(url.pathname);
    const otlpProject = matchOtlpProject(url.pathname);
    const project = envelopeProject ?? otlpProject;

    if (!project) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const runId = this.projectToRunId.get(project);
    const rawCompressed = await readRequestBuffer(req);
    let decompressed: Buffer;
    try {
      const encoding =
        typeof req.headers["content-encoding"] === "string"
          ? req.headers["content-encoding"]
          : undefined;
      decompressed = decompressBody(rawCompressed, encoding);
    } catch (error) {
      if (runId) {
        this.getCapture(runId).failures.push(
          `Failed to decompress request: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid encoding" }));
      return;
    }

    if (envelopeProject) {
      const rawUtf8 = decompressed.toString("utf8");
      const parsed = parseEnvelopeBuffer(decompressed);
      if (runId) {
        const line: CaptureLine = {
          receivedAt: new Date().toISOString(),
          kind: "envelope",
          project,
          rawUtf8,
          spans: parsed.spans,
          events: parsed.events,
          logs: parsed.logs,
          checkIns: parsed.checkIns,
          failures: parsed.failures,
        };
        this.recordLine(runId, line);
      }
      if (this.forwardDsn && this.forwardDsnRaw) {
        const payloadToForward = rewriteEnvelopeHeaderDsn(decompressed, this.forwardDsnRaw);
        this.enqueueForward(
          runId,
          this.forwardDsn.envelopeUrl,
          payloadToForward,
          req.headers,
          "application/x-sentry-envelope",
        );
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "captured" }));
      return;
    }

    if (otlpProject) {
      const contentType =
        typeof req.headers["content-type"] === "string"
          ? req.headers["content-type"]
          : "application/x-protobuf";
      const parsed = parseOtlpPayload(decompressed, contentType);
      if (runId) {
        const line: CaptureLine = {
          receivedAt: new Date().toISOString(),
          kind: "otlp",
          project,
          rawUtf8: parsed.extractedText,
          spans: parsed.spans,
          events: [],
          logs: [],
          checkIns: [],
          failures: parsed.failures,
        };
        this.recordLine(runId, line);
      }
      if (this.forwardDsn) {
        this.enqueueForward(
          runId,
          this.forwardDsn.otlpTracesUrl,
          decompressed,
          req.headers,
          contentType,
        );
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ partialSuccess: {} }));
    }
  }

  private recordLine(runId: string, line: CaptureLine): void {
    const capture = this.captures.get(runId);
    if (capture) {
      capture.spans.push(...line.spans);
      capture.events.push(...line.events);
      capture.logs.push(...line.logs);
      capture.checkIns.push(...line.checkIns);
      capture.rawTexts.push(line.rawUtf8);
      capture.failures.push(...line.failures);
    }
    const filePath = this.captureFiles.get(runId);
    if (filePath) {
      fs.appendFileSync(filePath, `${JSON.stringify(line)}\n`, "utf8");
    }
    this.lastActivityAt = Date.now();
  }

  private enqueueForward(
    runId: string | undefined,
    targetUrl: string,
    decompressedBody: Buffer,
    incomingHeaders: http.IncomingHttpHeaders,
    defaultContentType: string,
  ): void {
    const controller = new AbortController();
    const task = this.forwardRequest(
      runId,
      targetUrl,
      decompressedBody,
      incomingHeaders,
      defaultContentType,
      controller.signal,
    ).finally(() => {
      this.pendingForwards.delete(task);
      this.lastActivityAt = Date.now();
    });
    this.pendingForwards.set(task, { runId, controller });
  }

  private async forwardRequest(
    runId: string | undefined,
    targetUrl: string,
    decompressedBody: Buffer,
    incomingHeaders: http.IncomingHttpHeaders,
    defaultContentType: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.forwardDsn) return;
    try {
      const headers: Record<string, string> = {
        "content-type":
          typeof incomingHeaders["content-type"] === "string"
            ? incomingHeaders["content-type"]
            : defaultContentType,
        "x-sentry-auth":
          rewriteAuthHeader(
            typeof incomingHeaders["x-sentry-auth"] === "string"
              ? incomingHeaders["x-sentry-auth"]
              : undefined,
            this.forwardDsn.publicKey,
          ) ?? `Sentry sentry_version=7, sentry_key=${this.forwardDsn.publicKey}`,
      };
      const res = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: new Uint8Array(decompressedBody),
        signal,
      });
      if (!res.ok && runId) {
        const msg = await res.text().catch(() => "");
        this.captures
          .get(runId)
          ?.forwardingErrors.push(`Forward to ${targetUrl} failed: HTTP ${res.status} ${msg}`);
      }
    } catch (error) {
      if (runId && !signal.aborted) {
        this.captures
          .get(runId)
          ?.forwardingErrors.push(
            `Forward to ${targetUrl} error: ${error instanceof Error ? error.message : String(error)}`,
          );
      }
    }
  }
}
