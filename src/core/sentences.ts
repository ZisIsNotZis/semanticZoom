// Deterministic, lossless, reversible sentence splitting.
// A sentence is kept as { text, trail } so that join(split(s)) === s.

export interface Sentence {
  /** Sentence content without the trailing delimiter/whitespace. */
  text: string;
  /** Trailing punctuation and whitespace belonging to the sentence. */
  trail: string;
}

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF]/;

export function containsCJK(s: string): boolean {
  return CJK_RE.test(s);
}

// Common English abbreviations that must not terminate a sentence.
const ABBREV = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e',
  'fig', 'no', 'vol', 'pp', 'al', 'inc', 'ltd', 'co', 'corp', 'dept', 'est',
  'approx', 'min', 'max', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug',
  'sep', 'sept', 'oct', 'nov', 'dec', 'u.s', 'u.k', 'a.m', 'p.m',
]);

function isAbbrev(word: string): boolean {
  return ABBREV.has(word.toLowerCase().replace(/^[("'\[]+/, ''));
}

/** Returns true if the '.' at position i ends a sentence. */
function dotIsBoundary(s: string, i: number): boolean {
  const prev = s[i - 1] ?? '';
  const next = s[i + 1] ?? '';
  // Decimal numbers: 3.14
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  // Version numbers, ellipsis, file extensions, URLs, domains
  if (next === '.' || prev === '.') return false;
  if (/[A-Za-z0-9_.\-/:@#%&=+~]/.test(next)) {
    // "e.g." / "example.com" / "foo.bar" are not boundaries
    return false;
  }
  if (/[A-Za-z0-9_\-]/.test(prev)) {
    // Check abbreviation right before the dot.
    let start = i;
    while (start > 0 && /[A-Za-z.]/.test(s[start - 1])) start--;
    const word = s.slice(start, i);
    if (word.length === 1 && /[A-Za-z]/.test(word) && /[A-Z]/.test(word)) {
      // Initials: "J. K. Rowling"
      return false;
    }
    if (isAbbrev(word)) return false;
  }
  // Ellipsis "..." followed by word char already excluded above; treat "..." run as one boundary handled by caller
  return true;
}

function isAsciiWordChar(ch: string): boolean {
  return /[A-Za-z0-9_\u00C0-\u024F]/.test(ch);
}

/**
 * Split text into sentences. Concatenating text+trail always restores the input.
 */
export function splitSentences(input: string): Sentence[] {
  const out: Sentence[] = [];
  const n = input.length;
  let start = 0;

  const push = (endContent: number, endTrail: number) => {
    if (endContent <= start && endTrail <= start) return;
    out.push({ text: input.slice(start, endContent), trail: input.slice(endContent, endTrail) });
    start = endTrail;
  };

  for (let i = 0; i < n; i++) {
    const c = input[i];
    let boundary = false;

    if (c === '。' || c === '！' || c === '？' || c === '；' || c === '…') {
      boundary = true;
    } else if (c === '!' || c === '?') {
      boundary = true;
    } else if (c === '.') {
      // Only treat '.' as boundary when followed by end/space/newline/close-quote
      // and not part of a number/abbreviation/domain/ellipsis.
      if (i + 1 >= n || /[\s"'”’)\]}]/.test(input[i + 1])) {
        boundary = dotIsBoundary(input, i);
      }
    }

    if (!boundary) continue;

    // Extend through consecutive punctuation (e.g. "?!", "……", "。”").
    const punctStart = i;
    let j = i + 1;
    while (j < n && /[。！？!?…；;]/.test(input[j])) j++;

    // Include closing quotes/brackets belonging to the sentence.
    const closers = '”’"\')]》」』】';
    while (j < n && closers.includes(input[j])) j++;

    // Decide whether a delimiter ends a sentence:
    // - CJK terminators always end a sentence (even when next char is CJK without space).
    // - For semicolons, they are only a boundary when followed by whitespace or CJK.
    // - Latin delimiters must be followed by whitespace, closing/EOF; otherwise it's not a boundary
    //   (e.g. "Hi!there" or "a?b").
    if (c === '；' || c === ';') {
      if (j < n && !/[\s]/.test(input[j]) && !containsCJK(input[j])) {
        continue;
      }
    } else if (c === '!' || c === '?' || c === '.') {
      if (j < n && !/[\s]/.test(input[j]) && !/[\u3400-\u9FFF\uF900-\uFAFF]/.test(input[j]) && closers.indexOf(input[j - 1]) < 0) {
        continue;
      }
    }

    // Words such as "e.g." were rejected in dotIsBoundary; check again for '!'/'?' preceded by nothing weird.
    // Include trailing spaces (not newlines) as part of trail; newlines form their own separator.
    while (j < n && (input[j] === ' ' || input[j] === '\t')) j++;
    push(punctStart, j);
    i = j - 1;
  }

  if (start < n) {
    out.push({ text: input.slice(start), trail: '' });
  }
  return out;
}

function countTrailingSpaces(s: string, from: number, to: number): number {
  let k = 0;
  while (to - 1 - k >= from && (s[to - 1 - k] === ' ' || s[to - 1 - k] === '\t')) k++;
  return k;
}

export function joinSentences(sentences: Sentence[]): string {
  let out = '';
  for (const s of sentences) out += s.text + s.trail;
  return out;
}

/**
 * Text given to the model for a sentence: trailing period / Chinese full stop are
 * omitted (safe to drop, restored on output); question/exclamation marks are kept.
 */
export function modelLineText(s: Sentence): string {
  return s.text;
}

/** Whether a sentence is worth sending to the model (has at least one letter/digit). */
export function isNaturalSentence(s: Sentence): boolean {
  return /[A-Za-z0-9\u3400-\u9FFF\uF900-\uFAFF]/.test(s.text);
}
