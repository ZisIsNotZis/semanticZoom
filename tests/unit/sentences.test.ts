import { describe, it, expect } from 'vitest';
import { splitSentences, joinSentences } from '../../src/core/sentences';

describe('splitSentences', () => {
  it('splits Chinese sentences losslessly', () => {
    const text = '深度学习效果很好。你觉得呢？我也这么认为！';
    const s = splitSentences(text);
    expect(s.map((x) => x.text)).toEqual(['深度学习效果很好', '你觉得呢', '我也这么认为']);
    expect(joinSentences(s)).toBe(text);
  });

  it('splits English sentences and keeps spacing', () => {
    const text = 'This is first. This is second! Is this third? Yes.';
    const s = splitSentences(text);
    expect(s.map((x) => x.text)).toEqual(['This is first', 'This is second', 'Is this third', 'Yes']);
    expect(joinSentences(s)).toBe(text);
  });

  it('does not split decimals, versions, domains, abbreviations', () => {
    const text = 'Version 3.14 was released by Dr. Smith at example.com in Jan. 2024. It works.';
    const s = splitSentences(text);
    expect(s.map((x) => x.text)).toEqual([
      'Version 3.14 was released by Dr. Smith at example.com in Jan. 2024',
      'It works',
    ]);
  });

  it('handles ellipsis and closing quotes', () => {
    const text = '他说：“你好。”然后走了……我们继续等！';
    const s = splitSentences(text);
    expect(joinSentences(s)).toBe(text);
    expect(s.length).toBe(3);
  });

  it('keeps mixed Chinese-English sentences', () => {
    const text = '我们使用 PyTorch 2.0 训练模型。The loss is 0.123. 效果不错！';
    const s = splitSentences(text);
    expect(joinSentences(s)).toBe(text);
    expect(s.length).toBe(3);
  });

  it('is lossless on arbitrary special text (no terminators)', () => {
    const text = 'no punctuation here at all';
    const s = splitSentences(text);
    expect(s).toHaveLength(1);
    expect(joinSentences(s)).toBe(text);
  });

  it('does not split URL paths', () => {
    const text = 'Visit https://example.com/a.b/c for details. Thanks.';
    const s = splitSentences(text);
    expect(s.length).toBe(2);
    expect(joinSentences(s)).toBe(text);
  });
});
