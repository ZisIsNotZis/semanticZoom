import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { store } from '../store/store';
import { formatPercent } from '../core/levels';
import { localBackendOf, LOCAL_BACKENDS, type AppConfig } from '../store/config';

interface Props {
  onOpenFile: (file: File) => void;
}

export function TopBar({ onOpenFile }: Props) {
  useSyncExternalStore(store.subscribe, () => store.uiVersion);
  const config = store.getConfig();
  const status = store.status;
  const progress = store.getProgress();
  const doc = store.doc;
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [urlDraft, setUrlDraft] = useState(config.baseUrl);
  const [tokenDraft, setTokenDraft] = useState(config.token);
  useEffect(() => {
    setUrlDraft(config.baseUrl);
  }, [config.baseUrl]);
  useEffect(() => {
    setTokenDraft(config.token);
  }, [config.token]);

  const applyUrl = () => {
    if (urlDraft.trim() !== config.baseUrl) store.updateConfig({ baseUrl: urlDraft.trim() }, { refreshModels: true });
  };
  const applyToken = () => {
    if (tokenDraft !== config.token) store.updateConfig({ token: tokenDraft }, { refreshModels: true });
  };

  const currentBackend = localBackendOf(config.baseUrl);
  const backendOptions = LOCAL_BACKENDS.filter((b) => b.id === currentBackend || status.reachableBackends.includes(b.id));
  const backendEnabled = backendOptions.length > 1;

  const prefetchLabel = progress.prefetchDone ? '完成' : `${progress.prefetchPercent}%`;
  const connectionTitle =
    status.connection === 'ok' ? `已连接 ${config.baseUrl}` :
    status.connection === 'checking' ? '正在连接…' :
    status.connection === 'error' ? `连接错误：${status.error ?? ''}` :
    '未连接';

  const failures = store.failurePanelOpen ? store.getFailures() : [];
  const skipped = store.failurePanelOpen ? store.getSkipped() : [];
  const hasFailures = progress.failures > 0;

  return (
    <>
    <header className="topbar">
      <div className="tb-left">
        <span className="brand" title="Semantic Zoom Document Viewer">semanticZoom</span>
        <input
          ref={fileRef}
          type="file"
          className="hidden-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onOpenFile(f);
            e.currentTarget.value = '';
          }}
        />
        <button className="btn" onClick={() => fileRef.current?.click()} title="打开本地文档（也可直接拖入）">
          打开
        </button>
        <span className="filename" title={doc?.name ?? ''}>{doc ? doc.name : '未打开文档'}</span>
        <span className="density" title={`目标语义密度 D(k) = 0.9^k，k ∈ [-15, 29]`}>
          k={store.kTarget} · {formatPercent(store.kTarget)}
        </span>
        {doc && (
          <span className="progress" title="视口完成/视口总数 · 活跃请求(+排队) · 新生成 · 缓存命中 · 预取进度">
            {progress.visibleDone}/{progress.visibleTotal}
            {' · '}请求 {progress.active}{progress.queued > 0 ? `+${progress.queued}` : ''}
            {' · '}新 {progress.generations}
            {' · '}缓 {progress.cacheHits}
            {' · '}预 {prefetchLabel}
          </span>
        )}
        {progress.failures > 0 && (
          <button
            className={`failure-chip ${store.failurePanelOpen ? 'active' : ''}`}
            onClick={() => (store.failurePanelOpen ? store.hideFailurePanel() : store.showFailurePanel())}
            title="部分语义变换失败，点击查看错误详情"
          >
            失败 {progress.failures} ▾
          </button>
        )}
        {progress.skipped > 0 && (
          <button
            className="skipped-chip"
            onClick={() => (store.failurePanelOpen ? store.hideFailurePanel() : store.showFailurePanel())}
            title="部分短文本未能被模型改写，已保持原文（点击查看详情/重试）"
          >
            跳过 {progress.skipped}
          </button>
        )}
        {store.loadError && (
          <span className="error-chip" title={store.loadError}>{store.loadError}</span>
        )}
      </div>

      <div className="tb-right">
        <span
          className={`conn-dot conn-${status.connection}`}
          title={connectionTitle}
        />
        <label className="field" title="OpenAI-compatible API Base URL（自动补全 /v1）">
          <span>API</span>
          <input
            className="input url-input"
            type="text"
            value={urlDraft}
            spellCheck={false}
            onChange={(e) => setUrlDraft(e.target.value)}
            onBlur={applyUrl}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                applyUrl();
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="http://127.0.0.1:9941/v1"
          />
        </label>
        <label className="field" title="Bearer Token（仅保存在本机 Local Storage）">
          <span>Token</span>
          <input
            className="input token-input"
            type="password"
            value={tokenDraft}
            spellCheck={false}
            onChange={(e) => setTokenDraft(e.target.value)}
            onBlur={applyToken}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                applyToken();
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="(可选)"
          />
        </label>
        <label className="field" title="模型（来自 GET /models）">
          <span>模型</span>
          <select
            className="input model-select"
            value={config.model}
            onChange={(e) => store.updateConfig({ model: e.target.value })}
          >
            {config.model && !status.models.includes(config.model) && (
              <option value={config.model}>{config.model}</option>
            )}
            {status.models.length === 0 && !config.model && <option value="">(无)</option>}
            {status.models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <button
          className="btn icon-btn"
          title="刷新模型列表"
          onClick={() => {
            void store.refreshModels();
            void store.probeBackends();
          }}
        >
          ⟳
        </button>
        <label className="field" title={backendEnabled ? '切换本机 llama-server 设备端点' : '未检测到其他本地硬件后端，使用 External / Auto'}>
          <span>后端</span>
          <select
            className="input backend-select"
            value={currentBackend ?? 'external'}
            disabled={!backendEnabled}
            onChange={(e) => store.switchBackend(e.target.value)}
          >
            {!currentBackend && <option value="external">External / Auto</option>}
            {backendOptions.map((b) => (
              <option key={b.id} value={b.id}>{b.label}</option>
            ))}
          </select>
        </label>
        <label className="field check" title="在模型输入中为每个物理行添加显式 1-based 行号前缀（不影响缓存）">
          <input
            type="checkbox"
            checked={config.lineNumbers}
            onChange={(e) => store.updateConfig({ lineNumbers: e.target.checked } as Partial<AppConfig>)}
          />
          <span>行号</span>
        </label>
        <label className="field" title="预取积极程度：0% 仅按需处理视口；100% 后台覆盖全文所有语义等级">
          <span>预取</span>
          <input
            type="range"
            className="prefetch-range"
            min={0}
            max={100}
            step={5}
            value={config.prefetch}
            onChange={(e) => store.updateConfig({ prefetch: Number(e.target.value) })}
          />
          <span className="mono-num">{config.prefetch}%</span>
        </label>
        <label className="field" title="最大并发请求数（1–16）">
          <span>并发</span>
          <input
            className="input concurrency-input"
            type="number"
            min={1}
            max={16}
            value={config.concurrency}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 1 && n <= 16) store.updateConfig({ concurrency: Math.round(n) });
            }}
          />
        </label>
      </div>
    </header>
    {store.failurePanelOpen && (hasFailures || progress.skipped > 0) && (
      <>
        <div className="failure-backdrop" onClick={() => store.hideFailurePanel()} />
        <div className="failure-panel" role="dialog" aria-label="语义变换失败详情">
          <div className="fp-head">
            <strong>失败 {progress.failures} 处 · 跳过 {progress.skipped} 处</strong>
            <span className="fp-hint">原文均保持不变；可单独重试或全部重试</span>
            <button className="btn" onClick={() => store.retryFailed()}>全部重试</button>
            <button className="btn" onClick={() => store.hideFailurePanel()}>关闭</button>
          </div>
          {failures.length === 0 && skipped.length === 0 && <div className="fp-empty">没有记录</div>}
          {skipped.length > 0 && <div className="fp-section">短文本被跳过（模型原样返回或拆行，已按饱和处理）</div>}
          {skipped.map((f) => (
            <div key={`s-${f.key}`} className={`fp-item skipped ${store.failurePanelFocus === f.blockId ? 'focus' : ''}`}>
              <div className="fp-row">
                <span className="fp-loc">Block #{f.index} · k={f.level > 0 ? '+' : ''}{f.level}</span>
                <span className="fp-msg skip-msg">{f.message}</span>
                <span className="fp-meta">跳过 · 尝试 {f.attempts} 次</span>
                <button className="btn" onClick={() => store.retryFailure(f.key)}>重试</button>
              </div>
              {f.snippet && <div className="fp-snippet">原文片段：{f.snippet}…</div>}
              <details className="fp-raw">
                <summary>查看模型原始输出</summary>
                <pre>{f.raw ?? '(请求未成功，无模型输出)'}</pre>
              </details>
            </div>
          ))}
          {failures.length > 0 && skipped.length > 0 && <div className="fp-section">变换失败</div>}
          {failures.map((f) => (
            <div key={f.key} className={`fp-item ${store.failurePanelFocus === f.blockId ? 'focus' : ''}`}>
              <div className="fp-row">
                <span className="fp-loc">Block #{f.index} · k={f.level > 0 ? '+' : ''}{f.level}</span>
                <span className="fp-msg">{f.message}</span>
                <span className="fp-meta">{f.kind ?? 'error'} · 尝试 {f.attempts} 次</span>
                <button className="btn" onClick={() => store.retryFailure(f.key)}>重试</button>
              </div>
              {f.snippet && <div className="fp-snippet">原文片段：{f.snippet}…</div>}
              <details className="fp-raw">
                <summary>查看模型原始输出</summary>
                <pre>{f.raw ?? '(请求未成功，无模型输出)'}</pre>
              </details>
            </div>
          ))}
        </div>
      </>
    )}
    </>
  );
}
