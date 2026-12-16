import { describe, expect, it } from "vitest";
import { clampLines, DEFAULT_MAX_LINES, PREVIEW_CHARS, previewChars } from "../src/cardLines";

describe("card max lines", () => {
	it("defaults to 10 lines and keeps values inside 3-30", () => {
		expect(DEFAULT_MAX_LINES).toBe(10);
		expect(clampLines(undefined)).toBe(10);
		expect(clampLines("abc")).toBe(10);
		expect(clampLines(NaN)).toBe(10);
		expect(clampLines(1)).toBe(3);
		expect(clampLines(99)).toBe(30);
		expect(clampLines(7.6)).toBe(8);
		expect(clampLines("12")).toBe(12);
	});

	it("file-card preview grows with the card so taller cards aren't cut short", () => {
		expect(previewChars(3)).toBe(PREVIEW_CHARS);
		expect(previewChars(10)).toBe(600);
		expect(previewChars(30)).toBe(1800);
	});
});
