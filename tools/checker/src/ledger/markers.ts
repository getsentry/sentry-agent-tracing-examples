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

type BlockDelimiter = "*/}" | "*/" | "-->" | "--}}" | null;

interface ScannedLine {
  codePart: string;
  commentPart: string;
  nonCode: boolean;
  nextBlock: BlockDelimiter;
}

function scanLine(
  line: string,
  inBlockComment: BlockDelimiter,
  hashComments: boolean,
  isFirstLine: boolean,
): ScannedLine {
  if (isFirstLine && !inBlockComment && line.trim().startsWith("#!")) {
    return { codePart: "", commentPart: line, nonCode: true, nextBlock: null };
  }

  let codePart = "";
  const comments: string[] = [];
  let block: BlockDelimiter = inBlockComment;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let i = 0;

  while (i < line.length) {
    if (block) {
      const closeIdx = line.indexOf(block, i);
      if (closeIdx === -1) {
        comments.push(line.slice(i));
        i = line.length;
      } else {
        const endPos = closeIdx + block.length;
        comments.push(line.slice(i, endPos));
        i = endPos;
        block = null;
      }
      continue;
    }

    const ch = line[i];
    const next = line[i + 1];
    if (inSingle || inDouble || inBacktick) {
      codePart += ch;
      if (ch === "\\" && i + 1 < line.length) {
        codePart += line[i + 1];
        i += 2;
        continue;
      }
      if (ch === "'" && inSingle) inSingle = false;
      else if (ch === '"' && inDouble) inDouble = false;
      else if (ch === "`" && inBacktick) inBacktick = false;
      i++;
      continue;
    }

    if (line.startsWith("{/*", i)) {
      const closeIdx = line.indexOf("*/}", i + 3);
      if (closeIdx === -1) {
        comments.push(line.slice(i));
        block = "*/}";
        break;
      }
      comments.push(line.slice(i, closeIdx + 3));
      i = closeIdx + 3;
      continue;
    }
    if (ch === "/" && next === "*") {
      const closeIdx = line.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        comments.push(line.slice(i));
        block = "*/";
        break;
      }
      comments.push(line.slice(i, closeIdx + 2));
      i = closeIdx + 2;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      const closeIdx = line.indexOf("-->", i + 4);
      if (closeIdx === -1) {
        comments.push(line.slice(i));
        block = "-->";
        break;
      }
      comments.push(line.slice(i, closeIdx + 3));
      i = closeIdx + 3;
      continue;
    }
    if (line.startsWith("{{--", i)) {
      const closeIdx = line.indexOf("--}}", i + 4);
      if (closeIdx === -1) {
        comments.push(line.slice(i));
        block = "--}}";
        break;
      }
      comments.push(line.slice(i, closeIdx + 4));
      i = closeIdx + 4;
      continue;
    }
    if (ch === "/" && next === "/") {
      comments.push(line.slice(i));
      break;
    }
    if (hashComments && ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      comments.push(line.slice(i));
      break;
    }

    codePart += ch;
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "`") inBacktick = true;
    i++;
  }

  return {
    codePart,
    commentPart: comments.join(" "),
    nonCode: codePart.trim() === "",
    nextBlock: block,
  };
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

  const scanned: ScannedLine[] = [];
  let inBlock: BlockDelimiter = null;
  for (let i = 0; i < lines.length; i++) {
    const state = scanLine(lines[i], inBlock, hashComments, i === 0);
    scanned.push(state);
    if (state.nonCode) nonCodeLines.add(i + 1);
    inBlock = state.nextBlock;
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
    const { codePart, commentPart } = scanned[i];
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
      const nextScan = scanned[j];
      if (nextScan.codePart.trim() === "" && MANUAL_TAG_RE.test(nextScan.commentPart)) {
        break;
      }
      if (MANUAL_END_RE.test(nextScan.commentPart)) {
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
        const nextScan = scanned[j];
        if (nextScan.codePart.trim() === "" && MANUAL_TAG_RE.test(nextScan.commentPart)) {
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
