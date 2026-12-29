/** A time interval in ms (a lone message is [t, t]), or a pixel interval. */
export type Span = [number, number];

/** Idle time longer than this is folded into a fixed-width break. */
const IDLE_MS = 10 * 60_000;
const BREAK_PX = 28;

export interface TimeScale {
  x: (ms: number) => number;
  /** Inverse of `x`, used to turn a mouse selection into a time window. */
  at: (px: number) => number;
  /** Pixel range of each folded idle period. */
  breaks: Span[];
}

/** Linear interpolation between knots sorted on both axes, clamped at the ends. */
function interpolate(knots: Span[], value: number): number {
  let [a, b] = knots[0]!;
  for (const [c, d] of knots) {
    if (value <= c) return c === a ? d : b + ((value - a) / (c - a)) * (d - b);
    [a, b] = [c, d];
  }
  return b;
}

/** Maps the window [from, to] onto [left, right], folding the long periods where nothing is busy. */
export function timeScale(
  busy: Span[],
  [from, to]: Span,
  [left, right]: Span,
): TimeScale {
  const gaps: Span[] = [];
  let last = from;
  const sorted = [...busy].sort((a, b) => a[0] - b[0]);
  for (const [start, end] of [...sorted, [to, to] as Span]) {
    const stop = Math.min(start, to);
    if (stop - last > IDLE_MS) gaps.push([last, stop]);
    last = Math.max(last, end);
  }
  const idle = gaps.reduce((sum, [a, b]) => sum + b - a, 0);
  const active = Math.max(to - from - idle, 1);
  // breaks never take more than 30 % of the width
  const breakPx = Math.min(
    BREAK_PX,
    ((right - left) * 0.3) / Math.max(gaps.length, 1),
  );
  const pxPerMs = (right - left - gaps.length * breakPx) / active;

  const knots: Span[] = [[from, left]];
  const breaks: Span[] = [];
  let [ms, px] = [from, left];
  for (const [a, b] of gaps) {
    px += (a - ms) * pxPerMs;
    knots.push([a, px], [b, px + breakPx]);
    breaks.push([px, px + breakPx]);
    [ms, px] = [b, px + breakPx];
  }
  knots.push([Math.max(to, ms), right]);
  const inverse = knots.map(([a, b]): Span => [b, a]);
  return {
    x: (value) => interpolate(knots, value),
    at: (value) => interpolate(inverse, value),
    breaks,
  };
}
