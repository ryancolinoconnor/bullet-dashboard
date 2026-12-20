// Masonry packing for the card grid. Pure (no DOM) so it is unit-testable.
//
// The list is a CSS grid with 1px rows; each card spans as many rows as it is tall (plus the
// gap), placed in whichever column is currently shortest, so short cards no longer leave empty
// space under them when a tall card shares their row. A block (a group's cards) goes into one
// column, stacked, so its outline stays one simple shape.

export interface Placement {
	/** 1-based grid column. */
	col: number;
	/** 1-based grid row line where the card starts. */
	row: number;
	/** Rows (px) the card spans, including the gap below it. */
	span: number;
}

/**
 * Place blocks of card heights (px) into `cols` columns, in order, each block into the shortest
 * column (leftmost on ties). Returns per-block placements and the total height in rows.
 */
export function packMasonry(blocks: number[][], cols: number, gap: number): { placements: Placement[][]; height: number } {
	const n = Math.max(1, Math.floor(cols) || 1);
	const colH = new Array<number>(n).fill(0);
	const placements = blocks.map((heights) => {
		let c = 0;
		for (let k = 1; k < n; k++) if (colH[k] < colH[c]) c = k;
		return heights.map((h) => {
			const span = Math.max(1, Math.ceil(Math.max(0, h) + gap));
			const p = { col: c + 1, row: colH[c] + 1, span };
			colH[c] += span;
			return p;
		});
	});
	return { placements, height: Math.max(...colH) };
}
