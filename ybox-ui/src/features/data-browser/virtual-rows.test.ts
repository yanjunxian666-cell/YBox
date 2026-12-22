import { describe, expect, it } from "vitest";
import { VIRTUAL_ROW_THRESHOLD, virtualRange } from "./virtual-rows";

describe("virtualRange", () => {
  it("renders all rows for small pages or unmeasured viewports", () => {
    expect(virtualRange(20, 600, 320, 44, 30)).toEqual({
      start: 0,
      end: 20,
      topHeight: 0,
      bottomHeight: 0,
      virtualized: false,
    });
    expect(virtualRange(1000, 600, 0, 44, 30).virtualized).toBe(false);
  });

  it("windows large pages around the visible scroll offset", () => {
    const range = virtualRange(1000, 44 + 300, 320, 44, 30);
    expect(range.virtualized).toBe(true);
    expect(range.start).toBe(2);
    expect(range.end).toBe(2 + Math.ceil(320 / 30) + 16);
    expect(range.topHeight + range.bottomHeight + (range.end - range.start) * 30).toBe(1000 * 30);
  });

  it("clamps the window at the end of the list", () => {
    const range = virtualRange(1000, 999_999, 320, 44, 30);
    expect(range.end).toBe(1000);
    expect(range.bottomHeight).toBe(0);
    expect(range.start).toBeGreaterThanOrEqual(VIRTUAL_ROW_THRESHOLD);
    expect(range.end - range.start).toBeLessThanOrEqual(Math.ceil(320 / 30) + 16);
    expect(range.topHeight + (range.end - range.start) * 30).toBe(1000 * 30);
  });
});
