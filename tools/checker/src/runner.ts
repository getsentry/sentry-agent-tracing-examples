import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadContracts } from "./contracts/schema.ts";
import { bindTurns, compareTurns, replayConversation } from "./conversation.ts";
import { doctorInstall, doctorRun, formatDoctorReport } from "./doctor.ts";
import { EmulateHarness } from "./emulate/server.ts";
import { startPgvector } from "./pgvector.ts";
import { applicationCode, attachOutcomes, outcomeFields, recoveredChecks, storedSpan, verification, type StoredSpans } from "./evaluator/outcomes.ts";
import { providerUsage, compareUsage } from "./evaluator/observations.ts";
import { evaluateScenario } from "./evaluator/index.ts";
import { searchSignals, turnSignals } from "./evaluator/signals.ts";
import { CONTENT_ATTRIBUTE_STORED_AS, CONTENT_ATTRIBUTES, rawContainsSeededValue } from "./evaluator/privacy-checks.ts";
import { isModelInferenceCall } from "./evaluator/request-rules.ts";
import { readEvidence, type Evidence, type Turn } from "./evidence.ts";
import { buildSpanTree, isAiSpan, isEmbeddingsSpan, isErrorStatus, isModelCallSpan, spanKey } from "./evaluator/tree.ts";
import type { CheckResult, HostedOutcome, ScenarioEvaluation, ServerScrubReadback } from "./evaluator/types.ts";
export { isModelInferenceCall } from "./evaluator/request-rules.ts";
import {
  discoverCells,
  loadEmulateSeeds,
  loadEmulateYaml,
  loadExampleManifest,
  type Routing,
  repoRootDir,
  resolveCellDir,
  type ExampleManifest,
} from "./manifest.ts";
import { LivePassThrough, SpendBudget } from "./proxy/live-passthrough.ts";
import { redactSensitiveHeaders, redactSensitiveUrl } from "./proxy/headers.ts";
import { startSentryLocal } from "./receiver/sentry-local.ts";
import { LocalReceiver, parseSentryDsn } from "./receiver/server.ts";
import type { CapturedEvent, CapturedLog, RecordedHttpCall, ScenarioCapture } from "./receiver/types.ts";

export interface CheckRunOptions {
  mode: "emulated" | "live";
  scenario?: string;
  details?: boolean;
  maxCostUsd?: number;
  latest?: boolean;
  repoRoot?: string;
  runsDir?: string;
}

export interface CellRunSummary {
  cell: string;
  mode: "emulated" | "live";
  sdkVersion?: string;
  fullRun: boolean;
  passed: boolean;
  totalCostUsd: number;
  blocked: boolean;
  scenarios: (ScenarioEvaluation & { verification: ReturnType<typeof verification> })[];
  recoveredChecks: string[];
}

function runShellCommand(
  command: string,
  cwd: string,
  env: Record<string, string>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-lc", command], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => outChunks.push(d));
    child.stderr?.on("data", (d: Buffer) => errChunks.push(d));
    child.on("close", (code) => {
      resolve({
        exitCode: code,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
    child.on("error", (err) => {
      resolve({
        exitCode: 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8") + `\n${err.message}`,
      });
    });
  });
}

function formatResultsTable(checks: CheckResult[]): string {
  const header = `| Check | Level | Result | Hosted Sentry | Application code | Spans / Detail |`;
  const sep = `| --- | --- | --- | --- | --- | --- |`;
  const rows = checks.map((c) => {
    const statusLabel = c.expectedFailure
      ? c.status === "fail"
        ? `expected-fail (${c.ledgerId})`
        : c.status === "pass"
          ? `UNEXPECTED-PASS (${c.ledgerId})`
          : `${c.status} (${c.ledgerId})`
      : c.status;
    const spansPart =
      c.spanIds.length > 0 ? `[${c.spanIds.slice(0, 4).join(",")}${c.spanIds.length > 4 ? ",..." : ""}] ` : "";
    if (c.hostedOnly) return `| ${c.id} | ${c.level} | — | ${statusLabel} | ${applicationCode(c)} | ${c.detail} |`;
    const hosted = c.hosted ? `${c.hosted.status} (${c.hosted.detail})` : "Not checked";
    return `| ${c.id} | ${c.level} | ${statusLabel} | ${hosted} | ${applicationCode(c)} | ${spansPart}${c.detail} |`;
  });
  return [header, sep, ...rows].join("\n");
}

function asPlainObj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function hasRedactionMetadata(metaEntry: unknown): boolean {
  const root = asPlainObj(metaEntry);
  if (!root) return false;
  const value = asPlainObj(asPlainObj(root.meta)?.value);
  const targets = [root, asPlainObj(root[""]), asPlainObj(value?.[""])].filter(
    (t): t is Record<string, unknown> => Boolean(t),
  );
  for (const target of targets) {
    if (target.type === "redaction" || target.scrubbed === true || target.masked === true) {
      return true;
    }
    if (Array.isArray(target.chunks)) {
      if (target.chunks.some((ch) => asPlainObj(ch)?.type === "redaction")) {
        return true;
      }
    }
    if (Array.isArray(target.rem)) {
      for (const item of target.rem) {
        if (!Array.isArray(item) || item.length === 0) continue;
        const rule = String(item[0] ?? "");
        const action = item.length > 1 ? String(item[1] ?? "") : "";
        if (rule && rule !== "!limit" && action !== "l") {
          return true;
        }
      }
    }
  }
  return false;
}

function traceItemAttrShowsMasking(
  body: Record<string, unknown>,
  attrKey: string,
): boolean {
  let attrValue: unknown;
  let hasAttrValue = false;
  if (Array.isArray(body.attributes)) {
    const matched = body.attributes.find((entry) => {
      const rec = asPlainObj(entry);
      return rec && (rec.name === attrKey || rec.key === attrKey);
    });
    const matchedRec = asPlainObj(matched);
    if (matchedRec && matchedRec.value !== undefined && matchedRec.value !== null) {
      attrValue = matchedRec.value;
      hasAttrValue = true;
    }
  } else {
    const candidate =
      asPlainObj(body.attributes)?.[attrKey] ??
      asPlainObj(body.data)?.[attrKey] ??
      body[attrKey];
    if (candidate !== undefined && candidate !== null) {
      attrValue = candidate;
      hasAttrValue = true;
    }
  }

  const metaObj = asPlainObj(body.meta);
  const metaLegacy = asPlainObj(body._meta);
  const metaEntry =
    metaObj?.[attrKey] ??
    asPlainObj(metaObj?.attributes)?.[attrKey] ??
    asPlainObj(metaObj?.data)?.[attrKey] ??
    metaLegacy?.[attrKey] ??
    asPlainObj(metaLegacy?.data)?.[attrKey] ??
    asPlainObj(metaLegacy?.attributes)?.[attrKey];

  if (!hasAttrValue && metaEntry === undefined) {
    return false;
  }

  const valText = hasAttrValue
    ? typeof attrValue === "string"
      ? attrValue
      : JSON.stringify(attrValue)
    : "";
  const hasMaskMarker = /\[(?:filtered|redacted|removed|masked|scrubbed)\]|\*{3,}/i.test(valText);
  return hasMaskMarker || hasRedactionMetadata(metaEntry);
}

// Sentry has taken six minutes to index an accepted trace. Check often for
// the first minute, then twice a minute for seven more. Never rerun the model.
const READBACK_ATTEMPTS = 21;
async function waitForIndex(attempt: number, delayMs?: number) {
  const delay = delayMs ?? (attempt < 6 ? 10_000 : 30_000);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
}

export async function verifyServerScrubbingReadback(
  liveDsnRaw: string,
  capture: { spans: Array<{ trace_id: string; span_id: string; op: string; data: Record<string, unknown> }> },
  seededValues: string[],
  options: { apiBaseUrl?: string; retryDelayMs?: number; project?: string } = {},
): Promise<ServerScrubReadback> {
  const token = process.env.SENTRY_AUTH_TOKEN;
  if (!token) {
    return {
      checked: false,
      masked: false,
      detail: "Missing SENTRY_AUTH_TOKEN for Sentry API scrub-probe read-back.",
    };
  }
  if (seededValues.length === 0) {
    return {
      checked: false,
      masked: false,
      detail: "Missing seeded values for scrub-probe read-back.",
    };
  }

  const probeSpans = new Map<string, { traceId: string; spanId: string; attrs: Set<string> }>();
  for (const span of capture.spans) {
    if (!isAiSpan(span as Parameters<typeof isAiSpan>[0])) continue;
    const seededAttrs = new Set<string>();
    for (const key of CONTENT_ATTRIBUTES) {
      const raw = span.data[key];
      if (raw === undefined || raw === null) continue;
      const str = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (seededValues.some((seed) => rawContainsSeededValue([str], seed))) {
        seededAttrs.add(key);
      }
    }
    if (seededAttrs.size === 0) continue;
    const key = `${span.trace_id}:${span.span_id}`;
    let existing = probeSpans.get(key);
    if (!existing) {
      existing = { traceId: span.trace_id, spanId: span.span_id, attrs: new Set() };
      probeSpans.set(key, existing);
    }
    for (const attrKey of seededAttrs) existing.attrs.add(attrKey);
  }

  if (probeSpans.size === 0) {
    return {
      checked: false,
      masked: false,
      detail: "No probe-bearing AI spans found in capture for Sentry API scrub-probe read-back.",
    };
  }

  const parsed = parseSentryDsn(liveDsnRaw);
  const org = process.env.SENTRY_ORG || "sentry-developer-experience";
  const project = options.project || parsed.projectId;
  const hostBase = parsed.host.startsWith("o") && parsed.host.includes(".ingest.")
    ? parsed.host.replace(/^[^.]+\.ingest\./, "")
    : parsed.host;
  const apiOrigin = (options.apiBaseUrl ?? process.env.SENTRY_BASE_URL ?? `https://${hostBase}`).replace(/\/+$/, "");
  let verifiedSpanCount = 0;

  for (const { traceId, spanId, attrs: expectedKeys } of probeSpans.values()) {
    const url = `${apiOrigin}/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/trace-items/${encodeURIComponent(spanId)}/?trace_id=${encodeURIComponent(traceId)}&item_type=spans`;
    let spanVerified = false;
    let lastMissingDetail = "";

    for (let attempt = 0; attempt < READBACK_ATTEMPTS; attempt++) {
      if (attempt > 0) await waitForIndex(attempt - 1, options.retryDelayMs);
      try {
        const res = await fetch(url, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 401 || res.status === 403) {
          return { checked: false, masked: false, detail: `Sentry denied trace-item read-back (HTTP ${res.status}).` };
        }
        if (res.ok) {
          const text = await res.text();
          if (text.trim()) {
            const unmasked = seededValues.filter((v) => rawContainsSeededValue([text], v));
            if (unmasked.length > 0) {
              return {
                checked: true,
                masked: false,
                detail: `Sentry API trace-item read-back for span ${spanId} still contains unmasked value(s): ${unmasked.join(", ")}`,
              };
            }
            const bodyObj = asPlainObj(JSON.parse(text));
            const returnedId =
              bodyObj?.itemId ?? bodyObj?.item_id ?? bodyObj?.span_id ?? bodyObj?.spanId;
            if (bodyObj && returnedId === spanId) {
              const missingOrUnproven = [...expectedKeys].filter(
                (attrKey) => !traceItemAttrShowsMasking(bodyObj, CONTENT_ATTRIBUTE_STORED_AS[attrKey] ?? attrKey),
              );
              if (missingOrUnproven.length === 0) {
                verifiedSpanCount++;
                spanVerified = true;
                break;
              }
              lastMissingDetail = `unverified masking for ${missingOrUnproven.map((k) => `${spanId}.${k}`).join(", ")}`;
            } else {
              lastMissingDetail = `returned itemId=${String(returnedId ?? "missing")}`;
            }
          }
        }
      } catch {
        // retry shortly while ingestion indexes trace items
      }
    }

    if (!spanVerified) {
      return {
        checked: false,
        masked: false,
        detail: `Timed out waiting for Sentry trace-item read-back proving masking for span ${spanId}${lastMissingDetail ? ` (${lastMissingDetail})` : ""}.`,
      };
    }
  }

  return {
    checked: true,
    masked: true,
    detail: `Sentry API trace-item read-back confirmed masking across ${verifiedSpanCount} probe span(s).`,
  };
}

export interface LiveReadbackPart {
  part: "spans" | "model-calls" | "conversations" | "errors" | "conversation-api";
  ok: boolean;
  detail: string;
}

function searchList(values: string[]): string {
  return `[${values.map((v) => (/^[\w.:-]+$/.test(v) ? v : JSON.stringify(v))).join(",")}]`;
}

function isStoredNumber(v: unknown): boolean {
  return typeof v === "number" && Number.isFinite(v);
}

export async function verifyLiveTracesInSentry(
  liveDsnRaw: string,
  capture: {
    spans: Array<{ trace_id: string; span_id: string; op: string; data: Record<string, unknown> }>;
    events?: Partial<CapturedEvent>[];
    logs?: Partial<CapturedLog>[];
  },
  options: {
    apiBaseUrl?: string; retryDelayMs?: number; attempts?: number; checkTranscript?: boolean; routing?: Routing; turnJoinAttribute?: string;
    usage?: ReturnType<typeof providerUsage>; turns?: Turn[]; frontendDir?: string;
  } = {},
): Promise<{
  ok: boolean; detail: string; parts: LiveReadbackPart[]; stored?: StoredSpans;
  signals?: Map<string, HostedOutcome>;
  frontend?: ReturnType<typeof replayConversation>;
  usage?: ReturnType<typeof compareUsage>;
}> {
  const token = process.env.SENTRY_AUTH_TOKEN;
  if (!token) {
    const detail = "Missing SENTRY_AUTH_TOKEN, so the checker can't confirm Sentry kept the forwarded spans.";
    return { ok: false, detail, parts: [] };
  }
  type Span = Parameters<typeof isAiSpan>[0];
  const spans = capture.spans as Span[];
  const aiTraces = new Set(spans.filter(isAiSpan).map((s) => s.trace_id));
  if (aiTraces.size === 0) {
    return { ok: false, detail: "No AI traces captured to read back from Sentry.", parts: [] };
  }
  const expectedSpans = new Map<string, Span>();
  for (const s of spans) if (aiTraces.has(s.trace_id)) expectedSpans.set(spanKey(s.trace_id, s.span_id), s);
  const modelCalls = new Map<string, Span>();
  for (const s of spans) if (isModelCallSpan(s)) modelCalls.set(s.span_id, s);
  // conversation-on-ai-spans requires the id on AI spans only, so ids on other spans aren't expected.
  const conversationPairs = new Map<string, { trace: string; conversation: string }>();
  for (const s of spans.filter(isAiSpan)) {
    const conversation = s.data["gen_ai.conversation.id"];
    if (typeof conversation === "string" && conversation !== "") {
      conversationPairs.set(`${s.trace_id} ${conversation}`, { trace: s.trace_id, conversation });
    }
  }
  const events = capture.events ?? [];

  const parsed = parseSentryDsn(liveDsnRaw);
  const org = process.env.SENTRY_ORG || "sentry-developer-experience";
  const hostBase = parsed.host.startsWith("o") && parsed.host.includes(".ingest.")
    ? parsed.host.replace(/^[^.]+\.ingest\./, "")
    : parsed.host;
  const apiOrigin = (options.apiBaseUrl ?? process.env.SENTRY_BASE_URL ?? `https://${hostBase}`).replace(/\/+$/, "");
  const attempts = options.attempts ?? READBACK_ATTEMPTS;
  let denied = false;

  // GET /api/0/organizations/<org>/events/ (Discover), the endpoint behind the trace and AI views.
  const query = async (dataset: string, fields: string[], search: string): Promise<Array<Record<string, unknown>>> => {
    const params = new URLSearchParams({ dataset, project: parsed.projectId, statsPeriod: "1h", per_page: "100", query: search });
    for (const f of fields) params.append("field", f);
    const res = await fetch(`${apiOrigin}/api/0/organizations/${encodeURIComponent(org)}/events/?${params}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) denied = true;
    if (!res.ok) throw new Error(`Sentry API returned HTTP ${res.status} for dataset=${dataset}`);
    return ((await res.json()) as { data?: Array<Record<string, unknown>> }).data ?? [];
  };
  const chunks = <T,>(xs: T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += 50) out.push(xs.slice(i, i + 50));
    return out;
  };

  // Discover returned only 5 of 32 spans with id:[...] or trace:[...].
  // An exact trace filter found all 32. Keep the ID batches for traces larger than one page.
  function* spanQueries(items: Iterable<Span>) {
    for (const [trace, group] of Map.groupBy(items, (s) => s.trace_id)) {
      for (const batch of chunks(group)) yield `trace:${trace} id:${searchList(batch.map((s) => s.span_id))}`;
    }
  }

  const stored: StoredSpans = new Map();
  let usage: ReturnType<typeof compareUsage> | undefined;
  const readers: Partial<Record<LiveReadbackPart["part"], () => Promise<LiveReadbackPart>>> = {
    spans: async () => {
      stored.clear();
      const fields = [...outcomeFields];
      if (options.checkTranscript) fields.push("gen_ai.input.messages");
      if (options.routing) fields.push("gen_ai.output.messages");
      for (const search of spanQueries(expectedSpans.values())) {
        for (const row of await query("spans", fields, search)) {
          const key = spanKey(String(row.trace), String(row.id));
          const source = expectedSpans.get(key);
          if (source) stored.set(key, storedSpan(row, source, options.routing));
        }
      }
      const missing = [...expectedSpans].filter(([key]) => !stored.has(key)).map(([, s]) => s.span_id);
      return missing.length === 0
        ? { part: "spans", ok: true, detail: `all ${expectedSpans.size} captured span(s) of ${aiTraces.size} AI trace(s)` }
        : {
            part: "spans",
            ok: false,
            detail: `Search returned ${stored.size} of ${expectedSpans.size} captured spans. Missing IDs ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}. Compare accepted and indexed spans in project stats`,
          };
    },
    "model-calls": async () => {
      const fields = [
        "id",
        "gen_ai.provider.name",
        "gen_ai.request.model",
        "gen_ai.response.model",
        "gen_ai.usage.input_tokens",
        "gen_ai.usage.output_tokens",
        "gen_ai.cost.total_tokens",
      ];
      const rows = new Map<string, Record<string, unknown>>();
      for (const search of spanQueries(modelCalls.values())) {
        for (const r of await query("spans", fields, search)) rows.set(String(r.id), r);
      }
      const positive = (v: unknown) => isStoredNumber(v) && (v as number) > 0;
      // The same rules as model-calls-complete (contracts.md), on what Sentry stored, plus Sentry's cost.
      const problems: string[] = [];
      for (const [id, span] of modelCalls) {
        const r = rows.get(id);
        if (!r) {
          problems.push(`${id} missing from search`);
          continue;
        }
        const missing: string[] = [];
        if (!r["gen_ai.provider.name"]) missing.push("provider");
        if (!r["gen_ai.request.model"]) missing.push("request model");
        if (!isErrorStatus(span)) {
          if (!r["gen_ai.response.model"]) missing.push("response model");
          if (!positive(r["gen_ai.usage.input_tokens"])) missing.push("input tokens");
          if (!isEmbeddingsSpan(span) && !positive(r["gen_ai.usage.output_tokens"])) missing.push("output tokens");
          if (!positive(r["gen_ai.cost.total_tokens"])) missing.push("cost");
        }
        if (missing.length > 0) problems.push(`${id} has no ${missing.join(", ")}`);
      }
      const values = [...rows.values()];
      const cost = values.reduce((sum, r) => sum + Number(r["gen_ai.cost.total_tokens"] ?? 0), 0);
      if (options.usage && problems.length === 0) usage = compareUsage(options.usage, values);
      return problems.length === 0
        ? { part: "model-calls", ok: true, detail: `${modelCalls.size} model call(s) with model, tokens and cost ($${cost.toFixed(6)})` }
        : { part: "model-calls", ok: false, detail: problems.join(", ") };
    },
    conversations: async () => {
      const found = new Set<string>();
      for (const trace of new Set([...conversationPairs.values()].map((p) => p.trace))) {
        const rows = await query(
          "spans",
          ["trace", "gen_ai.conversation.id", "count()"],
          `trace:${trace} has:gen_ai.conversation.id`,
        );
        for (const r of rows) found.add(`${String(r.trace ?? "")} ${String(r["gen_ai.conversation.id"] ?? "")}`);
      }
      const missing = [...conversationPairs].filter(([key]) => !found.has(key)).map(([, p]) => `${p.conversation} on ${p.trace}`);
      return missing.length === 0
        ? { part: "conversations", ok: true, detail: `${conversationPairs.size} (trace, conversation id) pair(s)` }
        : { part: "conversations", ok: false, detail: `not found: ${missing.join(", ")}` };
    },
    errors: async () => {
      const unidentified = events.filter((ev) => !ev.event_id || !ev.trace_id).length;
      if (unidentified > 0) {
        return { part: "errors", ok: false, detail: `${unidentified} captured error event(s) without an event id or trace id` };
      }
      const want = new Map(events.map((ev) => [ev.event_id!.replaceAll("-", "").toLowerCase(), ev.trace_id!]));
      const stored = new Map<string, string>();
      for (const ids of chunks([...want.keys()])) {
        for (const r of await query("errors", ["id", "trace"], `id:${searchList(ids)}`)) {
          stored.set(String(r.id), String(r.trace ?? ""));
        }
      }
      const problems = [...want].flatMap(([id, trace]) => {
        if (!stored.has(id)) return [`${id} missing from search`];
        return stored.get(id) !== trace ? [`${id} on trace ${stored.get(id) || "(none)"}, sent on ${trace}`] : [];
      });
      return problems.length === 0
        ? { part: "errors", ok: true, detail: `${want.size} error event(s) on their traces` }
        : { part: "errors", ok: false, detail: problems.join(", ") };
    },
  };

  const tree = buildSpanTree(spans, [], [], { turnJoinAttribute: options.turnJoinAttribute });
  let frontend: ReturnType<typeof replayConversation> | undefined;
  let compared = false;
  if (options.turns?.length) {
    const groups = bindTurns(tree, options.turns);
    readers["conversation-api"] = async () => {
      const part = "conversation-api";
      if (!groups) {
        compared = true;
        return { part, ok: false, detail: "Cannot bind app turns to captured conversations" };
      }
      const params = new URLSearchParams({ project: parsed.projectId, statsPeriod: "1h" });
      const batch = [];
      const details = [];
      for (const [id, turns] of groups) {
        const res = await fetch(`${apiOrigin}/api/0/organizations/${encodeURIComponent(org)}/agents/conversations/${encodeURIComponent(id)}/?${params}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 401 || res.status === 403) denied = true;
        if (!res.ok) return { part, ok: false, detail: `HTTP ${res.status}` };
        const body = await res.json().catch(() => null);
        const found = Array.isArray(body?.spans) && compareTurns(turns, body.spans);
        if (!found) return { part, ok: false, detail: "Missing turn in the conversation" };
        if (!found.ok) {
          compared = true;
          return { part, ok: false, detail: found.detail };
        }
        details.push(found.detail);
        batch.push({ spans: body.spans, turns: turns.map(t => t.expected) });
      }
      if (options.frontendDir) frontend = replayConversation(options.frontendDir, batch);
      return { part, ok: true, detail: details.join(", ") };
    };
  }

  const results = new Map<LiveReadbackPart["part"], LiveReadbackPart>();
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await waitForIndex(attempt - 1, options.retryDelayMs);
    for (const [name, read] of Object.entries(readers) as Array<[LiveReadbackPart["part"], () => Promise<LiveReadbackPart>]>) {
      if (results.get(name)?.ok || (name === "conversation-api" && compared)) continue;
      try {
        results.set(name, await read());
      } catch (err) {
        results.set(name, { part: name, ok: false, detail: err instanceof Error ? err.message : String(err) });
      }
    }
    if (denied || [...results.values()].every(r => r.ok || (r.part === "conversation-api" && compared))) break;
  }
  const parts = [...results.values()];
  const failed = parts.filter((p) => !p.ok);
  const detail =
    failed.length === 0
      ? `Sentry stored ${parts.map((p) => `${p.part}: ${p.detail}`).join("; ")}.`
      : `Sentry readback failed: ${failed.map((p) => `${p.part}: ${p.detail}`).join("; ")}.`;
  const signals = new Map<string, HostedOutcome>();
  const logHasId = async (trace: string, id: string, expected: string) => {
    const params = new URLSearchParams({ trace_id: trace, item_type: "logs" });
    const response = await fetch(`${apiOrigin}/api/0/projects/${encodeURIComponent(org)}/${parsed.projectId}/trace-items/${encodeURIComponent(id)}/?${params}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return false;
    const item = await response.json();
    return item?.itemId === id && Array.isArray(item.attributes) &&
      item.attributes.some((a: Record<string, unknown>) => a.name === "gen_ai.conversation.id" && a.value === expected);
  };
  for (const dataset of ["errors", "logs"] as const) {
    const records = dataset === "errors" ? events : capture.logs;
    if (!records?.length) continue;
    const id = dataset + "-carry-conversation";
    const { signals: scoped, unbound } = turnSignals(tree, records);
    if (denied || !scoped.length || !results.get("conversations")?.ok) {
      signals.set(id, { status: "inconclusive", detail: "No verified turn to compare." });
      continue;
    }
    try {
      const outcome = await searchSignals(dataset, scoped, query, logHasId);
      if (unbound) {
        if (outcome.status === "pass") outcome.status = "inconclusive";
        outcome.detail += `. ${unbound} ${dataset} may belong to a turn but lack a matching trace.`;
      }
      signals.set(id, outcome);
    } catch {
      signals.set(id, { status: "inconclusive", detail: `Could not query ${dataset} by trace and conversation ID.` });
    }
  }
  return { ok: failed.length === 0, detail, parts, frontend, usage, signals, stored: results.get("spans")?.ok ? stored : undefined };
}

export function readExtraRecordedCalls(filePath: string): RecordedHttpCall[] {
  if (!fs.existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: RecordedHttpCall[] = [];
  for (const item of parsed) {
    const rec = asPlainObj(item);
    if (!rec) continue;
    if (
      typeof rec.upstream !== "string" ||
      rec.upstream === "" ||
      typeof rec.method !== "string" ||
      rec.method === "" ||
      typeof rec.path !== "string" ||
      rec.path === "" ||
      typeof rec.status !== "number" ||
      !Number.isFinite(rec.status)
    ) {
      continue;
    }
    const rawHeaders = asPlainObj(rec.headers) ?? {};
    const stringHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined && v !== null) {
        stringHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
      }
    }
    const jsonBody = asPlainObj(rec.jsonBody);
    out.push({
      seq: typeof rec.seq === "number" && Number.isFinite(rec.seq) ? rec.seq : out.length + 1,
      time: typeof rec.time === "string" ? rec.time : new Date().toISOString(),
      upstream: rec.upstream,
      method: rec.method,
      path: rec.path,
      targetUrl: redactSensitiveUrl(typeof rec.targetUrl === "string" ? rec.targetUrl : rec.path),
      headers: redactSensitiveHeaders(stringHeaders),
      rawBody: typeof rec.rawBody === "string" ? rec.rawBody : "",
      ...(jsonBody ? { jsonBody } : {}),
      status: rec.status,
      ...(typeof rec.responseText === "string" ? { responseText: rec.responseText } : {}),
      costUsd: typeof rec.costUsd === "number" && Number.isFinite(rec.costUsd) ? rec.costUsd : 0,
      ...(typeof rec.inputTokens === "number" ? { inputTokens: rec.inputTokens } : {}),
      ...(typeof rec.outputTokens === "number" ? { outputTokens: rec.outputTokens } : {}),
      ...(typeof rec.blocked === "boolean" ? { blocked: rec.blocked } : {}),
      ...(typeof rec.strictMiss === "boolean" ? { strictMiss: rec.strictMiss } : {}),
    });
  }
  return out;
}

// Upstreams named after an emulated service. Every other upstream is a model API.
const SERVICE_UPSTREAMS = new Set(["slack", "github", "sentry"]);

export async function checkCell(
  cellArg: string,
  options: CheckRunOptions,
): Promise<CellRunSummary> {
  const repoRoot = options.repoRoot ?? repoRootDir();
  const cellDir = resolveCellDir(cellArg, repoRoot);
  const cellRel = path.relative(repoRoot, cellDir).replaceAll(path.sep, "/");
  const cellId = cellRel.startsWith("examples/") ? cellRel.slice("examples/".length) : cellRel;

  console.log(`\n=== Checking ${cellRel} (mode: ${options.mode}) ===`);
  const installDoctor = doctorInstall(cellDir, { latest: options.latest, repoRoot });
  if (options.details || !installDoctor.ok) console.log(formatDoctorReport(installDoctor));
  if (!installDoctor.ok) {
    const problems = installDoctor.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
    throw new Error(`doctor install failed for ${cellRel}. ${problems.join("; ")}`);
  }

  const manifest = loadExampleManifest(cellDir, repoRoot);
  const ledger = manifest.ledger ?? [];
  if (options.mode === "emulated" && manifest.ci === "live-only") {
    throw new Error(`${cellRel} is marked ci: live-only and cannot run in emulated mode.`);
  }

  if (manifest.parallel && options.mode === "emulated" && !options.scenario) {
    const names = Object.values(manifest.scenarios).filter(s => !s.modes || s.modes.includes("emulated")).map(s => s.name);
    const evaluations = await runScenariosInParallel(cellRel, names, options);
    return reportCell({ cellRel, options, ledger, sdkVersion: installDoctor.resolvedSdkVersion, evaluations, totalCostUsd: 0, blocked: false });
  }

  const emulateConfig = options.mode === "emulated" ? loadEmulateYaml(cellDir) : {};
  const liveDsnRaw =
    process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || undefined;
  if (options.mode === "live") {
    if (!process.env.OPENROUTER_API_KEY) {
      throw new Error("Live mode requires OPENROUTER_API_KEY in the environment.");
    }
    if (!liveDsnRaw) {
      throw new Error(
        "Live mode requires SENTRY_DSN or NEXT_PUBLIC_SENTRY_DSN pointing to the cell's Sentry project.",
      );
    }
  }

  // Local accepts SDK envelopes. Live forwarding and OTLP still need the proxy.
  const proxy = options.mode === "live" || manifest.transport === "otlp"
    ? new LocalReceiver(options.mode === "live" ? { forwardDsn: liveDsnRaw } : {})
    : undefined;
  const realServices = options.mode === "live" && manifest.ci === "live-only";
  for (const name of Object.keys(manifest.upstreams)) {
    if (SERVICE_UPSTREAMS.has(name) && !realServices && !manifest.emulate.includes(name)) {
      throw new Error(`${cellRel} calls ${name}, which is not a model API, so example.yaml must list it under emulate:.`);
    }
  }
  const emulatedServices =
    options.mode === "emulated"
      ? manifest.emulate
      : realServices
        ? []
        : manifest.emulate.filter((s) => s !== "ai");
  const emulateHarness =
    options.mode === "emulated" || emulatedServices.length > 0
      ? new EmulateHarness({
          services: emulatedServices,
          emulateModel: options.mode === "emulated",
          isOpenRouter:
            Object.values(manifest.upstreams).some((u) => u.url.includes("openrouter.ai")) ||
            Object.keys(manifest.upstreams).length === 0,
          ...loadEmulateSeeds(cellDir),
        })
      : null;

  const passThroughs = new Map<string, LivePassThrough>();
  const sharedBudget = new SpendBudget(options.maxCostUsd ?? 1.0);
  if (options.mode === "live") {
    const upstreamEntries =
      Object.keys(manifest.upstreams).length > 0
        ? Object.entries(manifest.upstreams)
        : [["openrouter", { name: "openrouter", env: "MODEL_BASE_URL", url: "https://openrouter.ai/api/v1" }] as const];
    for (const [name, u] of upstreamEntries) {
      if (SERVICE_UPSTREAMS.has(name) && !realServices) continue;
      passThroughs.set(
        name,
        new LivePassThrough({
          upstreamName: name,
          targetBaseUrl: u.url,
          budget: sharedBudget,
        }),
      );
    }
  }

  await proxy?.start();
  if (emulateHarness) await emulateHarness.start();
  for (const pt of passThroughs.values()) await pt.start();
  const serviceUrls: Record<string, string | undefined> = {
    slack: emulateHarness?.slackBaseUrl,
    github: emulateHarness?.githubBaseUrl,
    sentry: emulateHarness?.sentryBaseUrl,
  };

  const rowChecks = new Set(loadContracts().rowsById.get(manifest.row)?.checks.map(c => c.id));
  const evaluations: CellRunSummary["scenarios"] = [];
  let totalCostUsd = 0;
  let anyBlocked = false;

  try {
    const scenariosToRun = Object.values(manifest.scenarios).filter((s) => {
      if (options.scenario && s.name !== options.scenario) return false;
      if (s.modes && !s.modes.includes(options.mode)) return false;
      return true;
    });

    if (scenariosToRun.length === 0) {
      throw new Error(
        options.scenario
          ? `No runnable scenario matching "${options.scenario}" for mode "${options.mode}"`
          : `No scenarios runnable in mode "${options.mode}"`,
      );
    }

    const runsRoot = options.runsDir ?? path.join(repoRoot, "runs");

    for (const scenario of scenariosToRun) {
      console.log(`\n--- Scenario: ${scenario.name} (expected turns: ${scenario.turns}) ---`);
      const runId = `${cellId}:${scenario.name}:${Date.now()}`;
      const runDir = path.join(runsRoot, cellRel, scenario.name);
      fs.mkdirSync(runDir, { recursive: true });
      const capturePath = path.join(runDir, "capture.ndjson");
      const resultsPath = path.join(runDir, "results.json");
      const callsPath = path.join(runDir, "calls.json");

      await using resources = new AsyncDisposableStack();
      const receiver = proxy
        ? proxy.registerRun(runId, capturePath)
        : resources.use(await startSentryLocal(runId, capturePath));
      const { dsn, baseUrl: receiverUrl } = receiver;

      let expectedRuleIds: string[] = [];
      if (emulateHarness) await emulateHarness.resetForScenario();
      if (emulateHarness?.emulatesModel) {
        const rulePayload = emulateConfig[scenario.name];
        if (!rulePayload) {
          throw new Error(`emulate.yaml has no entry for scenario "${scenario.name}"`);
        }
        await emulateHarness.loadScenarioRules(rulePayload);
        expectedRuleIds = rulePayload.rules
          .map((r: Record<string, unknown>) => (typeof r.id === "string" ? r.id : ""))
          .filter(Boolean);
      }

      const passThroughUrls: Record<string, string> = {};
      for (const [name, pt] of passThroughs.entries()) {
        pt.resetScenarioState();
        passThroughUrls[name] = pt.baseUrl;
      }

      const childEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) childEnv[k] = v;
      }
      childEnv.SENTRY_DSN = dsn;
      childEnv.NEXT_PUBLIC_SENTRY_DSN = dsn;
      childEnv.SENTRY_LARAVEL_DSN = dsn;
      if (manifest.row === "rag") childEnv.DATABASE_URL = await startPgvector(resources);
      if ("otlpEndpoint" in receiver) {
        childEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = receiver.otlpEndpoint;
        childEnv.OTEL_EXPORTER_OTLP_TRACES_HEADERS = receiver.otlpHeaders;
      } else {
        delete childEnv.SENTRY_SPOTLIGHT;
        delete childEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
        delete childEnv.OTEL_EXPORTER_OTLP_TRACES_HEADERS;
      }

      const upstreamEnvs: string[] = [];
      if (Object.keys(manifest.upstreams).length > 0) {
        for (const [name, u] of Object.entries(manifest.upstreams)) {
          if (SERVICE_UPSTREAMS.has(name) && !realServices) {
            childEnv[u.env] = serviceUrls[name]!;
            continue;
          }
          upstreamEnvs.push(u.env);
          childEnv[u.env] = options.mode === "emulated" ? emulateHarness!.modelBaseUrl : passThroughUrls[name];
        }
      } else {
        upstreamEnvs.push("MODEL_BASE_URL");
        childEnv.MODEL_BASE_URL =
          options.mode === "emulated"
            ? emulateHarness!.modelBaseUrl
            : Object.values(passThroughUrls)[0];
      }

      if (options.mode === "emulated") {
        childEnv.OPENROUTER_API_KEY = "emulate";
        childEnv.OPENAI_API_KEY = "emulate";
        childEnv.ANTHROPIC_API_KEY = "emulate";
      }
      if (serviceUrls.slack) childEnv.SLACK_API_BASE_URL = serviceUrls.slack;
      if (serviceUrls.github) childEnv.GITHUB_API_URL = serviceUrls.github;
      const extraCallsTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "checker-extra-calls-"));
      const extraCallsPath = path.join(extraCallsTmpDir, "extra-calls.json");
      childEnv.CHECKER_EXTRA_CALLS_FILE = extraCallsPath;
      const evidencePath = path.join(extraCallsTmpDir, "evidence.ndjson");
      childEnv.CHECKER_EVIDENCE_FILE = evidencePath;
      let evidence: Evidence;
      // The capture so far, one JSON line per item, for scenarios that assert on what was sent.
      childEnv.CHECKER_CAPTURE_FILE = capturePath;

      let execResult: { exitCode: number | null; stdout: string; stderr: string };
      let capture: ScenarioCapture;
      let extraCalls: RecordedHttpCall[] = [];
      try {
        const preRunDoctor = await doctorRun({
          mode: options.mode,
          receiverUrl,
          emulateUrl: emulateHarness?.emulatesModel ? emulateHarness.modelBaseUrl : undefined,
          expectedRuleIds,
          passThroughUrls,
          childEnv,
          upstreamEnvs,
        });
        if (!preRunDoctor.ok) {
          console.log("doctor (run) failed:");
          console.log(formatDoctorReport(preRunDoctor));
          throw new Error(`doctor run failed before scenario "${scenario.name}"`);
        }

        execResult = await runShellCommand(scenario.run, cellDir, childEnv);
        capture = await receiver.finish();
        extraCalls = readExtraRecordedCalls(extraCallsPath);
        evidence = readEvidence(evidencePath, manifest, scenario);
      } finally {
        fs.rmSync(extraCallsTmpDir, { recursive: true, force: true });
      }

      const harnessCalls: RecordedHttpCall[] = [
        ...(emulateHarness?.getRecordedCalls() ?? []),
        ...[...passThroughs.values()].flatMap((pt) => pt.getRecordedCalls()),
      ];
      const recordedCalls: RecordedHttpCall[] = [...harnessCalls, ...extraCalls];

      fs.writeFileSync(callsPath, `${JSON.stringify(recordedCalls, null, 2)}\n`, "utf8");

      const strictMisses = recordedCalls.filter((c) => c.strictMiss);
      if (strictMisses.length > 0) {
        console.error(
          `STRICT MODE MISSES (${strictMisses.length}) in scenario "${scenario.name}":`,
        );
        for (const miss of strictMisses) {
          console.error(miss.responseText ?? "(empty 400)");
        }
      }

      const scenarioCost = recordedCalls.reduce((sum, c) => sum + c.costUsd, 0);
      totalCostUsd += scenarioCost;
      const blocked = sharedBudget.blocked;
      if (blocked) anyBlocked = true;

      const inferenceCalls = recordedCalls.filter(isModelInferenceCall);
      const didHappen = execResult.exitCode === 0 && inferenceCalls.length > 0;

      let serverScrubReadback: ServerScrubReadback | undefined;
      const probes = manifest.privacy.filter(p => p.pattern === "pii-redaction" && p.on === scenario.name);
      if (options.mode === "live" && probes.length && liveDsnRaw) {
        const seededValues = probes.flatMap(p => p.seeded ?? []);
        serverScrubReadback = await verifyServerScrubbingReadback(
          liveDsnRaw,
          capture,
          seededValues,
          { project: manifest.sentryProject },
        );
      }

      const evaluation = evaluateScenario(
        {
          cell: cellId,
          manifest,
          scenarioName: scenario.name,
          mode: options.mode,
          capture,
          recordedCalls,
          evidence,
          ...(serverScrubReadback ? { serverScrubReadback } : {}),
        },
        {
          didHappen,
          blocked,
          exitCode: execResult.exitCode,
          recordedModelCalls: inferenceCalls.length,
          strictModeMisses: strictMisses.length,
          costUsd: Number(scenarioCost.toFixed(6)),
        },
      );

      // A user who opted out sends nothing, so there is nothing to read back.
      const sendsNothing = manifest.privacy.some(
        (p) => p.pattern === "drop-opted-out" && p.off === scenario.name,
      );
      let stored: StoredSpans | undefined;
      if (options.mode === "live" && liveDsnRaw && evaluation.didHappen && !sendsNothing) {
        const turns = evidence.records.filter(r => r.kind === "turn");
        const readback = await verifyLiveTracesInSentry(liveDsnRaw, capture, {
          usage: providerUsage(recordedCalls), turns, frontendDir: process.env.SENTRY_FRONTEND_DIR,
          routing: evidence.records.some(r => r.kind === "decision") ? manifest.routing : undefined,
          turnJoinAttribute: loadContracts().rowsById.get(manifest.row)?.turnJoinAttribute,
          checkTranscript: evaluation.checks.some(c => c.id === "transcript-has-user-message" && c.status !== "skipped"),
        });
        stored = readback.stored;
        for (const check of evaluation.checks) {
          const signal = readback.signals?.get(check.id);
          if (signal) check.hosted = signal;
        }
        const usage = evaluation.checks.find(c => c.id === "provider-usage");
        if (usage && readback.usage) {
          usage.hosted = { status: readback.usage.ok ? "pass" : "gap", detail: readback.usage.detail };
        }
        const conversation = readback.parts.find(p => p.part === "conversation-api");
        const text = evaluation.checks.find(c => c.id === "conversation-text");
        if (conversation && text) text.hosted = { status: conversation.ok ? "pass" : "gap", detail: conversation.detail };
        evaluation.checks.push({
          id: "live-sentry-readback",
          level: "required",
          status: readback.ok ? "pass" : "fail",
          expectedFailure: false,
          detail: readback.detail,
          spanIds: [],
        });
        if (!readback.ok) {
          evaluation.unexpectedFailures.push("live-sentry-readback");
          evaluation.passed = false;
        }
        if (turns.length) {
          const frontend = readback.frontend;
          const id = "conversations-frontend";
          const formatGap = manifest.expectedFailures.find(f => f.frontend === "blank-reply");
          const expectedFailure = Boolean(formatGap && (frontend?.blankReply || frontend?.ok));
          evaluation.checks.push({
            id, hostedOnly: true, level: "required", expectedFailure,
            ledgerId: expectedFailure ? formatGap?.ledger : undefined,
            status: !frontend ? "skipped" : frontend.ok ? "pass" : "fail",
            detail: frontend?.detail ?? "Requires a matching Conversations API response and SENTRY_FRONTEND_DIR.",
            spanIds: [],
          });
          if (expectedFailure && frontend?.ok) evaluation.unexpectedPasses.push(id);
          if (frontend && !frontend.ok && !expectedFailure) {
            evaluation.unexpectedFailures.push(id);
            evaluation.passed = false;
          }
        }
      }

      attachOutcomes(evaluation, manifest, capture.spans, ledger, stored, evidence.records);
      const report = { ...evaluation, verification: verification(evaluation) };
      fs.writeFileSync(resultsPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      evaluations.push(report);

      if (execResult.exitCode !== 0) {
        console.error(`Scenario command exited with ${execResult.exitCode}:`);
        if (execResult.stdout.trim()) console.error(execResult.stdout.trim());
        if (execResult.stderr.trim()) console.error(execResult.stderr.trim());
      }

      const { checks, unexpectedFailures, unexpectedPasses, inconclusiveChecks } = evaluation;
      const needAction = [...unexpectedFailures, ...unexpectedPasses, ...inconclusiveChecks].map(id => id.replace("hosted/", ""));
      if (options.details) console.log(formatResultsTable(checks));
      else if (!evaluation.passed) console.log(formatResultsTable(checks.filter(c => needAction.includes(c.id))));
      else {
        for (const check of evaluation.checks) {
          if (check.status === "pass" && (check.observation || check.id === "seeded-values-absent" ||
              check.id === "opted-out-sends-nothing" || rowChecks.has(check.id))) {
            console.log(`  ${check.id}  ${check.detail}`);
          }
        }
      }

      if (!evaluation.didHappen || !evaluation.passed) {
        console.log("Re-running doctor (run) after failure/inconclusive:");
        const postDoctor = await doctorRun({
          mode: options.mode,
          receiverUrl,
          emulateUrl: emulateHarness?.emulatesModel ? emulateHarness.modelBaseUrl : undefined,
          expectedRuleIds,
          passThroughUrls,
          childEnv,
          upstreamEnvs,
        });
        console.log(formatDoctorReport(postDoctor));
      }

      if (options.mode === "live" && liveDsnRaw) {
        const parsed = parseSentryDsn(liveDsnRaw);
        const traceIds = [...new Set(capture.spans.map((s) => s.trace_id))];
        const convIds = [
          ...new Set(
            capture.spans
              .map((s) => s.data["gen_ai.conversation.id"])
              .filter((v): v is string => typeof v === "string" && v !== ""),
          ),
        ];
        console.log(`Live cost ($${scenarioCost.toFixed(6)}), Sentry projectId=${parsed.projectId}`);
        if (traceIds.length > 0) console.log(`  Trace IDs: ${traceIds.join(", ")}`);
        if (convIds.length > 0) console.log(`  Conversation IDs: ${convIds.join(", ")}`);
        if (evidence.records.some(r => r.kind === "turn") && !process.env.SENTRY_BASE_URL && parsed.host.endsWith(".sentry.io")) {
          const org = process.env.SENTRY_ORG || "sentry-developer-experience";
          for (const id of convIds) {
            console.log(`  Open transcript: https://${org}.sentry.io/explore/agents/conversations/${encodeURIComponent(id)}/?project=${parsed.projectId}&statsPeriod=14d`);
          }
        }
        if (capture.forwardingErrors.length > 0) {
          console.error(`  Forwarding errors: ${capture.forwardingErrors.join("; ")}`);
        }
      }
    }
  } finally {
    await proxy?.stop();
    if (emulateHarness) await emulateHarness.close();
    for (const pt of passThroughs.values()) await pt.stop();
  }

  return reportCell({ cellRel, options, ledger, sdkVersion: installDoctor.resolvedSdkVersion, evaluations, totalCostUsd, blocked: anyBlocked });
}

/** Each scenario gets its own checker process, so it has its own emulators and receiver. */
async function runScenariosInParallel(cellRel: string, scenarios: string[], options: CheckRunOptions) {
  const cellRuns = path.join(repoRootDir(), "runs", cellRel);
  const flags = [...(options.details ? ["--details"] : []), ...(options.latest ? ["--latest"] : [])];
  const runs = await Promise.all(scenarios.map(async (scenario) => {
    const resultsPath = path.join(cellRuns, scenario, "results.json");
    fs.rmSync(resultsPath, { force: true });
    const cli = path.join(import.meta.dirname, "cli.ts");
    const child = spawn(process.execPath, [cli, "check", cellRel, "--scenario", scenario, ...flags], { stdio: ["ignore", "pipe", "pipe"] });
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
    const [exitCode] = await once(child, "close");
    process.stdout.write(Buffer.concat(output));
    return { scenario, resultsPath, exitCode };
  }));
  // Each process wrote a summary of its own scenario. Only the one for the whole cell may stay.
  fs.rmSync(path.join(cellRuns, "summary.json"), { force: true });
  return runs.map(({ scenario, resultsPath, exitCode }) => {
    const results = fs.existsSync(resultsPath)
      ? (JSON.parse(fs.readFileSync(resultsPath, "utf8")) as CellRunSummary["scenarios"][number])
      : undefined;
    if (!results || (results.passed && exitCode !== 0)) {
      throw new Error(`The checker for scenario "${scenario}" stopped with exit code ${exitCode}`);
    }
    return results;
  });
}

function reportCell({ cellRel, options, ledger, sdkVersion, evaluations, totalCostUsd, blocked }: {
  cellRel: string;
  options: CheckRunOptions;
  ledger: NonNullable<ExampleManifest["ledger"]>;
  sdkVersion?: string;
  evaluations: CellRunSummary["scenarios"];
  totalCostUsd: number;
  blocked: boolean;
}): CellRunSummary {
  const summary: CellRunSummary = {
    cell: cellRel.replace(/^examples\//, ""),
    mode: options.mode,
    sdkVersion,
    fullRun: !options.scenario,
    passed: evaluations.every((e) => e.passed),
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    blocked,
    scenarios: evaluations,
    recoveredChecks: options.scenario || options.mode === "live" ? [] : recoveredChecks(evaluations),
  };

  const summaryPath = path.join(options.runsDir ?? path.join(options.repoRoot ?? repoRootDir(), "runs"), cellRel, "summary.json");
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  console.log("\nScenario | App action | Capture | Hosted checks | Transcript replay | Reference checks");
  for (const { scenario, verification: v } of evaluations) {
    console.log([scenario, v.action, v.capture, v.hosted, v.transcript, v.reference].join(" | "));
  }
  if (summary.recoveredChecks.length > 0) {
    console.log(`Now passing, so their expected failures can go: ${summary.recoveredChecks.join(", ")}`);
  }
  if (options.details) {
    const gaps = new Set(evaluations.flatMap(s => s.checks.filter(c => c.expectedFailure && c.status === "fail").map(c => c.ledgerId)));
    for (const entry of ledger.filter(e => gaps.has(e.id))) {
      console.log(`  ${entry.id} (check ${entry.class} · ${entry.owner}) ${entry.why}`);
    }
  } else {
    console.log("Use --details for individual checks, app code and where to investigate.");
  }
  // Agents often keep only the end of the output, so the last line names what failed.
  const failed = evaluations.filter((e) => !e.passed).map((e) => {
    const checks = [...e.unexpectedFailures, ...e.inconclusiveChecks];
    return `${e.scenario}: ${e.didHappen ? checks.join(", ") : "the app did not finish what the scenario asks"}`;
  });
  console.log(
    `\nRegression checks for ${cellRel}: ${summary.passed ? "PASS" : "FAIL"} (${evaluations.length} scenarios${options.mode === "live" ? `, cost=$${summary.totalCostUsd.toFixed(6)}` : ""})${failed.length ? `. Failed: ${failed.join("; ")}` : ""}`,
  );

  return summary;
}

export async function checkAll(options: Omit<CheckRunOptions, "scenario">): Promise<CellRunSummary[]> {
  const repoRoot = options.repoRoot ?? repoRootDir();
  const cells = discoverCells(repoRoot).filter((c) =>
    options.mode === "emulated" ? c.manifest.ci === "emulated" : true,
  );
  if (cells.length === 0) {
    throw new Error(`No cells found for mode "${options.mode}"`);
  }
  const summaries: CellRunSummary[] = [];
  for (const cell of cells) {
    summaries.push(await checkCell(cell.relPath, options));
  }
  return summaries;
}
