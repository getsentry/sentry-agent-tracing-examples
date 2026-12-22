import fs from "node:fs";
import path from "node:path";
import { checkerRootDir } from "../src/conventions/sync.ts";
import { loadExampleManifest, type ExampleManifest } from "../src/manifest.ts";
import { appendCapture, emptyCapture, envelopeLine } from "../src/receiver/capture.ts";
import type { RecordedHttpCall, ScenarioCapture } from "../src/receiver/types.ts";

export interface ScenarioFixture {
  capture: ScenarioCapture;
  calls: RecordedHttpCall[];
  manifest: ExampleManifest;
}

export function checkerFixturesDir(): string {
  return path.join(checkerRootDir(), "test", "fixtures");
}

export function readEnvelopes(filePath: string): string[] {
  return fs.readFileSync(filePath, "utf8").trimEnd().split(/\r?\n/).map(row => JSON.parse(row).rawUtf8);
}

function replayEnvelopes(dir: string): ScenarioCapture {
  const capture = emptyCapture();
  for (const raw of readEnvelopes(path.join(dir, "capture.ndjson"))) {
    appendCapture(capture, envelopeLine(Buffer.from(raw), "fixture"));
  }
  return capture;
}

export function loadJsSpanV2Fixture(scenarioName: string): ScenarioFixture {
  const repoRoot = path.resolve(checkerRootDir(), "../..");
  const manifest = loadExampleManifest(path.join(repoRoot, "examples", "chat", "js-ai-sdk"));
  const dir = path.join(checkerFixturesDir(), "js-span-v2", scenarioName);
  const calls = JSON.parse(fs.readFileSync(path.join(dir, "calls.json"), "utf8")) as RecordedHttpCall[];
  return { capture: replayEnvelopes(dir), calls, manifest };
}

/** A real emulated capture of background/js-flue's `run` scenario: two review runs, each a lead and two subagents. */
export function loadJsFlueRunCapture(): { capture: ScenarioCapture; manifest: ExampleManifest } {
  const repoRoot = path.resolve(checkerRootDir(), "../..");
  const manifest = loadExampleManifest(path.join(repoRoot, "examples", "background", "js-flue"));
  const capture = replayEnvelopes(path.join(checkerFixturesDir(), "js-flue", "run"));
  return { capture, manifest };
}
