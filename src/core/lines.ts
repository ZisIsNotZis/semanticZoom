// Bridge between a block's text runs and model-facing "lines".
//
// Each block version is stored as an array of text-run strings (editable natural
// language runs; protected inline content lives between them and is never sent).
// For the model, every sentence becomes one line:
//   - trailing 。 and . are omitted (safe to restore)
//   - ? ! ？ ！ and other semantic punctuation are kept
// Line aggregation is deterministic so the same text always produces the same lines.

import { splitSentences, containsCJK } from './sentences';
import { parseTSV, applyOps, type EditOp } from './tsv';

export interface BlockLines {
  /** Lines as shown to the model (no trailing period/full stop). */
  display: string[];
  /** Full sentence strings (with original trailing punctuation) per line. */
  full: string[];
  /** Which text run each line belongs to. */
  runOf: number[];
}

const TERMINATORS = /[。！？!?…；;]$/;
const SOFT_END = /[。.]$/;

/** Strip only the safe terminal period/full stop from a sentence, keep other punctuation. */
export function toDisplayLine(sentence: string): string {
  if (SOFT_END.test(sentence)) return sentence.replace(/[。.]$/, '');
  return sentence;
}

/**
 * Number of natural-language letters (CJK ideographs + Latin letters).
 * Digits, punctuation and symbols do not count: reference ids such as
 * "04/06/07/10", pure numbers, paths and punctuation-only fragments are not
 * sent to the model.
 */
export function naturalLetterCount(s: string): number {
  const m = s.match(/[\u3400-\u9FFF\uF900-\uFAFFA-Za-z]/g);
  return m ? m.length : 0;
}

/** A text run only participates in semantic rewriting when it carries real prose. */
export const MIN_EDITABLE_RUN_LETTERS = 8;

export function isEditableRun(run: string): boolean {
  return naturalLetterCount(run) >= MIN_EDITABLE_RUN_LETTERS;
}

export function blockLines(runs: string[]): BlockLines {
  const display: string[] = [];
  const full: string[] = [];
  const runOf: number[] = [];
  runs.forEach((run, runIndex) => {
    // Short glue fragments around inline code/links/punctuation stay fixed.
    if (!isEditableRun(run)) return;
    const sentences = splitSentences(run);
    for (const s of sentences) {
      const raw = s.text + s.trail;
      if (raw.trim() === '') continue;
      const fullSentence = raw.replace(/\s+$/, '');
      const disp = toDisplayLine(fullSentence);
      if (disp === '') continue;
      display.push(disp);
      full.push(fullSentence);
      runOf.push(runIndex);
    }
  });
  return { display, full, runOf };
}

/** Join output lines back into natural-language text. */
export function joinLines(lines: string[]): string {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    if (out !== '') {
      const prevLast = out[out.length - 1];
      const nextFirst = line[0];
      const needSpace = !(containsCJK(prevLast) || isFullWidthPunct(prevLast)) && !(containsCJK(nextFirst) || isFullWidthPunct(nextFirst));
      out += needSpace ? ' ' : '';
    }
    out += line;
  }
  return out;
}

function isFullWidthPunct(ch: string): boolean {
  return /[，。！？；：、）》」』】…—]/.test(ch);
}

export interface EditedBlock {
  runs: string[];
  changed: boolean;
}

/**
 * Apply a model TSV output to the block's text runs.
 * The returned runs are per-run joined text; unchanged runs are preserved verbatim.
 */
export function applyTSVToRuns(runs: string[], output: string): { ok: true; runs: string[]; opCount: number } | { ok: false; error: string } {
  const bl = blockLines(runs);
  const parsed = parseTSV(output);
  if (!parsed.ok) return parsed;
  const N = bl.display.length;
  const valid: EditOp[] = [];
  let extraText = '';
  let extraCount = 0;
  for (const op of parsed.ops) {
    if (op.n >= 1 && op.m >= op.n && op.m <= N) {
      valid.push(op);
      continue;
    }
    // Hallucinated extra lines beyond the input snapshot are never applied to
    // real lines. For a single-line input the model sometimes splits its
    // rewrite across "line 1" and "line 2"; fold that extra text into line 1.
    if (op.n > N && op.m === op.n && op.find === '' && op.replace.trim() !== '') {
      if (N === 1) {
        extraText = extraText ? joinLines([extraText, op.replace.trim()]) : op.replace.trim();
        extraCount++;
      }
      continue;
    }
    if (op.n > N || op.m > N) continue; // ignore hallucinated extra line references
    return { ok: false, error: `line out of range: ${op.n}` };
  }
  if (valid.length === 0 && extraCount === 0) return { ok: false, error: 'no applicable edits' };
  const res = applyOps(bl.display, valid);
  if (!res.ok) return res;
  const lines = res.lines.slice();
  if (extraCount > 0 && lines.length === 1) {
    lines[0] = joinLines([lines[0], extraText]);
  }
  if (res.opCount === 0 && extraCount === 0) return { ok: true, runs, opCount: 0 };

  // Restore terminal punctuation for lines whose replacement dropped it.
  const restored = lines.map((line, i) => restorePunctuation(line, bl.full[i]));
  // Distribute lines back to runs. Line counts may change; run boundaries are
  // tracked by the number of lines each run originally produced.
  const counts = new Array(runs.length).fill(0);
  for (const r of bl.runOf) counts[r]++;
  const newRuns: string[] = [];
  let cursor = 0;
  const originalLinesPerRun = counts;
  for (let r = 0; r < runs.length; r++) {
    if (originalLinesPerRun[r] === 0) {
      newRuns.push(runs[r]);
      continue;
    }
    // Last run takes any remaining lines (edits can merge lines across the boundary).
    const take = r === runs.length - 1 ? restored.length - cursor : originalLinesPerRun[r];
    const slice = restored.slice(cursor, cursor + take);
    cursor += take;
    newRuns.push(joinLines(slice));
  }
  if (cursor < restored.length) {
    // Append leftovers to the last run.
    const rest = restored.slice(cursor);
    newRuns[newRuns.length - 1] = joinLines([newRuns[newRuns.length - 1], ...rest]);
  }
  return { ok: true, runs: newRuns, opCount: res.opCount + extraCount };
}

function restorePunctuation(line: string, originalFull: string | undefined): string {
  const trimmed = line.trim();
  if (!trimmed) return trimmed;
  if (TERMINATORS.test(trimmed)) return trimmed;
  if (!originalFull) return trimmed;
  const m = originalFull.match(/[。！？!?…；;.,]$/);
  if (!m) return trimmed;
  const p = m[0];
  if (p === '.' || p === '。') {
    // Restore the original language's full stop if the line still looks like prose.
    if (containsCJK(originalFull)) return trimmed + '。';
    return trimmed + '.';
  }
  return trimmed + p;
}

/** Reconstruct the full block text (all runs joined) — protected runs are excluded. */
export function runsToPlain(runs: string[]): string {
  return runs.join(' ');
}
