import fs from "node:fs";
import path from "node:path";
import { checkerRootDir } from "../src/conventions/sync.ts";
import { loadExampleManifest, type ExampleManifest } from "../src/manifest.ts";
import type { CaptureLine, RecordedHttpCall, ScenarioCapture } from "../src/receiver/types.ts";

export interface ScenarioFixture {
  capture: ScenarioCapture;
  calls: RecordedHttpCall[];
  manifest: ExampleManifest;
}

export function checkerFixturesDir(): string {
  return path.join(checkerRootDir(), "test", "fixtures");
}

export function loadCaptureFile(filePath: string): { capture: ScenarioCapture; lines: CaptureLine[] } {
  const raw = fs.readFileSync(filePath, "utf8");
  const capture: ScenarioCapture = {
    spans: [],
    events: [],
    logs: [],
    checkIns: [],
    rawTexts: [],
    failures: [],
    forwardingErrors: [],
  };
  const lines: CaptureLine[] = [];

  for (const row of raw.split(/\r?\n/)) {
    if (!row.trim()) continue;
    const entry = JSON.parse(row) as CaptureLine;
    lines.push(entry);
    capture.spans.push(...(entry.spans ?? []));
    capture.events.push(...(entry.events ?? []));
    capture.logs.push(...(entry.logs ?? []));
    capture.checkIns.push(...(entry.checkIns ?? []));
    capture.failures.push(...(entry.failures ?? []));
    if (entry.rawUtf8) {
      capture.rawTexts.push(entry.rawUtf8);
    }
  }

  return { capture, lines };
}

export function loadJsSpanV2Fixture(scenarioName: string): ScenarioFixture {
  const repoRoot = path.resolve(checkerRootDir(), "../..");
  const manifest = loadExampleManifest(path.join(repoRoot, "examples", "chat", "js-ai-sdk"));
  const dir = path.join(checkerFixturesDir(), "js-span-v2", scenarioName);
  const { capture } = loadCaptureFile(path.join(dir, "capture.ndjson"));
  const calls = JSON.parse(fs.readFileSync(path.join(dir, "calls.json"), "utf8")) as RecordedHttpCall[];
  return {
    capture: structuredClone(capture),
    calls: structuredClone(calls),
    manifest: structuredClone(manifest),
  };
}

/** A real emulated capture of background/js-flue's `run` scenario: two review runs, each a lead and two subagents. */
export function loadJsFlueRunFixture(): ScenarioFixture {
  const repoRoot = path.resolve(checkerRootDir(), "../..");
  const manifest = loadExampleManifest(path.join(repoRoot, "examples", "background", "js-flue"));
  const dir = path.join(checkerFixturesDir(), "js-flue", "run");
  const { capture } = loadCaptureFile(path.join(dir, "capture.ndjson"));
  const calls = JSON.parse(fs.readFileSync(path.join(dir, "calls.json"), "utf8")) as RecordedHttpCall[];
  return { capture, calls, manifest };
}
