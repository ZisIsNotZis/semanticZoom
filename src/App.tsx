import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TopBar } from './components/TopBar';
import { DocView } from './components/DocView';
import { PdfView } from './components/PdfView';
import { store } from './store/store';
import { parseDocument } from './document';
import type { ParsedDocument } from './document/types';
import { clampK } from './core/levels';

const WHEEL_THRESHOLD = 50;

export default function App() {
  useSyncExternalStore(store.subscribe, () => store.uiVersion);
  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  const [dragging, setDragging] = useState(false);
  const wheelAcc = useRef(0);
  const mainRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void store.refreshModels();
    void store.probeBackends();
    (window as unknown as { __sz: unknown }).__sz = { store };
  }, []);

  const openFile = useCallback(async (file: File) => {
    try {
      store.setLoadError(null);
      const buf = await file.arrayBuffer();
      const parsed = await parseDocument(file.name, buf);
      if (parsed.blocks.length === 0 && parsed.type !== 'pdf') {
        store.setLoadError(`未能从 ${file.name} 中解析出文本内容`);
      }
      setDoc(parsed);
      store.setDocument(parsed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.setLoadError(`解析失败：${msg}`);
    }
  }, []);

  // window drag & drop
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer) return;
      const file = e.dataTransfer.files?.[0];
      if (file) {
        e.preventDefault();
        setDragging(false);
        void openFile(file);
      }
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [openFile]);

  // Shift + Wheel: semantic density. Ctrl+Wheel is left to the browser.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!store.doc) return;
      e.preventDefault();
      const target = e.target as HTMLElement | null;
      if (target && !target.closest('.doc-scroll')) return;
      const modeScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dy = e.deltaY * modeScale;
      if (!Number.isFinite(dy) || dy === 0) return;
      wheelAcc.current += dy;
      if (Math.abs(wheelAcc.current) < WHEEL_THRESHOLD) return;
      // Wheel up (negative deltaY) = zoom in = expand (k-1); wheel down = compress (k+1).
      const step = wheelAcc.current < 0 ? -1 : 1;
      wheelAcc.current = 0;
      const next = clampK(store.kTarget + step);
      store.setTargetK(next, step > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="app">
      <TopBar onOpenFile={(f) => void openFile(f)} />
      <main className="viewer" ref={mainRef}>
        {!doc && (
          <div className="empty">
            <div className="empty-title">semanticZoom</div>
            <div className="empty-sub">语义缩放文档阅读器 · 拖入文件或点击顶栏「打开」</div>
            <div className="empty-formats">
              支持 TXT · Markdown · PDF · DOCX · HTML · CSV/TSV · JSON/YAML/XML · 常见源代码
            </div>
            <div className="empty-hint">
              <span><kbd>Shift</kbd> + 滚轮 调整语义密度（上滚更详细，下滚更凝练）</span>
              <span><kbd>Ctrl</kbd> + 滚轮 浏览器原生缩放</span>
            </div>
          </div>
        )}
        {doc && doc.type === 'pdf' && <PdfView doc={doc} />}
        {doc && doc.type !== 'pdf' && <DocView doc={doc} />}
      </main>
      {dragging && <div className="drop-overlay">释放以打开文档</div>}
    </div>
  );
}
