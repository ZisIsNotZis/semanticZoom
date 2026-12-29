import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { Block, ParsedDocument } from '../document/types';
import { store } from '../store/store';
import { fontScale } from '../core/levels';
import { renderBlockHtml } from './BlockView';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface PageInfo {
  num: number;
  width: number; // pdf units at scale 1
  height: number;
}

function PdfOverlay({ block, scale, pageHeight }: { block: Block; scale: number; pageHeight: number }) {
  const snap = useSyncExternalStore(store.subscribe, () => store.getBlockSnapshot(block.id));
  const ref = useRef<HTMLDivElement | null>(null);
  const prevRev = useRef(snap.rev);
  const prevFs = useRef<number | null>(null);
  const a = block.anchor!;
  // Small bleed so antialiased glyph edges of the original text are fully covered.
  const pad = Math.max(1, scale * 1.5);
  const left = a.x * scale - pad;
  const top = (pageHeight - a.y) * scale - pad;
  const width = Math.max(8, a.w * scale + pad * 2);
  const height = Math.max(8, a.h * scale + pad * 2);
  const level = snap.level;
  const baseFs = a.fontSize * scale;
  const html = renderBlockHtml(block, snap.runs);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let fs = baseFs * (level === 0 ? 1 : fontScale(level));
    el.style.fontSize = `${fs.toFixed(2)}px`;
    const H = el.clientHeight;
    if (level !== 0 && H > 0 && el.scrollHeight > H + 0.5) {
      let lo = 3;
      let hi = fs;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        el.style.fontSize = `${mid.toFixed(2)}px`;
        if (el.scrollHeight <= H + 0.5) lo = mid;
        else hi = mid;
      }
      fs = lo;
      el.style.fontSize = `${fs.toFixed(2)}px`;
    }
    if (prevRev.current !== snap.rev) {
      try {
        el.getAnimations().forEach((x) => x.cancel());
        el.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
      } catch { /* ignore */ }
    }
    prevRev.current = snap.rev;
    prevFs.current = fs;
  }, [snap.rev, level, baseFs, html]);

  if (level === 0) return null;
  return (
    <div
      ref={ref}
      className={`pdf-overlay ${snap.failed ? 'blk-failed' : ''}`}
      style={{ left, top, width, height }}
      title={snap.failed ? `Semantic transform failed: ${snap.failed}` : undefined}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function PdfView({ doc }: { doc: ParsedDocument }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [cssWidth, setCssWidth] = useState(820);
  const [error, setError] = useState<string | null>(null);
  const canvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});
  const textRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [renderTick, setRenderTick] = useState(0);

  const blocksByPage = useMemo(() => {
    const map = new Map<number, Block[]>();
    for (const b of doc.blocks) {
      if (!b.anchor) continue;
      const arr = map.get(b.anchor.page) ?? [];
      arr.push(b);
      map.set(b.anchor.page, arr);
    }
    return map;
  }, [doc]);

  // load document
  useEffect(() => {
    let cancelled = false;
    let loading: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setPdf(null);
    setPages([]);
    setError(null);
    (async () => {
      try {
        loading = pdfjsLib.getDocument({ data: new Uint8Array(doc.bytes.slice(0)) });
        const proxy = await loading.promise;
        if (cancelled) {
          void (loading as unknown as { destroy(): Promise<void> }).destroy();
          return;
        }
        const infos: PageInfo[] = [];
        for (let i = 1; i <= proxy.numPages; i++) {
          const page = await proxy.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          infos.push({ num: i, width: vp.width, height: vp.height });
        }
        if (!cancelled) {
          setPdf(proxy);
          setPages(infos);
          setRenderTick((t) => t + 1);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      if (loading) void loading.destroy();
    };
  }, [doc]);

  // responsive width
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let timer = 0;
    const compute = () => {
      const w = Math.max(320, Math.min(900, el.clientWidth - 48));
      setCssWidth((prev) => (Math.abs(prev - w) > 2 ? w : prev));
    };
    compute();
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(compute, 120);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  // render canvases + text layers
  useEffect(() => {
    if (!pdf || pages.length === 0) return;
    let cancelled = false;
    const tasks: Array<{ cancel: () => void }> = [];
    (async () => {
      for (const info of pages) {
        if (cancelled) break;
        const s = cssWidth / info.width;
        const canvas = canvasRefs.current[info.num];
        const textDiv = textRefs.current[info.num];
        if (!canvas) continue;
        try {
          const page = await pdf.getPage(info.num);
          if (cancelled) break;
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const vp = page.getViewport({ scale: s * dpr });
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.style.width = `${Math.round(info.width * s)}px`;
          canvas.style.height = `${Math.round(info.height * s)}px`;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          const task = page.render({ canvasContext: ctx, viewport: vp, canvas });
          tasks.push(task);
          await task.promise;
          if (cancelled) break;
          if (textDiv) {
            textDiv.innerHTML = '';
            textDiv.style.setProperty('--scale-factor', String(s));
            textDiv.style.setProperty('--total-scale-factor', String(s));
            try {
              const tl = new pdfjsLib.TextLayer({
                textContentSource: page.streamTextContent(),
                container: textDiv,
                viewport: page.getViewport({ scale: s }),
              });
              await tl.render();
            } catch {
              /* text layer is best-effort (selection only) */
            }
          }
        } catch (e) {
          if (!cancelled && (e as { name?: string })?.name !== 'RenderingCancelledException') {
            /* keep going for other pages */
          }
        }
      }
    })();
    return () => {
      cancelled = true;
      for (const t of tasks) {
        try {
          t.cancel();
        } catch { /* ignore */ }
      }
    };
  }, [pdf, pages, cssWidth, renderTick]);

  // viewport tracking for PDF blocks
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.bid;
          if (!id) continue;
          if (e.isIntersecting) {
            if (!visible.has(id)) {
              visible.add(id);
              changed = true;
            }
          } else if (visible.has(id)) {
            visible.delete(id);
            changed = true;
          }
        }
        if (changed) {
          const ordered = doc.blocks.filter((b) => visible.has(b.id)).map((b) => b.id);
          store.setVisibleBlocks(ordered);
        }
      },
      { root: scroll, threshold: 0.01 },
    );
    scroll.querySelectorAll<HTMLElement>('[data-bid]').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [doc, pages, renderTick]);

  if (error) {
    return (
      <div className="doc-scroll">
        <div className="doc-page">
          <div className="empty-note">PDF 解析失败：{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="pdf-scroll doc-scroll" ref={scrollRef}>
      <div className="pdf-pages">
        {pages.map((info) => {
          const s = cssWidth / info.width;
          const cssH = Math.round(info.height * s);
          const pageBlocks = blocksByPage.get(info.num - 1) ?? [];
          return (
            <div
              key={info.num}
              className="pdf-page"
              style={{ width: `${cssWidth}px`, height: `${cssH}px` }}
            >
              <canvas ref={(el) => { canvasRefs.current[info.num] = el; }} />
              <div
                className="textLayer"
                ref={(el) => { textRefs.current[info.num] = el; }}
                style={{ ['--scale-factor' as string]: s, ['--total-scale-factor' as string]: s, width: `${cssWidth}px`, height: `${cssH}px` }}
              />
              {pageBlocks.map((block) => {
                const a = block.anchor!;
                return (
                  <div
                    key={block.id}
                    data-bid={block.id}
                    className="pdf-marker"
                    style={{
                      left: a.x * s,
                      top: (info.height - a.y) * s,
                      width: Math.max(4, a.w * s),
                      height: Math.max(4, a.h * s),
                    }}
                  />
                );
              })}
              {pageBlocks.map((block) => (
                <PdfOverlay key={`o-${block.id}`} block={block} scale={s} pageHeight={info.height} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
