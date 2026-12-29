// Minimal TSV range-replace editing protocol.
//
// Each output line:  n \t m \t find \t replace
//   n       1-based start physical line
//   m       1-based end line, inclusive; empty/missing = n
//   find    literal string or simple glob (* wildcard); empty = whole range
//   replace replacement text; empty = delete
// All line numbers refer to the same original input snapshot.

export interface EditOp {
  n: number;
  m: number;
  find: string;
  replace: string;
}

export type ParseResult =
  | { ok: true; ops: EditOp[] }
  | { ok: false; error: string };

export function parseTSV(output: string): ParseResult {
  // Strip accidental code fences (small models sometimes add them).
  let text = output.replace(/\r\n/g, '\n');
  const fence = text.match(/^\s*```[a-zA-Z]*\n([\s\S]*?)\n?```\s*$/);
  if (fence) text = fence[1];

  const rawLines = text.split('\n');
  const ops: EditOp[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];
    if (line.trim() === '') continue;
    // Tolerate surrounding whitespace around the whole line, but not inside fields.
    const trimmedStart = line.replace(/^[ \t]+(?=\d)/, '');
    line = trimmedStart.replace(/[ \t]+$/, '');
    const fields = line.split('\t');
    if (fields.length > 4) return { ok: false, error: `line ${i + 1}: too many fields (${fields.length})` };
    while (fields.length < 4) fields.push('');
    const [nRaw, mRaw, find, replace] = fields;

    if (!/^\d+$/.test(nRaw.trim())) {
      return { ok: false, error: `line ${i + 1}: invalid start line "${nRaw}"` };
    }
    const n = parseInt(nRaw.trim(), 10);
    if (n < 1) return { ok: false, error: `line ${i + 1}: start line must be >= 1` };
    let m = n;
    if (mRaw.trim() !== '') {
      if (!/^\d+$/.test(mRaw.trim())) return { ok: false, error: `line ${i + 1}: invalid end line "${mRaw}"` };
      m = parseInt(mRaw.trim(), 10);
      if (m < n) return { ok: false, error: `line ${i + 1}: end line ${m} < start line ${n}` };
    }
    ops.push({ n, m, find: find.replace(/\r/g, ''), replace });
  }
  return { ok: true, ops };
}

export interface ApplyOk {
  ok: true;
  lines: string[];
  opCount: number;
}
export interface ApplyErr {
  ok: false;
  error: string;
}
export type ApplyResult = ApplyOk | ApplyErr;

interface SpanEdit {
  start: number;
  end: number;
  replacement: string;
  opIndex: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findUniqueSpan(text: string, find: string): { start: number; end: number } | string {
  if (find.includes('*')) {
    const pattern = escapeRegExp(find).replace(/\\\*/g, '[\\s\\S]*?');
    const re = new RegExp(pattern, 'g');
    const matches: RegExpExecArray[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push(m);
      if (m.index === re.lastIndex) re.lastIndex++;
      if (matches.length > 1) break;
    }
    if (matches.length === 0) return `pattern not found: ${find}`;
    if (matches.length > 1) return `pattern not unique: ${find}`;
    const m0 = matches[0];
    return { start: m0.index, end: m0.index + m0[0].length };
  }
  const first = text.indexOf(find);
  if (first < 0) return `text not found: ${find}`;
  const second = text.indexOf(find, first + 1);
  if (second >= 0) return `text not found uniquely: ${find}`;
  return { start: first, end: first + find.length };
}

/**
 * Apply parsed operations to a snapshot of lines (all line numbers are 1-based
 * into this snapshot). Returns the new line array.
 */
export function applyOps(snapshotLines: string[], ops: EditOp[]): ApplyResult {
  const N = snapshotLines.length;
  // Line start offsets in snapshot text (lines joined with "\n").
  const lineStarts: number[] = [];
  let offset = 0;
  for (let i = 0; i < N; i++) {
    lineStarts.push(offset);
    offset += snapshotLines[i].length + 1;
  }
  const fullText = snapshotLines.join('\n');

  const edits: SpanEdit[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    const op = ops[idx];
    if (op.n < 1 || op.n > N) return { ok: false, error: `line ${idx + 1}: start line ${op.n} out of range 1..${N}` };
    if (op.m < op.n || op.m > N) return { ok: false, error: `line ${idx + 1}: end line ${op.m} out of range ${op.n}..${N}` };
    const rangeStart = lineStarts[op.n - 1];
    const rangeEnd = op.m < N ? lineStarts[op.m] - 1 : fullText.length; // exclude trailing newline of last line
    const rangeText = fullText.slice(rangeStart, rangeEnd);

    if (op.find === '') {
      if (op.replace === '') {
        // Whole-line deletion removes the lines and one joining newline.
        let delStart = rangeStart;
        let delEnd = rangeEnd;
        if (op.m < N) delEnd = lineStarts[op.m]; // include the newline after line m
        else if (op.n > 1) delStart = lineStarts[op.n - 1] - 1; // include the newline before line n
        edits.push({ start: delStart, end: delEnd, replacement: '', opIndex: idx });
      } else {
        edits.push({ start: rangeStart, end: rangeEnd, replacement: op.replace, opIndex: idx });
      }
    } else {
      const span = findUniqueSpan(rangeText, op.find);
      if (typeof span === 'string') return { ok: false, error: `line ${idx + 1}: ${span}` };
      edits.push({
        start: rangeStart + span.start,
        end: rangeStart + span.end,
        replacement: op.replace,
        opIndex: idx,
      });
    }
  }

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < edits.length; i++) {
    if (edits[i].start < edits[i - 1].end) {
      return { ok: false, error: `overlapping edits (ops ${edits[i - 1].opIndex + 1} and ${edits[i].opIndex + 1})` };
    }
    if (edits[i].start === edits[i - 1].start && edits[i].end === edits[i - 1].end) {
      return { ok: false, error: `duplicate edits on the same range (ops ${edits[i - 1].opIndex + 1} and ${edits[i].opIndex + 1})` };
    }
  }

  let out = '';
  let cursor = 0;
  for (const e of edits) {
    out += fullText.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
  }
  out += fullText.slice(cursor);
  return { ok: true, lines: out.split('\n'), opCount: ops.length };
}

/** Convenience: parse + apply. */
export function applyTSV(snapshotLines: string[], output: string): ApplyResult {
  const parsed = parseTSV(output);
  if (!parsed.ok) return parsed;
  return applyOps(snapshotLines, parsed.ops);
}
