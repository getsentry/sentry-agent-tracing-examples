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
  if (column === "python") {
    let pyBlockDelim: '"""' | "'''" | null = null;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed === "" || (!pyBlockDelim && trimmed.startsWith("#"))) {
        nonCode[i] = true;
        continue;
      }
      if (pyBlockDelim) {
        const closeIdx = trimmed.indexOf(pyBlockDelim);
        if (closeIdx === -1) {
          nonCode[i] = true;
        } else {
          const rest = trimmed.slice(closeIdx + 3).trim();
          pyBlockDelim = null;
          nonCode[i] = rest === "" || rest.startsWith("#");
        }
        continue;
      }
      if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
        const delim = trimmed.slice(0, 3) as '"""' | "'''";
        const closeIdx = trimmed.indexOf(delim, 3);
        if (closeIdx === -1) {
          pyBlockDelim = delim;
          nonCode[i] = true;
        } else {
          const rest = trimmed.slice(closeIdx + 3).trim();
          nonCode[i] = rest === "" || rest.startsWith("#");
        }
      }
    }
    return nonCode;
  }

  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") {
      nonCode[i] = true;
      continue;
    }
    let hasCode = false;
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      const next = line[c + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          c++;
        }
        continue;
      }
      if (inSingle || inDouble || inBacktick) {
        hasCode = true;
        if (ch === "\\" && !(column === "go" && inBacktick)) {
          c++;
          continue;
        }
        if (ch === "'" && inSingle) inSingle = false;
        else if (ch === '"' && inDouble) inDouble = false;
        else if (ch === "`" && inBacktick) inBacktick = false;
        continue;
      }
      if (/\s/.test(ch)) continue;
      if (ch === "/" && next === "/") break;
      if ((column === "laravel" || column === "php") && ch === "#") break;
      if (ch === "/" && next === "*") {
        inBlock = true;
        c++;
        continue;
      }
      hasCode = true;
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === "`" && (column === "js" || column === "go")) inBacktick = true;
    }
    nonCode[i] = !hasCode;
  }
  return nonCode;
}

function isRateOne(rawValue: string | undefined): boolean {
  return rawValue !== undefined && /^1(?:\.0+)?$/.test(rawValue.trim());
}

function stripInlineJsComments(raw: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let c = 0; c < raw.length; c++) {
    const ch = raw[c];
    const next = raw[c + 1];
    if (inSingle || inDouble || inBacktick) {
      out += ch;
      if (ch === "\\") {
        if (c + 1 < raw.length) {
          out += raw[c + 1];
          c++;
        }
        continue;
      }
      if (ch === "'" && inSingle) inSingle = false;
      else if (ch === '"' && inDouble) inDouble = false;
      else if (ch === "`" && inBacktick) inBacktick = false;
      continue;
    }
    if (ch === "/" && next === "/") break;
    if (ch === "/" && next === "*") {
      const close = raw.indexOf("*/", c + 2);
      if (close === -1) break;
      c = close + 1;
      continue;
    }
    out += ch;
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "`") inBacktick = true;
  }
  return out.trim();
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
  let inBlockComment = false;
  let atPropBoundary = false;

  for (let l = startLineIdx; l < lines.length; l++) {
    const text = lines[l];
    const startCol = l === startLineIdx ? startCharIdx : 0;
    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      const next = text[c + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          c++;
        }
        continue;
      }
      if (ch === "\\" && (inSingle || inDouble || inBacktick)) {
        c++;
        continue;
      }
      if (!inSingle && !inDouble && !inBacktick && ch === "/" && next === "/") {
        break;
      }
      if (!inSingle && !inDouble && !inBacktick && ch === "/" && next === "*") {
        inBlockComment = true;
        c++;
        continue;
      }
      if (ch === "'" && !inDouble && !inBacktick) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inBacktick) inDouble = !inDouble;
      else if (ch === "`" && !inSingle && !inDouble) inBacktick = !inBacktick;
      else if (!inSingle && !inDouble && !inBacktick) {
        if (ch === "{") {
          depth++;
          if (!started) {
            started = true;
            atPropBoundary = true;
            continue;
          }
        } else if (ch === "}") {
          depth--;
          if (started && depth === 0) return entries;
        } else if (started && depth === 1 && ch === ",") {
          atPropBoundary = true;
          continue;
        }
        if (started && depth === 1 && atPropBoundary) {
          if (/\s/.test(ch)) continue;
          const rest = text.slice(c);
          const propMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*([^,}]+)?/.exec(rest);
          const methodMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(rest);
          const shorthandMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)(?=\s*(?:,|\}|$|\/\/|\/\*))/.exec(rest);
          if (propMatch) {
            entries.push({
              key: propMatch[1],
              valueText: propMatch[2] ? stripInlineJsComments(propMatch[2]) : undefined,
              line: l + 1,
              text: text.trim(),
            });
          } else if (methodMatch) {
            entries.push({ key: methodMatch[1], line: l + 1, text: text.trim() });
          } else if (shorthandMatch) {
            entries.push({ key: shorthandMatch[1], line: l + 1, text: text.trim() });
          }
          atPropBoundary = false;
        }
      }
    }
  }
  return entries;
}

function findCallArgObjectStart(
  lines: string[],
  startLineIdx: number,
  openParenCol: number,
  argIndex: number,
): { lineIdx: number; col: number } | undefined {
  let parenDepth = 1;
  let bracketDepth = 0;
  let braceDepth = 0;
  let currentArg = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inBlockComment = false;

  for (let l = startLineIdx; l < lines.length; l++) {
    const text = lines[l];
    const startCol = l === startLineIdx ? openParenCol + 1 : 0;
    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      const next = text[c + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          c++;
        }
        continue;
      }
      if (inSingle || inDouble || inBacktick) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === "'" && inSingle) inSingle = false;
        else if (ch === '"' && inDouble) inDouble = false;
        else if (ch === "`" && inBacktick) inBacktick = false;
        continue;
      }
      if (/\s/.test(ch)) continue;
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        c++;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        continue;
      }
      if (ch === "`") {
        inBacktick = true;
        continue;
      }

      if (parenDepth === 1 && bracketDepth === 0 && braceDepth === 0) {
        if (currentArg === argIndex && ch === "{") {
          return { lineIdx: l, col: c };
        }
        if (ch === ",") {
          currentArg++;
          continue;
        }
        if (ch === ")") return undefined;
      }

      if (ch === "(") parenDepth++;
      else if (ch === ")") {
        parenDepth--;
        if (parenDepth === 0) return undefined;
      } else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return undefined;
}

function maskJsComments(lines: string[]): { nonCode: boolean[]; codeLines: string[] } {
  const nonCode: boolean[] = [];
  const codeLines: string[] = [];
  let inBlock = false;

  for (const line of lines) {
    let out = "";
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      const next = line[c + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          out += "  ";
          c++;
        } else {
          out += " ";
        }
        continue;
      }
      if (inSingle || inDouble || inBacktick) {
        out += ch;
        if (ch === "\\" && c + 1 < line.length) {
          out += line[c + 1];
          c++;
          continue;
        }
        if (ch === "'" && inSingle) inSingle = false;
        else if (ch === '"' && inDouble) inDouble = false;
        else if (ch === "`" && inBacktick) inBacktick = false;
        continue;
      }
      if (ch === "/" && next === "/") {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlock = true;
        out += "  ";
        c++;
        continue;
      }
      out += ch;
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === "`") inBacktick = true;
    }

    codeLines.push(out);
    nonCode.push(out.trim() === "");
  }

  return { nonCode, codeLines };
}

function scanJsFile(
  relPath: string,
  content: string,
  isBaselineFile: boolean,
  framework: string,
): PatternHit[] {
  const hits: PatternHit[] = [];
  const lines = content.split(/\r?\n/);
  const { nonCode, codeLines } = maskJsComments(lines);
  const normalizedRel = relPath.replaceAll(path.sep, "/");

  const allowedBaselineLines = new Set<number>();

  if (isBaselineFile) {
    for (let i = 0; i < lines.length; i++) {
      if (nonCode[i]) continue;
      const codeLine = codeLines[i];

      // Allow Sentry imports inside baseline files.
      if (/from\s+["']@sentry\//.test(codeLine)) {
        allowedBaselineLines.add(i + 1);
      }

      // Allow Sentry.init / withSentryConfig baseline options (single-line or multiline).
      const initMatch = /\bSentry\.init\s*\(/.exec(codeLine);
      if (initMatch) {
        allowedBaselineLines.add(i + 1);
        const objStart = findCallArgObjectStart(
          codeLines,
          i,
          initMatch.index + initMatch[0].length - 1,
          0,
        );
        if (objStart) {
          allowedBaselineLines.add(objStart.lineIdx + 1);
          const props = findObjectTopLevelPropertyLines(codeLines, objStart.lineIdx, objStart.col);
          for (const prop of props) {
            if (prop.key === "tracesSampleRate") {
              if (isRateOne(prop.valueText)) {
                allowedBaselineLines.add(prop.line);
              } else {
                hits.push({
                  line: prop.line,
                  pattern: 'non-baseline Sentry.init option "tracesSampleRate" (baseline must be 1.0)',
                  snippet: lines[prop.line - 1].trim(),
                });
              }
            } else if (JS_BASELINE_INIT_OPTIONS.has(prop.key)) {
              allowedBaselineLines.add(prop.line);
            } else {
              hits.push({
                line: prop.line,
                pattern: `non-baseline Sentry.init option "${prop.key}"`,
                snippet: lines[prop.line - 1].trim(),
              });
            }
          }
        }
      }

      const withSentryMatch = /\bwithSentryConfig\s*\(/.exec(codeLine);
      if (withSentryMatch) {
        allowedBaselineLines.add(i + 1);
        const objStart = findCallArgObjectStart(
          codeLines,
          i,
          withSentryMatch.index + withSentryMatch[0].length - 1,
          1,
        );
        if (objStart) {
          allowedBaselineLines.add(objStart.lineIdx + 1);
          const props = findObjectTopLevelPropertyLines(codeLines, objStart.lineIdx, objStart.col);
          for (const prop of props) {
            if (JS_BASELINE_WITH_SENTRY_OPTIONS.has(prop.key)) {
              allowedBaselineLines.add(prop.line);
            } else {
              hits.push({
                line: prop.line,
                pattern: `non-baseline withSentryConfig option "${prop.key}"`,
                snippet: lines[prop.line - 1].trim(),
              });
            }
          }
        }
      }

      if (
        normalizedRel.endsWith("instrumentation.ts") &&
        /Sentry\.captureRequestError/.test(codeLine)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (
        normalizedRel.endsWith("instrumentation-client.ts") &&
        /Sentry\.captureRouterTransitionStart/.test(codeLine)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (
        normalizedRel.endsWith("global-error.tsx") &&
        /Sentry\.captureException/.test(codeLine)
      ) {
        allowedBaselineLines.add(i + 1);
      }
      if (framework === "eve" && /Sentry\.eveInstrumentation\s*\(/.test(codeLine)) {
        allowedBaselineLines.add(i + 1);
      }
      if (framework === "flue" && /Sentry\.createFlueInstrumentation\s*\(/.test(codeLine)) {
        allowedBaselineLines.add(i + 1);
      }
    }
  }

  const switchRegex = /\b(experimental_telemetry|functionId|recordInputs|recordOutputs|onSpanStart|onSpanEnd)\b/;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    if (nonCode[i]) continue;
    const codeLine = codeLines[i];
    const trimmed = lines[i].trim();

    if (!isBaselineFile) {
      if (/from\s+["']@sentry\//.test(codeLine)) {
        hits.push({ line: lineNum, pattern: 'from "@sentry/', snippet: trimmed });
        continue;
      }
      if (/\bSentry\.[A-Za-z_$]/.test(codeLine)) {
        hits.push({ line: lineNum, pattern: "Sentry.", snippet: trimmed });
        continue;
      }
    } else {
      if (/\bSentry\.[A-Za-z_$]/.test(codeLine) && !allowedBaselineLines.has(lineNum)) {
        hits.push({ line: lineNum, pattern: "Sentry. outside baseline init", snippet: trimmed });
        continue;
      }
    }

    const swMatch = switchRegex.exec(codeLine);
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

function stripInlineHashComment(raw: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let c = 0; c < raw.length; c++) {
    const ch = raw[c];
    if (inSingle || inDouble) {
      out += ch;
      if (ch === "\\" && c + 1 < raw.length) {
        out += raw[c + 1];
        c++;
        continue;
      }
      if (ch === "'" && inSingle) inSingle = false;
      else if (ch === '"' && inDouble) inDouble = false;
      continue;
    }
    if (ch === "#") break;
    out += ch;
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
  }
  return out;
}

function parseDotenvValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    for (let i = 1; i < trimmed.length; i++) {
      if (trimmed[i] === "\\" && quote === '"') {
        i++;
        continue;
      }
      if (trimmed[i] === quote) {
        return trimmed.slice(1, i).trim();
      }
    }
  }
  return stripInlineHashComment(trimmed).trim();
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
      const codeOnly = stripInlineHashComment(line);
      const ratePrefix = /\btraces_sample_rate\s*=\s*/.exec(codeOnly);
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
      }
      if (
        /\b(integrations|before_send|before_send_span|traces_sampler|ignore_spans|data_collection)\s*=/.test(
          codeOnly,
        )
      ) {
        hits.push({ line: i + 1, pattern: "non-baseline sentry_sdk.init option", snippet: trimmed });
      }
    }
  }
  return hits;
}

function extractPhpArrayValueExpr(
  lines: string[],
  nonCode: boolean[],
  startLineIdx: number,
  startCharIdx: number,
): string {
  const parts: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBlockComment = false;

  for (let l = startLineIdx; l < lines.length; l++) {
    if (nonCode[l]) continue;
    const text = lines[l];
    const startCol = l === startLineIdx ? startCharIdx : 0;
    let buf = "";

    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      const next = text[c + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          c++;
        }
        continue;
      }
      if (inSingle || inDouble) {
        buf += ch;
        if (ch === "\\" && c + 1 < text.length) {
          buf += text[c + 1];
          c++;
          continue;
        }
        if (ch === "'" && inSingle) inSingle = false;
        else if (ch === '"' && inDouble) inDouble = false;
        continue;
      }
      if (ch === "#" || (ch === "/" && next === "/")) {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        c++;
        continue;
      }
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") {
        if (parenDepth === 0 && bracketDepth === 0) {
          if (buf.trim()) parts.push(buf.trim());
          return parts.join(" ");
        }
        bracketDepth--;
      } else if ((ch === "," || ch === ";") && parenDepth === 0 && bracketDepth === 0) {
        if (buf.trim()) parts.push(buf.trim());
        return parts.join(" ");
      }
      buf += ch;
    }

    if (buf.trim()) parts.push(buf.trim());
  }

  return parts.join(" ");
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
        if (m[1] === "SENTRY_TRACES_SAMPLE_RATE" && !isRateOne(parseDotenvValue(m[2]))) {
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
      const ratePrefix = /['"]traces_sample_rate['"]\s*=>\s*/.exec(line);
      if (ratePrefix) {
        const cleanExpr = extractPhpArrayValueExpr(
          lines,
          nonCode,
          i,
          ratePrefix.index + ratePrefix[0].length,
        );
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
