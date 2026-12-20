import { describe, expect, it } from "vitest";

import { clampPage, pageSlice } from "./pagination-bar";

describe("pagination helpers", () => {
  it("keeps a page number inside the pages that exist", () => {
    expect(clampPage(1, 0, 10)).toBe(1);
    expect(clampPage(3, 25, 10)).toBe(3);
    // Filtering 25 rows down to 12 while on page 3 must land on page 2, not on
    // an empty table.
    expect(clampPage(3, 12, 10)).toBe(2);
    expect(clampPage(0, 12, 10)).toBe(1);
    expect(clampPage(-4, 12, 10)).toBe(1);
  });

  it("slices the rows of the page actually being shown", () => {
    const rows = Array.from({ length: 23 }, (_, index) => index);
    expect(pageSlice(rows, 1, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pageSlice(rows, 3, 10)).toEqual([20, 21, 22]);
    // A page past the end shows the last page rather than nothing.
    expect(pageSlice(rows, 9, 10)).toEqual([20, 21, 22]);
    expect(pageSlice([], 1, 10)).toEqual([]);
  });
});
