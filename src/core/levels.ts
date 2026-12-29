// Semantic density levels. k is the single source of truth.
// D(k) = 0.9^k (1 at k=0, compressed for k>0, expanded for k<0).

export const K_MIN = -15;
export const K_MAX = 29;
export const K_COUNT = K_MAX - K_MIN + 1; // 45
export const SHRINK_FACTOR = 0.9;

export function clampK(k: number): number {
  return Math.max(K_MIN, Math.min(K_MAX, Math.round(k)));
}

/** Density as a fraction of the original length (1 = 100%). */
export function density(k: number): number {
  return Math.pow(SHRINK_FACTOR, k);
}

export function formatPercent(k: number): string {
  const p = density(k) * 100;
  if (p >= 10) return `${p.toFixed(1)}%`;
  return `${p.toFixed(2)}%`;
}

/** Font-size multiplier relative to the 100% layout: 1/sqrt(density). */
export function fontScale(k: number): number {
  return Math.pow(SHRINK_FACTOR, -k / 2);
}

/** Fraction of original text expected at level k relative to level k-1. */
export function stepRatio(direction: 1 | -1): number {
  return direction === 1 ? SHRINK_FACTOR : 1 / SHRINK_FACTOR;
}
