import { appendFileSync } from "node:fs";
import { parseEnvelopeBuffer } from "./envelope-parser.ts";
import type { CaptureLine, ScenarioCapture } from "./types.ts";

export function emptyCapture(): ScenarioCapture {
  return { spans: [], events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] };
}

export function envelopeLine(bytes: Buffer, project: string): CaptureLine {
  return {
    receivedAt: new Date().toISOString(),
    kind: "envelope",
    project,
    rawUtf8: bytes.toString("utf8"),
    ...parseEnvelopeBuffer(bytes),
  };
}

export function appendCapture(capture: ScenarioCapture, line: CaptureLine, file?: string) {
  capture.spans.push(...line.spans);
  capture.events.push(...line.events);
  capture.logs.push(...line.logs);
  capture.checkIns.push(...line.checkIns);
  capture.rawTexts.push(line.rawUtf8);
  capture.failures.push(...line.failures);
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`, "utf8");
}
