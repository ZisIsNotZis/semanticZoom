// Example TypeScript source — protected from semantic rewriting.
export const DENSITY_BASE = 0.9;
export const K_MIN = -15;
export const K_MAX = 29;

export function density(k: number): number {
  return Math.pow(DENSITY_BASE, k);
}

export function fontScale(k: number): number {
  return Math.pow(DENSITY_BASE, -k / 2);
}
