import React, { createContext, useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { store } from '../store/store';
import { fontScale } from '../core/levels';
import { escapeHtml } from '../document/sanitize';
import type { Block } from '../document/types';

export interface LayoutState {
  heights: Map<string, number>;
  measured: boolean;
}

export const LayoutContext = createContext<LayoutState>({ heights: new Map(), measured: false });

const BASE_PX: Record<string, number> = {
  paragraph: 16,
  heading1: 30,
  heading2: 25,
  heading3: 21,
  heading4: 18.5,
  heading5: 17,
  heading6: 16,
  'list-item': 16,
  quote: 16,
  'table-cell': 14.5,
  'pdf-text': 15,
};

export function basePxFor(block: Block): number {
  if (block.kind === 'heading') return BASE_PX[`heading${block.headingLevel ?? 1}`] ?? 24;
  return BASE_PX[block.kind] ?? 16;
}

export function renderBlockHtml(block: Block, runs: string[] | null): string {
  if (runs === null) return block.originalHtml;
  let textIdx = 0;
  let out = '';
  for (const run of block.runs) {
    if (run.kind === 'text') {
      const t = runs[textIdx++] ?? '';
      out += escapeHtml(t).replace(/\n/g, '<br>');
    } else {
      out += run.html ?? '';
    }
  }
  return out;
}

interface Props {
  block: Block;
  /** semantic wrapper tag */
  as?: 'p' | 'div' | 'li-content' | 'td' | 'th';
  className?: string;
  fixedHeight?: number;
}

/**
 * A single semantic block. Its box stays at the original height while the
 * inner text swaps versions with a brief crossfade and font-size interpolation.
 */
export function BlockView({ block, className = '', fixedHeight }: Props) {
  const snap = useSyncExternalStore(store.subscribe, () => store.getBlockSnapshot(block.id), () => store.getBlockSnapshot(block.id));
  const layout = useContext(LayoutContext);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const prevRev = useRef<number>(snap.rev);
  const prevFs = useRef<number | null>(null);

  const height = fixedHeight ?? (block.kind === 'table-cell' ? undefined : layout.heights.get(block.id));
  const level = snap.level;
  const basePx = basePxFor(block);
  const html = renderBlockHtml(block, snap.runs);

  // Set content + fit font size inside the fixed box; animate transitions.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const inner = innerRef.current;
    if (!wrap || !inner) return;

    const H = wrap.clientHeight;
    let fs = basePx * (level === 0 ? 1 : fontScale(level));
    inner.style.fontSize = `${fs.toFixed(2)}px`;

    if (level !== 0 && H > 0) {
      // shrink to fit if the scaled text overflows the fixed box
      if (inner.scrollHeight > H + 0.5) {
        let lo = 5;
        let hi = fs;
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          inner.style.fontSize = `${mid.toFixed(2)}px`;
          if (inner.scrollHeight <= H + 0.5) lo = mid;
          else hi = mid;
        }
        fs = lo;
        inner.style.fontSize = `${fs.toFixed(2)}px`;
      }
    }

    const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) {
      if (prevRev.current !== snap.rev) {
        // crossfade on content change
        try {
          inner.getAnimations().forEach((a) => a.cancel());
          inner.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
        } catch {
          /* ignore */
        }
      }
      if (prevFs.current !== null && Math.abs(prevFs.current - fs) > 0.2) {
        try {
          inner.animate(
            [{ fontSize: `${prevFs.current.toFixed(2)}px` }, { fontSize: `${fs.toFixed(2)}px` }],
            { duration: 120, easing: 'ease-out' },
          );
        } catch {
          /* ignore */
        }
      }
    }
    prevRev.current = snap.rev;
    prevFs.current = fs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.rev, height, level, basePx]);

  const wrapperClass = [
    'blk',
    `blk-${block.kind}`,
    block.kind === 'heading' ? `blk-h${block.headingLevel ?? 1}` : '',
    snap.failed ? 'blk-failed' : '',
    snap.pending ? 'blk-pending' : '',
    className,
  ].filter(Boolean).join(' ');

  const Tag = (block.kind === 'heading' ? `h${block.headingLevel ?? 1}` : 'div') as 'div';

  return (
    <Tag
      ref={wrapRef as React.Ref<HTMLDivElement>}
      className={wrapperClass}
      data-bid={block.id}
      data-level={level}
      data-failed={snap.failed ? '1' : undefined}
      style={height !== undefined ? { height: `${height}px` } : undefined}
      title={snap.failed ? `语义变换失败：${snap.failed}（点击查看详情）` : undefined}
      onClick={snap.failed ? () => store.showFailurePanel(block.id) : undefined}
    >
      <div ref={innerRef} className="blk-inner" dangerouslySetInnerHTML={{ __html: html }} />
    </Tag>
  );
}

/** Measurement-only render of the original block (hidden layer). */
export function MeasureBlock({ block }: { block: Block }) {
  const basePx = basePxFor(block);
  return (
    <div className={`blk blk-${block.kind} ${block.kind === 'heading' ? `blk-h${block.headingLevel ?? 1}` : ''} blk-measure`}>
      <div
        className="blk-inner"
        data-mid={block.id}
        style={{ fontSize: `${basePx}px` }}
        dangerouslySetInnerHTML={{ __html: block.originalHtml }}
      />
    </div>
  );
}
