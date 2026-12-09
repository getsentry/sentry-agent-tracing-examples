import http from "node:http";
import type { RecordedHttpCall } from "../receiver/types.ts";
import { redactSensitiveHeaders, redactSensitiveUrl } from "./headers.ts";

// Fallback list prices ($ per 1M tokens) when a provider does not report usage.cost.
const MODEL_PRICES_PER_1M: Record<string, { input: number; output: number }> = {
  "anthropic/claude-sonnet-5": { input: 3.0, output: 15.0 },
  "anthropic/claude-opus-5": { input: 15.0, output: 75.0 },
  "anthropic/claude-opus-4.5": { input: 15.0, output: 75.0 },
  "openai/gpt-5.6-sol": { input: 2.5, output: 10.0 },
  "openai/gpt-5.6-terra": { input: 0.4, output: 1.6 },
  "openai/gpt-5.6-luna": { input: 3.0, output: 15.0 },
  "google/gemini-3.6-flash": { input: 0.15, output: 0.6 },
  "google/gemini-3.6-pro": { input: 1.25, output: 5.0 },
  "x-ai/grok-4.6": { input: 3.0, output: 15.0 },
};

// Conservative non-zero fallback pricing for any unlisted model with token usage.
const FALLBACK_PRICE_PER_1M = { input: 15.0, output: 75.0 };

function readStreamBuffer(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function normalizeHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

interface UsageExtract {
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

interface UsageRaw {
  directCost: number;
  inputTokens?: number;
  outputTokens?: number;
  modelHint?: string;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function computeCostUsd(
  directCost: number,
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  modelHint?: string,
): number {
  if (directCost > 0) return directCost;
  if ((inputTokens ?? 0) > 0 || (outputTokens ?? 0) > 0) {
    const price =
      (modelHint
        ? MODEL_PRICES_PER_1M[modelHint] ?? MODEL_PRICES_PER_1M[`google/${modelHint}`]
        : undefined) ?? FALLBACK_PRICE_PER_1M;
    return ((inputTokens ?? 0) * price.input + (outputTokens ?? 0) * price.output) / 1_000_000;
  }
  return 0;
}

function extractRawUsageFromObject(obj: Record<string, unknown>, modelHint?: string): UsageRaw {
  const nestedResponse = asRecord(obj.response);
  const nestedMessage = asRecord(obj.message);
  const usage =
    asRecord(obj.usage) ??
    asRecord(nestedResponse?.usage) ??
    asRecord(nestedMessage?.usage) ??
    asRecord(obj.usageMetadata) ??
    asRecord(nestedResponse?.usageMetadata);
  const resolvedModel =
    (typeof obj.model === "string" && obj.model) ||
    (typeof obj.modelVersion === "string" && obj.modelVersion) ||
    (typeof nestedResponse?.model === "string" && nestedResponse.model) ||
    (typeof nestedResponse?.modelVersion === "string" && nestedResponse.modelVersion) ||
    (typeof nestedMessage?.model === "string" && nestedMessage.model) ||
    modelHint;

  if (!usage) {
    return { directCost: 0, modelHint: resolvedModel };
  }

  const inputTokens =
    typeof usage.prompt_tokens === "number"
      ? usage.prompt_tokens
      : typeof usage.input_tokens === "number"
        ? usage.input_tokens
        : typeof usage.promptTokenCount === "number"
          ? usage.promptTokenCount
          : undefined;
  let outputTokens =
    typeof usage.completion_tokens === "number"
      ? usage.completion_tokens
      : typeof usage.output_tokens === "number"
        ? usage.output_tokens
        : typeof usage.candidatesTokenCount === "number"
          ? usage.candidatesTokenCount +
            (typeof usage.thoughtsTokenCount === "number" ? usage.thoughtsTokenCount : 0)
          : undefined;
  if (
    outputTokens === undefined &&
    typeof usage.totalTokenCount === "number" &&
    inputTokens !== undefined
  ) {
    outputTokens = Math.max(0, usage.totalTokenCount - inputTokens);
  }

  const directCost = typeof usage.cost === "number" ? usage.cost : 0;
  const costDetails = asRecord(usage.cost_details);
  const upstreamCost =
    costDetails && typeof costDetails.upstream_inference_cost === "number"
      ? costDetails.upstream_inference_cost
      : 0;

  return {
    directCost: directCost + upstreamCost,
    inputTokens,
    outputTokens,
    modelHint: resolvedModel,
  };
}

export function extractUsageAndCost(
  responseText: string,
  modelHint?: string,
): UsageExtract {
  const trimmed = responseText.trim();
  if (!trimmed) return { costUsd: 0 };

  // JSON response or Gemini JSON-array streamGenerateContent response
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        let bestDirectCost = 0;
        let bestInputTokens: number | undefined;
        let bestOutputTokens: number | undefined;
        let bestModel = modelHint;
        for (const item of parsed) {
          const rec = asRecord(item);
          if (!rec) continue;
          const extracted = extractRawUsageFromObject(rec, bestModel);
          bestDirectCost = Math.max(bestDirectCost, extracted.directCost);
          if (extracted.inputTokens !== undefined) {
            bestInputTokens =
              bestInputTokens === undefined
                ? extracted.inputTokens
                : Math.max(bestInputTokens, extracted.inputTokens);
          }
          if (extracted.outputTokens !== undefined) {
            bestOutputTokens =
              bestOutputTokens === undefined
                ? extracted.outputTokens
                : Math.max(bestOutputTokens, extracted.outputTokens);
          }
          if (extracted.modelHint) bestModel = extracted.modelHint;
        }
        return {
          costUsd: computeCostUsd(bestDirectCost, bestInputTokens, bestOutputTokens, bestModel),
          inputTokens: bestInputTokens,
          outputTokens: bestOutputTokens,
        };
      }
      const obj = asRecord(parsed);
      if (!obj) return { costUsd: 0 };
      const raw = extractRawUsageFromObject(obj, modelHint);
      return {
        costUsd: computeCostUsd(raw.directCost, raw.inputTokens, raw.outputTokens, raw.modelHint),
        inputTokens: raw.inputTokens,
        outputTokens: raw.outputTokens,
      };
    } catch {
      return { costUsd: 0 };
    }
  }

  // SSE stream: accumulate tokens, direct cost, and model across chunks
  let bestDirectCost = 0;
  let bestInputTokens: number | undefined;
  let bestOutputTokens: number | undefined;
  let bestModel = modelHint;

  for (const line of trimmed.split("\n")) {
    const clean = line.trim();
    if (!clean.startsWith("data:")) continue;
    const payload = clean.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      const extracted = extractRawUsageFromObject(parsed, bestModel);
      bestDirectCost = Math.max(bestDirectCost, extracted.directCost);
      if (extracted.inputTokens !== undefined) {
        bestInputTokens =
          bestInputTokens === undefined
            ? extracted.inputTokens
            : Math.max(bestInputTokens, extracted.inputTokens);
      }
      if (extracted.outputTokens !== undefined) {
        bestOutputTokens =
          bestOutputTokens === undefined
            ? extracted.outputTokens
            : Math.max(bestOutputTokens, extracted.outputTokens);
      }
      if (extracted.modelHint) bestModel = extracted.modelHint;
    } catch {
      // ignore non-json SSE lines
    }
  }

  return {
    costUsd: computeCostUsd(bestDirectCost, bestInputTokens, bestOutputTokens, bestModel),
    inputTokens: bestInputTokens,
    outputTokens: bestOutputTokens,
  };
}

class Semaphore {
  private inFlight = 0;
  private readonly queue: Array<() => void> = [];
  private readonly maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = maxConcurrent;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.inFlight++;
    try {
      return await fn();
    } finally {
      this.inFlight--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export class SpendBudget {
  readonly maxCostUsd: number;
  readonly semaphore = new Semaphore(4);
  spentUsd = 0;
  blocked = false;

  constructor(maxCostUsd = 1.0) {
    this.maxCostUsd = maxCostUsd;
  }

  isExceeded(): boolean {
    return this.spentUsd >= this.maxCostUsd;
  }

  markBlocked(): void {
    this.blocked = true;
  }

  addCost(costUsd: number): void {
    this.spentUsd += costUsd;
  }
}

export class LivePassThrough {
  private readonly upstreamName: string;
  private readonly targetBaseUrl: string;
  private readonly budget: SpendBudget;
  private server: http.Server | null = null;
  private port = 0;
  private recordedCalls: RecordedHttpCall[] = [];
  private seqCounter = 0;

  constructor(options: {
    upstreamName: string;
    targetBaseUrl: string;
    maxCostUsd?: number;
    budget?: SpendBudget;
  }) {
    this.upstreamName = options.upstreamName;
    this.targetBaseUrl = options.targetBaseUrl.replace(/\/+$/, "");
    this.budget = options.budget ?? new SpendBudget(options.maxCostUsd ?? 1.0);
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get spentUsd(): number {
    return this.budget.spentUsd;
  }

  get wasBlocked(): boolean {
    return this.budget.blocked;
  }

  resetScenarioState(): void {
    this.recordedCalls = [];
    this.seqCounter = 0;
  }

  getRecordedCalls(): RecordedHttpCall[] {
    return [...this.recordedCalls];
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => {
      this.server!.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") this.port = addr.port;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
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
    const incomingUrl = new URL(req.url ?? "/", this.baseUrl);
    if (req.method === "GET" && incomingUrl.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", upstream: this.upstreamName, spentUsd: this.budget.spentUsd }));
      return;
    }

    const method = req.method ?? "GET";
    const headers = normalizeHeaders(req.headers);
    const redactedHeaders = redactSensitiveHeaders(headers);
    const bodyBuf = method === "GET" || method === "HEAD" ? undefined : await readStreamBuffer(req);
    const rawBody = bodyBuf ? bodyBuf.toString("utf8") : "";

    let jsonBody: Record<string, unknown> | undefined;
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          jsonBody = parsed as Record<string, unknown>;
        }
      } catch {
        // non-json body
      }
    }

    const seq = ++this.seqCounter;
    const targetUrl = `${this.targetBaseUrl}${incomingUrl.pathname}${incomingUrl.search}`;
    const safeTargetUrl = redactSensitiveUrl(targetUrl);

    if (this.budget.isExceeded()) {
      this.budget.markBlocked();
      const errBody = JSON.stringify({
        error: {
          message: `Spend cap of $${this.budget.maxCostUsd.toFixed(4)} exceeded ($${this.budget.spentUsd.toFixed(6)} spent).`,
          type: "spend_cap_exceeded",
          code: "blocked",
        },
      });
      this.recordedCalls.push({
        seq,
        time: new Date().toISOString(),
        upstream: this.upstreamName,
        method,
        path: incomingUrl.pathname,
        targetUrl: safeTargetUrl,
        headers: redactedHeaders,
        rawBody,
        jsonBody,
        status: 402,
        responseText: errBody,
        costUsd: 0,
        blocked: true,
      });
      res.writeHead(402, { "content-type": "application/json" });
      res.end(errBody);
      return;
    }

    await this.budget.semaphore.run(async () => {
      if (this.budget.isExceeded()) {
        this.budget.markBlocked();
        const errBody = JSON.stringify({
          error: {
            message: `Spend cap of $${this.budget.maxCostUsd.toFixed(4)} exceeded.`,
            type: "spend_cap_exceeded",
            code: "blocked",
          },
        });
        this.recordedCalls.push({
          seq,
          time: new Date().toISOString(),
          upstream: this.upstreamName,
          method,
          path: incomingUrl.pathname,
          targetUrl: safeTargetUrl,
          headers: redactedHeaders,
          rawBody,
          jsonBody,
          status: 402,
          responseText: errBody,
          costUsd: 0,
          blocked: true,
        });
        res.writeHead(402, { "content-type": "application/json" });
        res.end(errBody);
        return;
      }

      const forwardHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        if (k === "host" || k === "content-length" || k === "connection") continue;
        forwardHeaders[k] = v;
      }

      try {
        const upstreamRes = await fetch(targetUrl, {
          method,
          headers: forwardHeaders,
          ...(bodyBuf ? { body: new Uint8Array(bodyBuf) } : {}),
        });

        const outHeaders: Record<string, string> = {};
        for (const [k, v] of upstreamRes.headers.entries()) {
          if (
            k.toLowerCase() === "content-length" ||
            k.toLowerCase() === "content-encoding" ||
            k.toLowerCase() === "transfer-encoding"
          ) {
            continue;
          }
          outHeaders[k] = v;
        }
        res.writeHead(upstreamRes.status, outHeaders);

        const responseChunks: Buffer[] = [];
        if (upstreamRes.body) {
          for await (const chunk of upstreamRes.body) {
            const buf = Buffer.from(chunk);
            responseChunks.push(buf);
            res.write(buf);
          }
        }
        res.end();

        const responseText = Buffer.concat(responseChunks).toString("utf8");
        const urlModelMatch = /\/models\/([^/:]+):/.exec(incomingUrl.pathname);
        const modelHint =
          typeof jsonBody?.model === "string" ? jsonBody.model : urlModelMatch?.[1];
        const usage = extractUsageAndCost(responseText, modelHint);
        this.budget.addCost(usage.costUsd);

        this.recordedCalls.push({
          seq,
          time: new Date().toISOString(),
          upstream: this.upstreamName,
          method,
          path: incomingUrl.pathname,
          targetUrl: safeTargetUrl,
          headers: redactedHeaders,
          rawBody,
          jsonBody,
          status: upstreamRes.status,
          responseText,
          costUsd: usage.costUsd,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errBody = JSON.stringify({
          error: {
            message: `Upstream ${this.upstreamName} unreachable: ${message}`,
            type: "upstream_unreachable",
          },
        });
        this.recordedCalls.push({
          seq,
          time: new Date().toISOString(),
          upstream: this.upstreamName,
          method,
          path: incomingUrl.pathname,
          targetUrl: safeTargetUrl,
          headers: redactedHeaders,
          rawBody,
          jsonBody,
          status: 502,
          responseText: errBody,
          costUsd: 0,
        });
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
        }
        if (!res.writableEnded) {
          res.end(errBody);
        }
      }
    });
  }
}
