/** File cards longer than this get a "more" button. */
export const PREVIEW_CHARS = 300;
/** Compact card height, in lines. */
export const DEFAULT_MAX_LINES = 10;
export const MIN_MAX_LINES = 3;
export const MAX_MAX_LINES = 30;

/** A whole number of lines in range; anything unusable becomes the default. */
export function clampLines(v: unknown): number {
	const n = typeof v === "string" ? Number(v.trim()) : v;
	if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_MAX_LINES;
	return Math.min(MAX_MAX_LINES, Math.max(MIN_MAX_LINES, Math.round(n)));
}

/** Preview length for file cards: enough text to fill the card (about 60 characters a line). */
export function previewChars(lines: number): number {
	return Math.max(PREVIEW_CHARS, clampLines(lines) * 60);
}
