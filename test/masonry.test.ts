import { describe, expect, it } from "vitest";
import { packMasonry } from "../src/masonry";

describe("packMasonry", () => {
	it("puts each card in the shortest column, leftmost on ties", () => {
		const { placements, height } = packMasonry([[100], [20], [20], [20]], 3, 6);
		expect(placements.map((p) => p[0])).toEqual([
			{ col: 1, row: 1, span: 106 },
			{ col: 2, row: 1, span: 26 },
			{ col: 3, row: 1, span: 26 },
			{ col: 2, row: 27, span: 26 },
		]);
		expect(height).toBe(106);
	});

	it("short cards fill in under each other instead of waiting for the tall one's row", () => {
		const { placements } = packMasonry([[300], [30], [30], [30], [30]], 2, 0);
		expect(placements.slice(1).map((p) => p[0].col)).toEqual([2, 2, 2, 2]);
	});

	it("a group's cards stack in one column", () => {
		const { placements } = packMasonry([[10], [40, 40, 40], [10]], 2, 6);
		expect(placements[1].map((p) => p.col)).toEqual([2, 2, 2]);
		expect(placements[1].map((p) => p.row)).toEqual([1, 47, 93]);
		expect(placements[2][0]).toEqual({ col: 1, row: 17, span: 16 });
	});

	it("one column (sidebar) just stacks", () => {
		const { placements, height } = packMasonry([[10], [20.4]], 1, 6);
		expect(placements.map((p) => p[0].row)).toEqual([1, 17]);
		expect(height).toBe(16 + 27);
	});
});
