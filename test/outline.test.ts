import { describe, expect, it } from "vitest";
import { bandRuns, groupOutline, roundedPath, rowBands, runPolygon, simplify } from "../src/outline";

// A 3-column grid: columns at x=0,106,212 (width 100, gap 6); rows at y=0 and y=206.
const cell = (col: number, top: number, height = 100) => ({ left: col * 106, top, width: 100, height });

describe("outline geometry", () => {
	it("cards in one row become one band, grown by pad", () => {
		const bands = rowBands([cell(1, 0, 80), cell(0, 0, 120)], 3);
		expect(bands).toEqual([{ l: -3, r: 209, t: -3, b: 123 }]);
	});

	it("rows split by top; zero-size (hidden) cards are ignored", () => {
		const bands = rowBands([cell(2, 0), cell(0, 206), { left: 5, top: 5, width: 0, height: 0 }]);
		expect(bands.map((b) => [b.l, b.t])).toEqual([[212, 0], [0, 206]]);
	});

	it("a single row is a plain rectangle", () => {
		const [run] = bandRuns(rowBands([cell(0, 0), cell(1, 0)]));
		expect(runPolygon(run)).toEqual([[0, 0], [206, 0], [206, 100], [0, 100]]);
	});

	it("a group wrapping from columns 2-3 onto column 1 of the next row with overlap is one L-ish shape", () => {
		// Row 1: cols 1,2 (x 106..312); row 2: cols 0,1 (x 0..206). They overlap on col 1.
		const runs = bandRuns(rowBands([cell(1, 0), cell(2, 0), cell(0, 206), cell(1, 206)]));
		expect(runs).toHaveLength(1);
		// Band 1 is stretched down to row 2's top so the rows join.
		expect(runs[0][0].b).toBe(206);
		expect(runPolygon(runs[0])).toEqual([
			[106, 0],
			[312, 0],
			[312, 206],
			[206, 206],
			[206, 306],
			[0, 306],
			[0, 206],
			[106, 206],
		]);
	});

	it("rows that don't overlap horizontally become separate shapes", () => {
		const runs = bandRuns(rowBands([cell(2, 0), cell(0, 206)]));
		expect(runs).toHaveLength(2);
	});

	it("a single column (sidebar) stacks into one rectangle", () => {
		const runs = bandRuns(rowBands([cell(0, 0), cell(0, 106, 50), cell(0, 162)]));
		expect(runs).toHaveLength(1);
		expect(runPolygon(runs[0])).toEqual([[0, 0], [100, 0], [100, 262], [0, 262]]);
	});

	it("simplify drops duplicates and collinear points", () => {
		expect(simplify([[0, 0], [0, 0], [5, 0], [10, 0], [10, 10], [0, 10], [0, 0]])).toEqual([
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 10],
		]);
	});

	it("rounded path is closed, clamps radius to half the shortest edge", () => {
		const d = roundedPath([[0, 0], [10, 0], [10, 100], [0, 100]], 20);
		expect(d.startsWith("M")).toBe(true);
		expect(d.endsWith("Z")).toBe(true);
		// Radius clamps to 5 (half of the 10px edge): the first corner curve starts 5px before (10,0).
		expect(d).toContain("L5 0Q10 0 10 5");
		expect(roundedPath([[0, 0], [1, 1]], 4)).toBe("");
	});

	it("groupOutline returns path data and the first band for the label", () => {
		const o = groupOutline([cell(1, 0), cell(2, 0), cell(0, 206)], 3, 12);
		expect(o.label).toEqual({ l: 103, r: 315, t: -3, b: 103 });
		expect(o.d.split("Z").filter(Boolean)).toHaveLength(2);
		expect(groupOutline([], 3, 12)).toEqual({ d: "", label: null });
	});
});
