import { describe, expect, it } from "vitest";
import { connectBands, groupOutline, roundedPath, rowBands, runPolygon, simplify } from "../src/outline";

// One closed sub-path: a single "M" ... "Z".
const isOneClosedPath = (d: string) =>
	d.startsWith("M") && d.endsWith("Z") && (d.match(/M/g) || []).length === 1 && (d.match(/Z/g) || []).length === 1;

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
		const run = connectBands(rowBands([cell(0, 0), cell(1, 0)]));
		expect(runPolygon(run)).toEqual([[0, 0], [206, 0], [206, 100], [0, 100]]);
	});

	it("a group wrapping from columns 2-3 onto column 1 of the next row with overlap is one L-ish shape", () => {
		// Row 1: cols 1,2 (x 106..312); row 2: cols 0,1 (x 0..206). They overlap on col 1.
		const run = connectBands(rowBands([cell(1, 0), cell(2, 0), cell(0, 206), cell(1, 206)]));
		// No bridge needed: band 1 is stretched down to row 2's top so the rows join.
		expect(run).toHaveLength(2);
		expect(run[0].b).toBe(206);
		expect(runPolygon(run)).toEqual([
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

	it("rows that don't overlap (last col -> first col) are joined by a bridge through the gutter: one Z shape", () => {
		// Pad 2, gap 6: band 1 = col 2 (x 210..314, y -2..102), band 2 = col 0 (x -2..102, y 204..308).
		const run = connectBands(rowBands([cell(2, 0), cell(0, 206)], 2));
		expect(run).toHaveLength(3);
		expect(run[1]).toEqual({ l: -2, r: 314, t: 102, b: 204 });
		expect(runPolygon(run)).toEqual([
			[210, -2],
			[314, -2],
			[314, 204],
			[102, 204],
			[102, 308],
			[-2, 308],
			[-2, 102],
			[210, 102],
		]);
	});

	it("a single column (sidebar) stacks into one rectangle", () => {
		const run = connectBands(rowBands([cell(0, 0), cell(0, 106, 50), cell(0, 162)]));
		expect(runPolygon(run)).toEqual([[0, 0], [100, 0], [100, 262], [0, 262]]);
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
		expect(isOneClosedPath(o.d)).toBe(true);
		expect(groupOutline([], 3, 12)).toEqual({ d: "", label: null });
	});

	describe("a group is always ONE closed outline", () => {
		// The real grid: 3 columns and rows of 100px cards with the 6px gap, pad 2 and radius 14 as in the view.
		const at = (col: number, row: number, height = 100) => ({ left: col * 106, top: row * 106, width: 100, height });
		const shape = (rects: ReturnType<typeof at>[]) => groupOutline(rects, 2, 14).d;

		it("single row", () => {
			expect(isOneClosedPath(shape([at(0, 0), at(1, 0), at(2, 0)]))).toBe(true);
		});
		it("two overlapping rows", () => {
			expect(isOneClosedPath(shape([at(1, 0), at(2, 0), at(0, 1), at(1, 1)]))).toBe(true);
		});
		it("two non-overlapping rows (last col -> first col): Z through the 2px left in the gutter", () => {
			const run = connectBands(rowBands([at(2, 0), at(0, 1)], 2));
			expect(run[1]).toEqual({ l: -2, r: 314, t: 102, b: 104 });
			expect(isOneClosedPath(shape([at(2, 0), at(0, 1)]))).toBe(true);
		});
		it("three and more rows, mixed overlap", () => {
			expect(isOneClosedPath(shape([at(2, 0), at(0, 1), at(1, 1), at(2, 1), at(0, 2)]))).toBe(true);
			expect(isOneClosedPath(shape([at(2, 0), at(0, 1), at(2, 2), at(0, 3)]))).toBe(true);
		});
		it("a single card per row, no row overlapping the next (zig-zag)", () => {
			const rects = [at(2, 0), at(0, 1), at(2, 2), at(0, 3), at(1, 4)];
			const run = connectBands(rowBands(rects, 2));
			// Every slab touches the next and overlaps it in x, so the trace can't split.
			for (let i = 1; i < run.length; i++) {
				expect(run[i].t).toBe(run[i - 1].b);
				expect(Math.max(run[i].l, run[i - 1].l)).toBeLessThan(Math.min(run[i].r, run[i - 1].r));
			}
			expect(isOneClosedPath(shape(rects))).toBe(true);
		});
		it("uneven card heights in a row still join", () => {
			const rects = [at(1, 0, 60), at(2, 0, 180), { left: 0, top: 186, width: 100, height: 40 }];
			expect(isOneClosedPath(shape(rects))).toBe(true);
		});
		it("the tag sits on the first row's top-left only", () => {
			expect(groupOutline([at(2, 0), at(0, 1)], 2, 14).label).toEqual({ l: 210, r: 314, t: -2, b: 102 });
		});
	});
});
