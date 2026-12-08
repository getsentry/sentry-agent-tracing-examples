export interface ParsedMarkers {
  /** 1-based line number -> set of entry IDs covering that line */
  lineToIds: Map<number, Set<string>>;
  /** entry ID -> 1-based non-blank, non-comment code line numbers covered */
  idToCodeLines: Map<string, number[]>;
  /** Every sentry-manual: ID reference found on its marker line, even if covering 0 code lines */
  markerOccurrences: Array<{ line: number; id: string }>;
  /** 1-based line numbers of standalone/block marker lines themselves */
  markerCommentLines: Set<number>;
  /** 1-based lines that are blank or comment-only */
  nonCodeLines: Set<number>;
}

const MANUAL_TAG_RE = /sentry-manual:\s*([a-z0-9][a-z0-9-]*(?:\s*,\s*[a-z0-9][a-z0-9-]*)*)/i;
const MANUAL_END_RE = /\bsentry-manual-end\b/i;

function columnSupportsHashComments(column?: string): boolean {
  return column === undefined || column === "python" || column === "laravel" || column === "php";
}

function splitCommentSuffix(
  line: string,
  hashComments: boolean,
): { codePart: string; commentPart: string } {
  // Handle common comment styles without breaking URLs like https:// inside strings
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (ch === "\\" && (inSingle || inDouble || inBacktick)) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble && !inBacktick) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inBacktick) inDouble = !inDouble;
    else if (ch === "`" && !inSingle && !inDouble) inBacktick = !inBacktick;
    else if (!inSingle && !inDouble && !inBacktick) {
      if (ch === "/" && next === "/") {
        return { codePart: line.slice(0, i), commentPart: line.slice(i) };
      }
      if (ch === "/" && next === "*") {
        return { codePart: line.slice(0, i), commentPart: line.slice(i) };
      }
      if (hashComments && ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        return { codePart: line.slice(0, i), commentPart: line.slice(i) };
      }
      if (line.startsWith("<!--", i) || line.startsWith("{{--", i)) {
        return { codePart: line.slice(0, i), commentPart: line.slice(i) };
      }
    }
  }
  return { codePart: line, commentPart: "" };
}

function isCommentOnlyOrBlank(
  line: string,
  inBlockComment: boolean,
  hashComments: boolean,
  isFirstLine: boolean,
): {
  nonCode: boolean;
  nextInBlock: boolean;
} {
  const trimmed = line.trim();
  if (trimmed === "") {
    return { nonCode: true, nextInBlock: inBlockComment };
  }
  if (inBlockComment) {
    const ends = trimmed.includes("*/") || trimmed.includes("-->") || trimmed.includes("--}}");
    return { nonCode: true, nextInBlock: !ends };
  }
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    (hashComments && trimmed.startsWith("#")) ||
    (isFirstLine && trimmed.startsWith("#!"))
  ) {
    return { nonCode: true, nextInBlock: false };
  }
  if (trimmed.startsWith("/*")) {
    const endsOnSameLine = trimmed.includes("*/") && trimmed.indexOf("*/") > 1;
    const rest = endsOnSameLine ? trimmed.slice(trimmed.indexOf("*/") + 2).trim() : "";
    if (!endsOnSameLine) return { nonCode: true, nextInBlock: true };
    return { nonCode: rest === "", nextInBlock: false };
  }
  if (trimmed.startsWith("<!--")) {
    const endsOnSameLine = trimmed.includes("-->");
    const rest = endsOnSameLine ? trimmed.slice(trimmed.indexOf("-->") + 3).trim() : "";
    if (!endsOnSameLine) return { nonCode: true, nextInBlock: true };
    return { nonCode: rest === "", nextInBlock: false };
  }
  if (trimmed.startsWith("{{--")) {
    const endsOnSameLine = trimmed.includes("--}}");
    const rest = endsOnSameLine ? trimmed.slice(trimmed.indexOf("--}}") + 4).trim() : "";
    if (!endsOnSameLine) return { nonCode: true, nextInBlock: true };
    return { nonCode: rest === "", nextInBlock: false };
  }
  return { nonCode: false, nextInBlock: false };
}

function parseIds(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseManualMarkers(
  content: string,
  options: { column?: string } = {},
): ParsedMarkers {
  const hashComments = columnSupportsHashComments(options.column);
  const lines = content.split(/\r?\n/);
  const lineToIds = new Map<number, Set<string>>();
  const markerOccurrences: Array<{ line: number; id: string }> = [];
  const markerCommentLines = new Set<number>();
  const nonCodeLines = new Set<number>();

  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const state = isCommentOnlyOrBlank(lines[i], inBlock, hashComments, i === 0);
    if (state.nonCode) nonCodeLines.add(i + 1);
    inBlock = state.nextInBlock;
  }

  const addCoverage = (lineNum: number, ids: string[]) => {
    let set = lineToIds.get(lineNum);
    if (!set) {
      set = new Set<string>();
      lineToIds.set(lineNum, set);
    }
    for (const id of ids) set.add(id);
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const line = lines[i];
    const { codePart, commentPart } = splitCommentSuffix(line, hashComments);
    const match = MANUAL_TAG_RE.exec(commentPart);
    if (!match) continue;

    const ids = parseIds(match[1]);
    for (const id of ids) {
      markerOccurrences.push({ line: lineNum, id });
    }
    if (codePart.trim() !== "") {
      // Trailing marker covers only this line.
      addCoverage(lineNum, ids);
      continue;
    }

    // Standalone marker on its own line: covers following lines.
    markerCommentLines.add(lineNum);

    // Check if there is an explicit sentry-manual-end before another standalone sentry-manual marker.
    let explicitEndIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const nextSplit = splitCommentSuffix(lines[j], hashComments);
      if (nextSplit.codePart.trim() === "" && MANUAL_TAG_RE.test(nextSplit.commentPart)) {
        break;
      }
      if (MANUAL_END_RE.test(lines[j])) {
        explicitEndIdx = j;
        break;
      }
    }

    if (explicitEndIdx !== -1) {
      for (let j = i + 1; j < explicitEndIdx; j++) {
        addCoverage(j + 1, ids);
      }
      markerCommentLines.add(explicitEndIdx + 1);
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === "") break;
        const nextSplit = splitCommentSuffix(lines[j], hashComments);
        if (nextSplit.codePart.trim() === "" && MANUAL_TAG_RE.test(nextSplit.commentPart)) {
          break;
        }
        addCoverage(j + 1, ids);
      }
    }
  }

  const idToCodeLines = new Map<string, number[]>();
  for (const [lineNum, ids] of lineToIds.entries()) {
    if (nonCodeLines.has(lineNum)) continue;
    for (const id of ids) {
      let arr = idToCodeLines.get(id);
      if (!arr) {
        arr = [];
        idToCodeLines.set(id, arr);
      }
      arr.push(lineNum);
    }
  }
  for (const arr of idToCodeLines.values()) {
    arr.sort((a, b) => a - b);
  }

  return { lineToIds, idToCodeLines, markerOccurrences, markerCommentLines, nonCodeLines };
}
