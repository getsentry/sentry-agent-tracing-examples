export interface SpanLink {
  trace_id: string;
  span_id: string;
  attributes?: Record<string, unknown>;
}

export interface CapturedSpan {
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  op: string;
  description?: string;
  start_timestamp: number;
  timestamp: number;
  data: Record<string, unknown>;
  tags?: Record<string, unknown>;
  status?: string;
  is_segment?: boolean;
  links?: SpanLink[];
  user?: Record<string, unknown>;
  source: "span.v2" | "transaction" | "otlp";
}

export interface CapturedEvent {
  event_id?: string;
  timestamp?: number;
  level?: string;
  message?: string;
  exception_values?: Array<{ type?: string; value?: string }>;
  tags: Record<string, string>;
  trace_id?: string;
  span_id?: string;
  user?: Record<string, unknown>;
  breadcrumbs?: unknown[];
  extra?: Record<string, unknown>;
}

export interface CapturedLog {
  timestamp?: number;
  trace_id?: string;
  span_id?: string;
  severity_text?: string;
  severity_number?: number;
  body?: string;
  attributes: Record<string, unknown>;
}

export interface CapturedCheckIn {
  check_in_id?: string;
  monitor_slug?: string;
  status?: string;
  duration?: number;
  trace_id?: string;
}

export interface CaptureLine {
  receivedAt: string;
  kind: "envelope" | "otlp";
  project: string;
  rawUtf8: string;
  spans: CapturedSpan[];
  events: CapturedEvent[];
  logs: CapturedLog[];
  checkIns: CapturedCheckIn[];
  failures: string[];
}

export interface RecordedHttpCall {
  seq: number;
  time: string;
  upstream: string;
  method: string;
  path: string;
  targetUrl: string;
  headers: Record<string, string>;
  rawBody: string;
  jsonBody?: Record<string, unknown>;
  status: number;
  responseText?: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
  strictMiss?: boolean;
  blocked?: boolean;
}

export interface ScenarioCapture {
  spans: CapturedSpan[];
  events: CapturedEvent[];
  logs: CapturedLog[];
  checkIns: CapturedCheckIn[];
  rawTexts: string[];
  failures: string[];
  forwardingErrors: string[];
}
