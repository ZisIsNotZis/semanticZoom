import { describe, it, expect } from 'vitest';
import { transformRuns, textLength } from '../../src/llm/transform';
import { TSV_GRAMMAR } from '../../src/core/prompts';

const run = process.env.LLM_INTEGRATION === '1';
const BASE = process.env.LLM_BASE_URL ?? 'http://127.0.0.1:9941/v1';
const MODEL = process.env.LLM_MODEL ?? 'qwen3.5-0.8b';
const llm = { baseUrl: BASE, token: '', model: MODEL };

const ZH = ['深度学习模型的性能在很大程度上取决于训练数据的质量与规模。如果数据中存在大量噪声或标注错误，模型即使拥有更多的参数，也很难学习到可靠的规律。因此，在实际工程中，数据清洗和验证往往比单纯增加模型容量更为重要。'];
const EN = ['Deep learning models depend heavily on the quality and scale of their training data. If the data contains substantial noise or labeling errors, the model will struggle to learn reliable patterns even with more parameters. Therefore, in practice, data cleaning and validation are often more important than simply increasing model capacity.'];

describe.runIf(run)('real model transform (Qwen3.5-0.8B Q4_K_M)', () => {
  it('shrinks Chinese with explicit line numbers', async () => {
    const r = await transformRuns(llm, ZH, 1, true, { grammar: TSV_GRAMMAR });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ratio = textLength(r.runs!) / textLength(ZH);
    void 0; // , { ratio: ratio.toFixed(2), ms: Math.round(r.latencyMs), attempts: r.attempts, text: r.runs![0] });
    expect(ratio).toBeLessThan(0.995);
  }, 30000);

  it('shrinks English without line numbers', async () => {
    const r = await transformRuns(llm, EN, 1, false, { grammar: TSV_GRAMMAR });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ratio = textLength(r.runs!) / textLength(EN);
    console.log('en shrink noNum', { ratio: ratio.toFixed(2), ms: Math.round(r.latencyMs), text: r.runs![0] });
    expect(ratio).toBeLessThan(0.995);
  }, 30000);

  it('expands Chinese', async () => {
    const r = await transformRuns(llm, ZH, -1, false, { grammar: TSV_GRAMMAR });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ratio = textLength(r.runs!) / textLength(ZH);
    console.log('zh expand noNum', { ratio: ratio.toFixed(2), ms: Math.round(r.latencyMs), text: r.runs![0] });
    expect(ratio).toBeGreaterThan(1.005);
  }, 30000);

  it('expands English', async () => {
    const r = await transformRuns(llm, EN, -1, true, { grammar: TSV_GRAMMAR });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ratio = textLength(r.runs!) / textLength(EN);
    console.log('en expand num', { ratio: ratio.toFixed(2), ms: Math.round(r.latencyMs), text: r.runs![0] });
    expect(ratio).toBeGreaterThan(1.005);
  }, 30000);
});
