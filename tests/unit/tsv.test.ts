import { describe, it, expect } from 'vitest';
import { parseTSV, applyOps, applyTSV } from '../../src/core/tsv';

const S = ['alpha one', 'beta two', 'gamma three', 'delta four'];

describe('parseTSV', () => {
  it('parses all documented forms', () => {
    const out = ['2', '2\t4', '2\t\tredundant', '2\t\told\tnew', '2\t\t\twhole', '2\t4\t\tall', '2\t4\tstart*end\tnew'].join('\n');
    const r = parseTSV(out);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ops).toHaveLength(7);
    expect(r.ops[0]).toMatchObject({ n: 2, m: 2, find: '', replace: '' });
    expect(r.ops[1]).toMatchObject({ n: 2, m: 4 });
    expect(r.ops[2]).toMatchObject({ n: 2, m: 2, find: 'redundant', replace: '' });
    expect(r.ops[3]).toMatchObject({ n: 2, m: 2, find: 'old', replace: 'new' });
    expect(r.ops[4]).toMatchObject({ n: 2, m: 2, find: '', replace: 'whole' });
    expect(r.ops[5]).toMatchObject({ n: 2, m: 4, find: '', replace: 'all' });
    expect(r.ops[6]).toMatchObject({ n: 2, m: 4, find: 'start*end', replace: 'new' });
  });

  it('rejects bad line numbers and malformed fields', () => {
    expect(parseTSV('x\t\ty').ok).toBe(false);
    expect(parseTSV('0').ok).toBe(false);
    expect(parseTSV('3\t1').ok).toBe(false);
    expect(parseTSV('1\t2\t3\t4\t5').ok).toBe(false);
  });

  it('accepts empty output as zero ops', () => {
    const r = parseTSV('');
    expect(r.ok && r.ops.length === 0).toBe(true);
  });
});

describe('applyOps', () => {
  it('deletes a single line', () => {
    const r = applyTSV(S, '2');
    expect(r.ok && r.lines).toEqual(['alpha one', 'gamma three', 'delta four']);
  });

  it('deletes a line range', () => {
    const r = applyTSV(S, '2\t4');
    expect(r.ok && r.lines).toEqual(['alpha one']);
  });

  it('deletes a unique substring', () => {
    const r = applyTSV(S, '2\t\t two');
    expect(r.ok && r.lines[1]).toBe('beta');
  });

  it('replaces a substring', () => {
    const r = applyTSV(S, '2\t\tbeta\tBETA');
    expect(r.ok && r.lines[1]).toBe('BETA two');
  });

  it('replaces a whole line keeping line count', () => {
    const r = applyTSV(S, '3\t\t\tGAMMA');
    expect(r.ok && r.lines[2]).toBe('GAMMA');
  });

  it('replaces a multi-line range with one line', () => {
    const r = applyTSV(S, '2\t3\t\tMERGED');
    expect(r.ok && r.lines).toEqual(['alpha one', 'MERGED', 'delta four']);
  });

  it('supports glob replace', () => {
    const r = applyTSV(S, '2\t4\tgamma*four\tX');
    expect(r.ok && r.lines).toEqual(['alpha one', 'beta two', 'X']);
  });

  it('rejects non-unique literal match', () => {
    const r = applyTSV(['x y x', 'b'], '1\t\tx\tz');
    expect(r.ok).toBe(false);
  });

  it('rejects out-of-range lines', () => {
    const r = applyTSV(S, '9');
    expect(r.ok).toBe(false);
    const r2 = applyTSV(S, '2\t9');
    expect(r2.ok).toBe(false);
  });

  it('rejects overlapping edits', () => {
    const r = applyTSV(S, '2\t\tbeta\tX\n2\t2\t\tY');
    expect(r.ok).toBe(false);
  });

  it('rejects an edit whose find does not exist', () => {
    const r = applyTSV(S, '2\t\tnope\tX');
    expect(r.ok).toBe(false);
  });

  it('applies multiple disjoint edits simultaneously against the original snapshot', () => {
    const r = applyTSV(S, '1\t\tone\t1\n3\t\t\tTHREE\n4');
    expect(r.ok && r.lines).toEqual(['alpha 1', 'beta two', 'THREE']);
  });

  it('rejects edits that cross line boundaries via find', () => {
    const r = applyTSV(S, '1\t2\taone\tbeta\tX');
    // find contains a tab -> parsed as 5 fields -> rejected by parser
    expect(r.ok).toBe(false);
  });

  it('strips accidental code fences', () => {
    const r = applyTSV(S, '```\n2\t\t\tB\n```');
    expect(r.ok && r.lines[1]).toBe('B');
  });
});

describe('parseTSV line variants', () => {
  it('handles duplicate identical whole-line edits as conflict', () => {
    const parsed = parseTSV('2\t\t\tA\n2\t\t\tB');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const r = applyOps(S, parsed.ops);
    expect(r.ok).toBe(false);
  });
});
