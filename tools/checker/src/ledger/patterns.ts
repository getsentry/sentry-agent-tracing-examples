import path from "node:path";

export interface PatternHit {
  line: number;
  pattern: string;
  snippet: string;
}

const JS_BASELINE_INIT_OPTIONS = new Set([
  "dsn",
  "tracesSampleRate",
]);

const JS_BASELINE_WITH_SENTRY_OPTIONS = new Set([
  "org",
  "project",
  "authToken",
  "silent",
  "widenClientFileUpload",
  "sourcemaps",
]);

function stripCommentsAndBlank(lines: string[], column: string): boolean[] {
  const nonCode = Array.from({ length: lines.length }, () => false);
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") {
      nonCode[i] = true;
      continue;
    }
    if (inBlock) {
      nonCode[i] = true;
      if (trimmed.includes("*/") || trimmed.includes('"""') || trimmed.includes("'''")) {
        inBlock = false;
      }
      continue;
    }
    if (
      trimmed.startsWith("//") ||
      trimmed.startsWith("*") ||
      ((column === "python" || column === "laravel" || column === "php") && trimmed.startsWith("#"))
    ) {
      nonCode[i] = true;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      nonCode[i] = true;
      if (!trimmed.includes("*/")) inBlock = true;
    }
  }
  return nonCode;
}

function isRateOne(rawValue: string | undefined): boolean {
  return rawValue !== undefined && /^1(?:\.0+)?$/.test(rawValue.trim());
}

function findObjectTopLevelPropertyLines(
  lines: string[],
  startLineIdx: number,
  startCharIdx: number,
): Array<{ key: string; valueText?: string; line: number; text: string }> {
  const entries: Array<{ key: string; valueText?: string; line: number; text: string }> = [];
  let depth = 0;
  let started = false;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;

  for (let l = startLineIdx; l < lines.length; l++) {
    const text = lines[l];
    const startCol = l === startLineIdx ? startCharIdx : 0;
    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      const next = text[c + 1];
      if (ch === "\\" && (inSingle || inDouble || inBacktick)) {
        c++;
        continue;
      }
      if (!inSingle && !inDouble && !inBacktick && ch === "/" && next === "/") {
        break;
      }
      if (ch === "'" && !inDouble && !inBacktick) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inBacktick) inDouble = !inDouble;
      else if (ch === "`" && !inSingle && !inDouble) inBacktick = !inBacktick;
      else if (!inSingle && !inDouble && !inBacktick) {
        if (ch === "{") {
          depth++;
          if (!started) {
            started = true;
            continue;
          }
        } else if (ch === "}") {
          depth--;
          if (started && depth === 0) return entries;
        }
        if (started && depth === 1) {
          const rest = text.slice(c);
          const propMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*([^,}]+)?/.exec(rest);
          const shorthandMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:,|\})/.exec(rest);
          if (propMatch) {
            const before = text.slice(0, c).trim();
            if (before === "" || before.endsWith("{") || before.endsWith(",")) {
              entries.push({
                key: propMatch[1],
                valueText: propMatch[2]?.replace(/\/\/.*$/, "").trim(),
                line: l + 1,
                text: text.trim(),
              });
            }
          } else if (shorthandMatch) {
            const before = text.slice(0, c).trim();
            if (before === "" || before.endsWith("{") || before.endsWith(",")) {
              entries.push({ key: shorthandMatch[1], line: l + 1, text: text.trim() });
            }
          }
        }
      }
    }
  }
  return entries;
}

function scanJsFile(
  relPath: string,
  content: string,
  isBaselineFile: boolean,
  framework: string,
): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const nonCode = stripCommentsAndBlank(lines, "js");
  const normalizedRel = relPath.replaceAll(path.sep, "/");

  const allowedBaselineLines = new Set<number>();

  if (isBaselineFile) {
    for (let i = 0; i < lines.length; i++) {
      if (nonCode[i]) continue;
      const line = lines[i];

      // Allow Sentry imports inside baseline files.
      if (/from\s+["']@sentry\//.test(line)) {
        allowedBaselineLines.add(i + 1);
      }

      // Allow Sentry.init / withSentryConfig baseline options.
      const initMatch = /Sentry\.init\s*\(\s*\{/.exec(line);
      if (initMatch) {
        allowedBaselineLines.add(i + 1);
        const props = findObjectTopLevelPropertyLines(lines, i, initMatch.index + initMatch[0].length - 1);
        for (const prop of props) {
          if (prop.key === "tracesSampleRate") {
            if (isRateOne(prop.valueText)) {
              allowedBaselineLines.add(prop.line);
            } else {
              hits.push({
                line: prop.line,
                pattern: 'non-baseline Sentry.init option "tracesSampleRate" (baseline must be 1.0)',
                snippet: prop.text,
              });
            }
          } else if (JS_BASELINE_INIT_OPTIONS.has(prop.key)) {
            allowedBaselineLines.add(prop.line);
          } else {
            hits.push({
              line: prop.line,
              pattern: `non-baseline Sentry.init option "${prop.key}"`,
              snippet: prop.text,
            });
          }
        }
      }

      const withSentryMatch = /withSentryConfig\s*\([^,]+,\s*\{/.exec(line);
      if (withSentryMatch) {
        allowedBaselineLines.add(i + 1);
        const braceCol = withSentryMatch.index + withSentryMatch[0].length - 1;
        const props = findObjectTopLevelPropertyLines(lines, i, braceCol);
        for (const prop of props) {
          if (JS_BASELINE_WITH_SENTRY_OPTIONS.has(prop.key)) {
            allowedBaselineLines.add(prop.line);
          } else {
            hits.push({
              line: prop.line,
              pattern: `non-baseline withSentryConfig option "${prop.key}"`,
              snippet: prop.text,
            });
          }
        }
      }

      if (
        normalizedRel.endsWith("instrumentation.ts") &&
        /Sentry\.captureRequestError/.test(line)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (
        normalizedRel.endsWith("instrumentation-client.ts") &&
        /Sentry\.captureRouterTransitionStart/.test(line)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (
        normalizedRel.endsWith("global-error.tsx") &&
        /Sentry\.captureException/.test(line)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (framework === "eve" && /Sentry\.eveInstrumentation\s*\(/.test(line)) {
        allowedBaselineLines.add(i + 1);
      }
      if (framework === "flue" && /Sentry\.createFlueInstrumentation\s*\(/.test(line)) {
        allowedBaselineLines.add(i + 1);
      }
    }
  }

  const switchRegex = /\b(experimental_telemetry|functionId|recordInputs|recordOutputs|onSpanStart|onSpanEnd)\b/;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    if (nonCode[i]) continue;
    const line = lines[i];
    const trimmed = line.trim();

    if (!isBaselineFile) {
      if (/from\s+["']@sentry\//.test(line)) {
        hits.push({ line: lineNum, pattern: 'from "@sentry/', snippet: trimmed });
        continue;
      }
      if (/\bSentry\.[A-Za-z_$]/.test(line)) {
        hits.push({ line: lineNum, pattern: "Sentry.", snippet: trimmed });
        continue;
      }
    } else {
      if (/\bSentry\.[A-Za-z_$]/.test(line) && !allowedBaselineLines.has(lineNum)) {
        hits.push({ line: lineNum, pattern: "Sentry. outside baseline init", snippet: trimmed });
        continue;
      }
    }

    const swMatch = switchRegex.exec(line);
    if (swMatch && !hits.some((h) => h.line === lineNum)) {
      hits.push({
        line: lineNum,
        pattern: `Sentry framework switch "${swMatch[1]}"`,
        snippet: trimmed,
      });
    }
  }

  return hits;
}

function extractPythonKeywordArgExpr(
  lines: string[],
  nonCode: boolean[],
  startLineIdx: number,
  startCharIdx: number,
): string {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let l = startLineIdx; l < lines.length; l++) {
    if (nonCode[l]) continue;
    const text = lines[l];
    const startCol = l === startLineIdx ? startCharIdx : 0;
    let buf = "";

    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      if (ch === "\\" && (inSingle || inDouble)) {
        buf += ch;
        if (c + 1 < text.length) {
          buf += text[c + 1];
          c++;
        }
        continue;
      }
      if (!inSingle && !inDouble && ch === "#") {
        break;
      }
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (!inSingle && !inDouble) {
        if (ch === "(" || ch === "[" || ch === "{") {
          depth++;
        } else if (ch === ")" || ch === "]" || ch === "}") {
          if (depth === 0) {
            if (buf.trim()) parts.push(buf.trim());
            return parts.join(" ");
          }
          depth--;
        } else if (ch === "," && depth === 0) {
          if (buf.trim()) parts.push(buf.trim());
          return parts.join(" ");
        }
      }
      buf += ch;
    }

    if (buf.trim()) parts.push(buf.trim());
  }

  return parts.join(" ");
}

function scanPythonFile(content: string, isBaselineFile: boolean): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const nonCode = stripCommentsAndBlank(lines, "python");
  for (let i = 0; i < lines.length; i++) {
    if (nonCode[i]) continue;
    const line = lines[i];
    const trimmed = line.trim();
    if (!isBaselineFile && (/\bsentry_sdk\b/.test(line) || /\bfrom\s+sentry_sdk\b/.test(line))) {
      hits.push({ line: i + 1, pattern: "sentry_sdk", snippet: trimmed });
    } else if (isBaselineFile) {
      const ratePrefix = /\btraces_sample_rate\s*=\s*/.exec(line);
      if (ratePrefix) {
        const expr = extractPythonKeywordArgExpr(
          lines,
          nonCode,
          i,
          ratePrefix.index + ratePrefix[0].length,
        );
        if (!isRateOne(expr)) {
          hits.push({
            line: i + 1,
            pattern: "non-baseline traces_sample_rate (baseline must be 1.0)",
            snippet: trimmed,
          });
        }
      } else if (
        /\b(integrations|before_send|before_send_span|traces_sampler|ignore_spans|data_collection)\s*=/.test(
          line,
        )
      ) {
        hits.push({ line: i + 1, pattern: "non-baseline sentry_sdk.init option", snippet: trimmed });
      }
    }
  }
  return hits;
}

function isLaravelBaselineRateExpr(rawValue: string): boolean {
  const expr = rawValue.replace(/(?:\/\/|#).*$/, "").trim();
  if (isRateOne(expr)) return true;
  if (
    /^\(float\)\s*env\(\s*['"]SENTRY_TRACES_SAMPLE_RATE['"]\s*(?:,\s*1(?:\.0+)?\s*)?\)$/.test(
      expr,
    ) ||
    /^env\(\s*['"]SENTRY_TRACES_SAMPLE_RATE['"]\s*(?:,\s*1(?:\.0+)?\s*)?\)$/.test(expr)
  ) {
    return true;
  }
  return /^env\(\s*['"]SENTRY_TRACES_SAMPLE_RATE['"]\s*\)\s*===\s*null\s*\?\s*null\s*:\s*(?:\(float\)\s*)?env\(\s*['"]SENTRY_TRACES_SAMPLE_RATE['"]\s*\)$/.test(
    expr,
  );
}

function scanPhpOrLaravelFile(
  relPath: string,
  content: string,
  isBaselineFile: boolean,
  column: "laravel" | "php",
): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const nonCode = stripCommentsAndBlank(lines, column);
  const isLaravelSentryConfig =
    column === "laravel" && relPath.replaceAll(path.sep, "/").endsWith("config/sentry.php");
  for (let i = 0; i < lines.length; i++) {
    if (nonCode[i]) continue;
    const line = lines[i];
    const trimmed = line.trim();
    if (relPath.endsWith(".env.example") && column === "laravel") {
      const m = /^(SENTRY_[A-Z0-9_]+)=(.*)$/.exec(trimmed);
      if (m) {
        if (m[1] === "SENTRY_TRACES_SAMPLE_RATE" && !isRateOne(m[2])) {
          hits.push({
            line: i + 1,
            pattern: "non-baseline SENTRY_TRACES_SAMPLE_RATE (baseline must be 1.0)",
            snippet: trimmed,
          });
        } else if (
          !["SENTRY_DSN", "SENTRY_TRACES_SAMPLE_RATE", "SENTRY_ORG", "SENTRY_PROJECT", "SENTRY_AUTH_TOKEN"].includes(
            m[1],
          )
        ) {
          hits.push({ line: i + 1, pattern: `non-baseline ${m[1]}`, snippet: trimmed });
        }
      }
      continue;
    }
    if (isBaselineFile) {
      const rateMatch = /['"]traces_sample_rate['"]\s*=>\s*([^,\]\n]+)/.exec(line);
      if (rateMatch) {
        const cleanExpr = rateMatch[1].replace(/(?:\/\/|#).*$/, "");
        const allowed = isLaravelSentryConfig
          ? isLaravelBaselineRateExpr(cleanExpr)
          : isRateOne(cleanExpr);
        if (!allowed) {
          hits.push({
            line: i + 1,
            pattern: "non-baseline traces_sample_rate (baseline must be 1.0)",
            snippet: trimmed,
          });
        }
      }
    }
    if (!isBaselineFile && (/\\Sentry\\/.test(line) || /\bSentrySdk\b/.test(line) || /Sentry\\Laravel\\/.test(line))) {
      hits.push({ line: i + 1, pattern: "Sentry PHP call", snippet: trimmed });
    }
  }
  return hits;
}

function scanGoFile(content: string, isBaselineFile: boolean): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const nonCode = stripCommentsAndBlank(lines, "go");
  for (let i = 0; i < lines.length; i++) {
    if (nonCode[i]) continue;
    const line = lines[i];
    const trimmed = line.trim();
    if (!isBaselineFile && /\b(sentry|sentryotlp|sentryhttp)\./.test(line)) {
      hits.push({ line: i + 1, pattern: "sentry Go SDK", snippet: trimmed });
    } else if (isBaselineFile) {
      const rateMatch = /\bTracesSampleRate\s*:\s*([^,}\n]+)/.exec(line);
      if (rateMatch && !isRateOne(rateMatch[1].replace(/\/\/.*$/, ""))) {
        hits.push({
          line: i + 1,
          pattern: "non-baseline TracesSampleRate (baseline must be 1.0)",
          snippet: trimmed,
        });
      }
    }
    if (/["'](?:gen_ai|sentry)\.[^"']+["']/.test(line)) {
      hits.push({ line: i + 1, pattern: "gen_ai/sentry OTel attribute", snippet: trimmed });
    }
  }
  return hits;
}

function scanRustFile(content: string, isBaselineFile: boolean): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const nonCode = stripCommentsAndBlank(lines, "rust");
  for (let i = 0; i < lines.length; i++) {
    if (nonCode[i]) continue;
    const line = lines[i];
    const trimmed = line.trim();
    if (!isBaselineFile && /\bsentry::/.test(line)) {
      hits.push({ line: i + 1, pattern: "sentry::", snippet: trimmed });
    } else if (isBaselineFile) {
      const rateMatch = /\btraces_sample_rate\s*:\s*([^,}\n]+)/.exec(line);
      if (rateMatch && !isRateOne(rateMatch[1].replace(/\/\/.*$/, ""))) {
        hits.push({
          line: i + 1,
          pattern: "non-baseline traces_sample_rate (baseline must be 1.0)",
          snippet: trimmed,
        });
      }
    }
    if (/["']?(?:sentry\.op|gen_ai\.[a-z0-9_.]+)["']?\s*=/.test(line)) {
      hits.push({ line: i + 1, pattern: "gen_ai/sentry tracing field", snippet: trimmed });
    }
  }
  return hits;
}

export function scanFileSentryPatterns(options: {
  column: string;
  framework: string;
  relPath: string;
  content: string;
  isBaselineFile: boolean;
}): PatternHit[] {
  const { column, framework, relPath, content, isBaselineFile } = options;
  switch (column) {
    case "js":
      return scanJsFile(relPath, content, isBaselineFile, framework);
    case "python":
      return scanPythonFile(content, isBaselineFile);
    case "laravel":
    case "php":
      return scanPhpOrLaravelFile(relPath, content, isBaselineFile, column);
    case "go":
      return scanGoFile(content, isBaselineFile);
    case "rust":
      return scanRustFile(content, isBaselineFile);
    default:
      return [];
  }
}
