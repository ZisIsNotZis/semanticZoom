import { describe, it, expect } from 'vitest';
import { clampK, K_MIN, K_MAX, K_COUNT, density, fontScale, formatPercent } from '../../src/core/levels';
import { blockLines, applyTSVToRuns, joinLines, toDisplayLine } from '../../src/core/lines';
import { apiRoot } from '../../src/llm/client';

describe('levels', () => {
  it('has 45 levels from -15 to 29', () => {
    expect(K_MIN).toBe(-15);
    expect(K_MAX).toBe(29);
    expect(K_COUNT).toBe(45);
    expect(clampK(-99)).toBe(-15);
    expect(clampK(99)).toBe(29);
  });

  it('density follows 0.9^k', () => {
    expect(density(0)).toBe(1);
    expect(density(1)).toBeCloseTo(0.9, 10);
    expect(density(-1)).toBeCloseTo(1 / 0.9, 10);
    expect(density(29)).toBeCloseTo(0.0471, 3);
    expect(density(-15)).toBeCloseTo(4.857, 3);
  });

  it('font scale is inverse sqrt density', () => {
    expect(fontScale(0)).toBe(1);
    expect(fontScale(1)).toBeCloseTo(Math.pow(0.9, -0.5), 10);
  });

  it('formats percent', () => {
    expect(formatPercent(0)).toBe('100.0%');
    expect(formatPercent(1)).toBe('90.0%');
  });
});

describe('lines', () => {
  it('keeps ? and ! but strips safe trailing period', () => {
    expect(toDisplayLine('你好。')).toBe('你好');
    expect(toDisplayLine('Hello.')).toBe('Hello');
    expect(toDisplayLine('你好吗？')).toBe('你好吗？');
    expect(toDisplayLine('Wow!')).toBe('Wow!');
  });

  it('builds one display line per sentence', () => {
    const bl = blockLines(['第一句。第二句？第三句！']);
    expect(bl.display).toEqual(['第一句', '第二句？', '第三句！']);
  });

  it('applies whole-line replacement via TSV and restores punctuation', () => {
    const runs = ['深度学习模型的性能取决于数据质量。如果数据有噪声，模型难以学习规律。'];
    const out = '1\t\t\t深度学习模型的性能取决于数据质量\n2\t\t\t噪声会让模型难以学习规律';
    const res = applyTSVToRuns(runs, out);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.runs[0]).toBe('深度学习模型的性能取决于数据质量。噪声会让模型难以学习规律。');
  });

  it('handles English spacing when joining lines', () => {
    expect(joinLines(['One.', 'Two.'])).toBe('One. Two.');
    expect(joinLines(['一。', '二。'])).toBe('一。二。');
  });

  it('folds a hallucinated inline split for single-line input', () => {
    const runs = ['另一个段落用来测试后台预取是否能够覆盖所有语义等级，并在全部完成后自动停止。'];
    const out = '1\t\t\t测试后台预取覆盖所有语义等级\n2\t\t\t后台预取完成后自动停止';
    const res = applyTSVToRuns(runs, out);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.runs[0]).toContain('测试后台预取覆盖所有语义等级');
    expect(res.runs[0]).toContain('自动停止');
  });

  it('ignores out-of-range extra commands when valid edits exist', () => {
    const runs = ['这是第一句完整的话。这是第二句完整的话。'];
    const res = applyTSVToRuns(runs, '1\t\t\t这是更短的第一句\n5\t\t\t不存在的行');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.runs[0]).toBe('这是更短的第一句。这是第二句完整的话。');
  });

  it('keeps punctuation/code glue runs fixed and only sends prose runs', () => {
    const runs = ['、', 'FOV', '（见 ', '这是足够长的自然语言句子，用于测试切分。另一个完整的句子也在这里。', '）'];
    const bl = blockLines(runs);
    expect(bl.display).toEqual(['这是足够长的自然语言句子，用于测试切分', '另一个完整的句子也在这里']);
    expect(bl.runOf).toEqual([3, 3]);
    const res = applyTSVToRuns(runs, '1\t\t\t这是足够长的自然语言句子\n2\t\t\t另一个完整句子也在这里');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.runs[0]).toBe('、');
    expect(res.runs[1]).toBe('FOV');
    expect(res.runs[2]).toBe('（见 ');
    expect(res.runs[3]).toBe('这是足够长的自然语言句子。另一个完整句子也在这里。');
    expect(res.runs[4]).toBe('）');
  });

  it('keeps unchanged text identical when editing part', () => {
    const runs = ['第一句。第二句。第三句。'];
    const res = applyTSVToRuns(runs, '2\t\t\t改过的第二句');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.runs[0]).toBe('第一句。改过的第二句。第三句。');
  });
});

describe('apiRoot', () => {
  it('normalizes base urls without duplicating /v1', () => {
    expect(apiRoot('http://127.0.0.1:9941')).toBe('http://127.0.0.1:9941/v1');
    expect(apiRoot('http://127.0.0.1:9941/')).toBe('http://127.0.0.1:9941/v1');
    expect(apiRoot('http://127.0.0.1:9941/v1')).toBe('http://127.0.0.1:9941/v1');
    expect(apiRoot('http://127.0.0.1:9941/v1/')).toBe('http://127.0.0.1:9941/v1');
    expect(apiRoot('http://127.0.0.1:9941/v1/chat/completions')).toBe('http://127.0.0.1:9941/v1');
    expect(apiRoot('https://api.example.com/openai/v1')).toBe('https://api.example.com/openai/v1');
  });
});
