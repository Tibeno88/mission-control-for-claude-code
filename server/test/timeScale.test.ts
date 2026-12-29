import { describe, expect, it } from "vitest";
import { timeScale, type Span } from "../../web/src/lib/timeScale.js";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe("timeScale", () => {
  it("gives width to short tasks separated by days of idle time", () => {
    const busy: Span[] = [
      [0, MIN],
      [6 * DAY, 6 * DAY + MIN],
    ];

    const scale = timeScale(busy, [0, 6 * DAY + MIN], [0, 1000]);

    expect(scale.breaks).toHaveLength(1);
    expect(scale.x(MIN) - scale.x(0)).toBeGreaterThan(400);
    expect(scale.x(6 * DAY + MIN)).toBeCloseTo(1000);
  });

  it("stays linear when there is no long idle period", () => {
    const scale = timeScale([[0, MIN]], [0, 5 * MIN], [0, 100]);

    expect(scale.breaks).toEqual([]);
    expect(scale.x(MIN)).toBeCloseTo(20);
  });

  it("inverts pixels back to time, including across a break", () => {
    const busy: Span[] = [
      [0, MIN],
      [DAY, DAY + MIN],
    ];
    const scale = timeScale(busy, [0, DAY + MIN], [150, 1070]);

    for (const ms of [0, MIN / 2, DAY / 2, DAY + MIN / 2])
      expect(scale.at(scale.x(ms))).toBeCloseTo(ms, -1);
  });

  it("clamps to the selected window", () => {
    const scale = timeScale([[0, 10 * MIN]], [2 * MIN, 4 * MIN], [0, 100]);

    expect(scale.x(0)).toBe(0);
    expect(scale.x(10 * MIN)).toBe(100);
  });
});
