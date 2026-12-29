// Transform one block's text by one semantic level using the LLM + TSV protocol.

import { buildUserMessage, systemPrompt } from '../core/prompts';
import { blockLines, applyTSVToRuns } from '../core/lines';
import { chatComplete, type ChatMessage, type LlmConfig, type LlmError } from './client';

export interface TransformOutcome {
  ok: boolean;
  runs?: string[];
  error?: string;
  errorKind?: LlmError['kind'] | 'protocol' | 'direction' | 'noop';
  attempts: number;
  latencyMs: number;
  raw?: string;
}

export function textLength(runs: string[]): number {
  return runs.join('').replace(/\s+/g, ' ').trim().length;
}

/** Acceptable length ratio band (target 0.9 for shrink, 1.111 for expand). */
export const RATIO_BAND = {
  shrink: [0.4, 0.995] as [number, number],
  expand: [1.005, 2.2] as [number, number],
};

export interface TransformOptions {
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxAttempts?: number;
  grammar?: string;
}

/**
 * @param direction 1 = shrink (to 90%), -1 = expand (to 111%)
 */
export async function transformRuns(
  llm: LlmConfig,
  runs: string[],
  direction: 1 | -1,
  explicitNumbers: boolean,
  opts: TransformOptions = {},
): Promise<TransformOutcome> {
  const started = performance.now();
  const lines = blockLines(runs);
  if (lines.display.length === 0) {
    return { ok: false, error: 'no editable text', errorKind: 'noop', attempts: 0, latencyMs: 0 };
  }
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(direction) },
    { role: 'user', content: buildUserMessage(lines.display, explicitNumbers) },
  ];
  const oldLen = textLength(runs);
  const maxAttempts = opts.maxAttempts ?? 2;
  let lastError = '';
  let lastKind: TransformOutcome['errorKind'] = 'protocol';
  let attempts = 0;
  let raw = '';
  const inputChars = lines.display.join(' ').length;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    attempts++;
    const res = await chatComplete(llm, messages, {
      maxTokens: opts.maxTokens ?? Math.min(2048, Math.max(512, Math.ceil(inputChars * 3))),
      timeoutMs: opts.timeoutMs ?? 30000,
      signal: opts.signal,
      grammar: opts.grammar,
      temperature: attempt === 0 ? 0.3 : 0.65,
    });
    if (!res.ok) {
      lastError = res.error.message;
      lastKind = res.error.kind;
      if (res.error.kind === 'aborted' || res.error.kind === 'auth' || res.error.kind === 'model') break;
      continue;
    }
    raw = res.content.trim();
    if (raw === '') {
      lastError = 'empty edit output';
      lastKind = 'noop';
      continue;
    }
    const applied = applyTSVToRuns(runs, raw);
    if (!applied.ok) {
      lastError = `invalid edit: ${applied.error}`;
      lastKind = 'protocol';
      continue;
    }
    if (applied.opCount === 0) {
      lastError = 'empty edit output';
      lastKind = 'noop';
      continue;
    }
    const newLen = textLength(applied.runs);
    if (newLen === 0) {
      lastError = 'edit produced empty text';
      lastKind = 'protocol';
      continue;
    }
    const ratio = newLen / Math.max(1, oldLen);
    const [lo, hi] = direction === 1 ? RATIO_BAND.shrink : RATIO_BAND.expand;
    if (ratio < lo || ratio > hi) {
      lastError = direction === 1
        ? `length not condensed correctly (${(ratio * 100).toFixed(0)}%)`
        : `length not expanded correctly (${(ratio * 100).toFixed(0)}%)`;
      lastKind = 'direction';
      continue;
    }
    return { ok: true, runs: applied.runs, attempts, latencyMs: performance.now() - started, raw };
  }
  return {
    ok: false,
    error: lastError,
    errorKind: lastKind,
    attempts,
    latencyMs: performance.now() - started,
    raw,
  };
}
