import http from "node:http";
import { aiPlugin } from "@emulators/ai";
import { createCustomRuntime, createServer, type CustomRuntime } from "@emulators/core";
import githubPlugin, { getGitHubStore, seedFromConfig as seedGitHubFromConfig, type GitHubSeedConfig } from "@emulators/github";
import slackPlugin, { seedFromConfig, type SlackSeedConfig } from "@emulators/slack";
import { sentryEmulator } from "../../emulators/sentry.ts";
import { embeddingsEmulator } from "../../emulators/embeddings.ts";
import { redactSensitiveHeaders, redactSensitiveUrl } from "../proxy/headers.ts";
import type { RecordedHttpCall } from "../receiver/types.ts";

export interface EmulateRulesPayload {
  strict?: boolean;
  timing?: { ttftMs?: number; chunkDelayMs?: number | number[] };
  random?: { seed?: number };
  models?: string[];
  rules: Array<Record<string, unknown>>;
}

function readStreamText(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** OpenRouter names the provider that answered in every completion, and pydantic-ai rejects one without it. */
function openRouterCompletion(body: Buffer, streamed: boolean): Buffer {
  if (streamed) {
    // OpenRouter omits usage until the final chunk. A null placeholder breaks Mistral's stream reader.
    return Buffer.from(body.toString("utf8").replace(/^data: (\{.*\})$/gm, (line, json) => {
      const chunk = JSON.parse(json);
      if (chunk.usage !== null) return line;
      delete chunk.usage;
      return "data: " + JSON.stringify(chunk);
    }));
  }
  try {
    const completion = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    return Buffer.from(JSON.stringify({ provider: "Emulated", ...completion }));
  } catch {
    return body;
  }
}

function normalizeHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

export const SLACK_EVENT_SUBSCRIPTION_PATH = "/_checker/slack/event-subscription";

export class EmulateHarness {
  private aiInstance: ReturnType<typeof createServer> | null = null;
  private embeddingsRuntime: CustomRuntime | null = null;
  private proxyServer: http.Server | null = null;
  private slackServer: http.Server | null = null;
  private githubServer: http.Server | null = null;
  private aiPort = 0;
  private slackPort = 0;
  private githubPort = 0;
  private sentryPort = 0;
  private sentryServer: http.Server | null = null;
  private sentryRuntime: CustomRuntime | null = null;
  private recordedCalls: RecordedHttpCall[] = [];
  private seqCounter = 0;
  private readonly services: Set<string>;
  private readonly isOpenRouter: boolean;
  private readonly slackSeed: SlackSeedConfig | undefined;
  private readonly githubSeed: GitHubSeedConfig | undefined;
  private slackWebhooks: ReturnType<typeof createServer>["webhooks"] | null = null;
  private slackSubscriptionIds: number[] = [];
  private seededStores: Array<{
    store: ReturnType<typeof createServer>["store"];
    snapshot: ReturnType<ReturnType<typeof createServer>["store"]["snapshot"]>;
  }> = [];
  readonly emulatesModel: boolean;

  constructor(options: {
    services: string[];
    // false in live mode, where the model goes through the live pass-through instead
    emulateModel?: boolean;
    isOpenRouter?: boolean;
    slack?: Record<string, unknown>;
    github?: Record<string, unknown>;
  }) {
    this.services = new Set(options.services);
    this.emulatesModel = options.emulateModel ?? true;
    this.isOpenRouter = options.isOpenRouter ?? true;
    this.slackSeed = options.slack as SlackSeedConfig | undefined;
    this.githubSeed = options.github as GitHubSeedConfig | undefined;
  }

  get modelBaseUrl(): string {
    return `http://127.0.0.1:${this.aiPort}`;
  }

  get slackBaseUrl(): string | undefined {
    return this.slackPort > 0 ? `http://127.0.0.1:${this.slackPort}` : undefined;
  }

  get githubBaseUrl(): string | undefined {
    return this.githubPort > 0 ? `http://127.0.0.1:${this.githubPort}` : undefined;
  }

  get sentryBaseUrl(): string | undefined {
    return this.sentryPort ? `http://127.0.0.1:${this.sentryPort}/api/0` : undefined;
  }

  async start(): Promise<void> {
    if (this.services.has("sentry")) {
      this.sentryRuntime = await createCustomRuntime(sentryEmulator, { baseUrl: "http://127.0.0.1" });
      this.sentryServer = await this.serveApi("sentry", (req) => this.sentryRuntime!.fetch(req), (p) => {
        this.sentryPort = p;
      });
    }
    if (this.emulatesModel) await this.startModelServer();
    if (this.services.has("slack")) {
      this.slackServer = await this.startPluginServer("slack", slackPlugin, (p) => {
        this.slackPort = p;
      });
    }
    if (this.services.has("github")) {
      this.githubServer = await this.startPluginServer("github", githubPlugin, (p) => {
        this.githubPort = p;
      });
    }
  }

  private async startModelServer(): Promise<void> {
    this.aiInstance = createServer(aiPlugin, { port: 0, baseUrl: "http://127.0.0.1" });
    this.embeddingsRuntime = await createCustomRuntime(embeddingsEmulator, {
      baseUrl: "http://127.0.0.1",
    });

    this.proxyServer = http.createServer((req, res) => {
      void this.handleAiOrEmbeddingsRequest(req, res);
    });

    await new Promise<void>((resolve) => {
      this.proxyServer!.listen(0, "127.0.0.1", () => {
        const addr = this.proxyServer!.address();
        if (addr && typeof addr === "object") {
          this.aiPort = addr.port;
        }
        resolve();
      });
    });
  }

  private async startPluginServer(
    serviceName: "slack" | "github",
    plugin: Parameters<typeof createServer>[0],
    onPort: (port: number) => void,
  ): Promise<http.Server> {
    const instance = createServer(plugin, { port: 0, baseUrl: "http://127.0.0.1" });
    if (serviceName === "slack") {
      // createServer does not seed, so without this the emulator has no workspace and rejects every token.
      plugin.seed?.(instance.store, "http://127.0.0.1");
      if (this.slackSeed) seedFromConfig(instance.store, "http://127.0.0.1", this.slackSeed);
      this.slackWebhooks = instance.webhooks;
    }
    if (serviceName === "github" && this.githubSeed) {
      plugin.seed?.(instance.store, "http://127.0.0.1");
      seedGitHubFromConfig(instance.store, "http://127.0.0.1", this.githubSeed);
      // seedFromConfig skips `tokens:`; the emulate CLI hands them to the auth middleware instead.
      const users = getGitHubStore(instance.store).users;
      for (const [token, { login, scopes }] of Object.entries(this.githubSeed.tokens ?? {})) {
        const user = users.findOneBy("login", login);
        if (!user) throw new Error(`emulate.yaml github.tokens: no seeded user "${login}"`);
        instance.tokenMap.set(token, { login, id: user.id, scopes: scopes ?? [] });
      }
    }
    // Each scenario starts from the seed, so pull request numbers and messages don't depend on scenario order.
    this.seededStores.push({ store: instance.store, snapshot: instance.store.snapshot() });
    return this.serveApi(serviceName, async (req) => {
      const response = await instance.app.fetch(req);
      if (serviceName === "github" && req.method !== "GET" && response.ok) syncPullRequestHeads(instance.store);
      return response;
    }, onPort);
  }

  private async serveApi(
    serviceName: "slack" | "github" | "sentry",
    handle: (request: Request) => Promise<Response> | Response,
    onPort: (port: number) => void,
  ): Promise<http.Server> {
    let listeningPort = 0;
    const server = http.createServer(async (req, res) => {
      const origin = listeningPort > 0 ? `http://127.0.0.1:${listeningPort}` : "http://127.0.0.1";
      const url = new URL(req.url ?? "/", origin);
      const method = req.method ?? "GET";
      const headers = normalizeHeaders(req.headers);
      const bodyText = method === "GET" || method === "HEAD" ? undefined : await readStreamText(req);
      if (serviceName === "slack" && method === "POST" && url.pathname === SLACK_EVENT_SUBSCRIPTION_PATH) {
        res.writeHead(...this.subscribeSlackEvents(bodyText));
        res.end();
        return;
      }
      let jsonBody: Record<string, unknown> | undefined;
      if (bodyText) {
        try {
          const parsed = JSON.parse(bodyText);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            jsonBody = parsed as Record<string, unknown>;
          }
        } catch {
          // ignore non-json request
        }
      }
      const webReq = new Request(url.toString(), {
        method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
      });
      const response = await handle(webReq);
      const responseBuf = Buffer.from(await response.arrayBuffer());
      const responseText = responseBuf.toString("utf8");

      if (!url.pathname.startsWith("/_") && url.pathname !== "/health") {
        this.recordedCalls.push({
          seq: ++this.seqCounter,
          time: new Date().toISOString(),
          upstream: serviceName,
          method,
          path: url.pathname,
          targetUrl: redactSensitiveUrl(url.toString()),
          headers: redactSensitiveHeaders(headers),
          rawBody: bodyText ?? "",
          jsonBody,
          status: response.status,
          responseText,
          costUsd: 0,
        });
      }

      const outHeaders: Record<string, string> = {};
      for (const [k, v] of response.headers.entries()) {
        if (k.toLowerCase() === "content-length" || k.toLowerCase() === "transfer-encoding") {
          continue;
        }
        outHeaders[k] = v;
      }
      res.writeHead(response.status, outHeaders);
      res.end(responseBuf);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          listeningPort = addr.port;
          onPort(addr.port);
        }
        resolve();
      });
    });
    return server;
  }

  // Stands in for the "Event Subscriptions > Request URL" a Slack app sets in its settings.
  // A scenario posts `{ "url": "http://127.0.0.1:<port>/<route>" }` once its server listens,
  // and the emulator then delivers its signed event callbacks there.
  private subscribeSlackEvents(bodyText: string | undefined): [number] {
    let target: unknown;
    try {
      target = (JSON.parse(bodyText ?? "") as { url?: unknown }).url;
    } catch {
      return [400];
    }
    if (typeof target !== "string" || !URL.canParse(target) || !this.slackWebhooks) return [400];
    for (const id of this.slackSubscriptionIds) this.slackWebhooks.unregister(id);
    const sub = this.slackWebhooks.register({ url: target, events: ["*"], active: true, owner: "slack" });
    this.slackSubscriptionIds = [sub.id];
    return [204];
  }

  private async handleAiOrEmbeddingsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", this.modelBaseUrl);
    const method = req.method ?? "GET";
    const headers = normalizeHeaders(req.headers);
    const bodyText = method === "GET" || method === "HEAD" ? undefined : await readStreamText(req);

    const isEmbeddings =
      method === "POST" &&
      (url.pathname === "/embeddings" ||
        url.pathname === "/v1/embeddings" ||
        url.pathname === "/api/v1/embeddings");
    const isEmbeddingsControl = url.pathname.startsWith("/_embeddings");
    const isAiControl = url.pathname.startsWith("/_ai");

    let jsonBody: Record<string, unknown> | undefined;
    if (bodyText) {
      try {
        const parsed = JSON.parse(bodyText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          jsonBody = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore non-json request
      }
    }

    // Translate OpenRouter's `usage: { include: true }` to OpenAI's `stream_options.include_usage`
    // when forwarding to @emulators/ai, while keeping the raw recorded request untouched.
    let forwardedBody = bodyText;
    if (
      !isEmbeddings &&
      !isEmbeddingsControl &&
      !isAiControl &&
      jsonBody &&
      jsonBody.stream === true &&
      typeof jsonBody.usage === "object" &&
      jsonBody.usage !== null &&
      (jsonBody.usage as Record<string, unknown>).include === true
    ) {
      const existingStreamOpts =
        typeof jsonBody.stream_options === "object" && jsonBody.stream_options !== null
          ? (jsonBody.stream_options as Record<string, unknown>)
          : {};
      if (existingStreamOpts.include_usage === undefined) {
        forwardedBody = JSON.stringify({
          ...jsonBody,
          stream_options: { ...existingStreamOpts, include_usage: true },
        });
      }
    }

    const forwardHeaders = { ...headers };
    if (forwardedBody !== bodyText) {
      delete forwardHeaders["content-length"];
    }

    const webReq = new Request(url.toString(), {
      method,
      headers: forwardHeaders,
      ...(forwardedBody !== undefined ? { body: forwardedBody } : {}),
    });

    const response =
      isEmbeddings || isEmbeddingsControl
        ? await this.embeddingsRuntime!.fetch(webReq)
        : await this.aiInstance!.app.fetch(webReq);

    let responseBuf: Buffer = Buffer.from(await response.arrayBuffer());
    if (this.isOpenRouter && response.ok && url.pathname.endsWith("/chat/completions")) {
      responseBuf = openRouterCompletion(responseBuf, jsonBody?.stream === true);
    }
    const responseText = responseBuf.toString("utf8");

    if (!isAiControl && !isEmbeddingsControl && url.pathname !== "/health") {
      const strictMiss =
        response.status === 400 &&
        (responseText.includes("No matching rule") ||
          responseText.includes("strict") ||
          responseText.includes("rules:"));

      this.recordedCalls.push({
        seq: ++this.seqCounter,
        time: new Date().toISOString(),
        upstream: this.isOpenRouter ? "openrouter" : "model",
        method,
        path: url.pathname,
        targetUrl: redactSensitiveUrl(url.toString()),
        headers: redactSensitiveHeaders(headers),
        rawBody: bodyText ?? "",
        jsonBody,
        status: response.status,
        responseText,
        costUsd: 0,
        strictMiss,
      });
    }

    const outHeaders: Record<string, string> = {};
    for (const [k, v] of response.headers.entries()) {
      if (k.toLowerCase() === "content-length" || k.toLowerCase() === "transfer-encoding") {
        continue;
      }
      outHeaders[k] = v;
    }
    res.writeHead(response.status, outHeaders);
    res.end(responseBuf);
  }

  async resetForScenario(): Promise<void> {
    if (this.slackWebhooks) {
      for (const id of this.slackSubscriptionIds) this.slackWebhooks.unregister(id);
      this.slackSubscriptionIds = [];
    }
    for (const { store, snapshot } of this.seededStores) store.restore(snapshot);
    this.recordedCalls = [];
    this.seqCounter = 0;
    if (!this.emulatesModel) return;
    await fetch(`${this.modelBaseUrl}/_ai/calls`, { method: "DELETE" });
    await fetch(`${this.modelBaseUrl}/_embeddings/calls`, { method: "DELETE" });
  }

  async loadScenarioRules(payload: EmulateRulesPayload): Promise<void> {
    const body = {
      ...payload,
      strict: true, // Always enforced per docs/system/checker.md
    };
    const res = await fetch(`${this.modelBaseUrl}/_ai/rules`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to load emulate rules: HTTP ${res.status} ${errText}`);
    }
  }

  async getRules(): Promise<{ strict: boolean; rules: Array<{ id: string }> }> {
    const res = await fetch(`${this.modelBaseUrl}/_ai/rules`);
    if (!res.ok) {
      throw new Error(`GET /_ai/rules failed: HTTP ${res.status}`);
    }
    return (await res.json()) as { strict: boolean; rules: Array<{ id: string }> };
  }

  async getAiCalls(): Promise<unknown[]> {
    const res = await fetch(`${this.modelBaseUrl}/_ai/calls`);
    if (!res.ok) return [];
    return (await res.json()) as unknown[];
  }

  getRecordedCalls(): RecordedHttpCall[] {
    return [...this.recordedCalls];
  }

  async close(): Promise<void> {
    const closeServer = (srv: http.Server | null) =>
      srv
        ? new Promise<void>((resolve) => srv.close(() => resolve()))
        : Promise.resolve();
    await Promise.all([
      closeServer(this.proxyServer),
      closeServer(this.slackServer),
      closeServer(this.githubServer),
      closeServer(this.sentryServer),
      this.sentryRuntime?.close(),
      this.embeddingsRuntime ? this.embeddingsRuntime.close() : Promise.resolve(),
    ]);
    this.proxyServer = null;
    this.slackServer = null;
    this.githubServer = null;
    this.embeddingsRuntime = null;
    this.aiInstance = null;
  }
}

// GitHub moves an open pull request's head to its branch's new tip on every push; the emulator
// keeps the head it had when the pull request was opened.
function syncPullRequestHeads(store: ReturnType<typeof createServer>["store"]): void {
  const gh = getGitHubStore(store);
  for (const pr of gh.pullRequests.all()) {
    if (pr.state !== "open") continue;
    const branch = gh.branches.findBy("repo_id", pr.head_repo_id).find((b) => b.name === pr.head_ref);
    if (branch && branch.sha !== pr.head_sha) gh.pullRequests.update(pr.id, { head_sha: branch.sha });
  }
}
