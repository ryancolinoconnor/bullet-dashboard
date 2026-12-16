import { describe, expect, it } from "vitest";
import { CardSizes, cleanSize, MIN_SIZE_EM } from "../src/cardSizes";
import { cardKey } from "../src/editStamps";
import { parseChuks } from "../src/parser";

describe("card sizes", () => {
	it("stores per card, survives a save/load round trip, and resets", () => {
		const s = new CardSizes();
		s.set("a.md", "k1", 12.345);
		s.set("a.md", "k2", 1); // below the minimum
		expect(s.dirty).toBe(true);
		expect(s.get("a.md", "k1")).toBe(12.3);
		expect(s.get("a.md", "k2")).toBe(MIN_SIZE_EM);
		const reloaded = new CardSizes(JSON.parse(JSON.stringify(s.toJSON())));
		expect(reloaded.get("a.md", "k1")).toBe(12.3);
		expect(reloaded.dirty).toBe(false);
		reloaded.set("a.md", "k1", 12.3);
		expect(reloaded.dirty).toBe(false); // same value is not a change
		reloaded.set("a.md", "k1", null);
		reloaded.set("a.md", "k2", null);
		expect(reloaded.dirty).toBe(true);
		expect(reloaded.toJSON()).toEqual({});
	});

	it("drops junk from data.json", () => {
		const s = new CardSizes({ "a.md": { ok: 9, bad: "x", neg: -2, nan: NaN }, "b.md": 3, "c.md": {} });
		expect(s.toJSON()).toEqual({ "a.md": { ok: 9 } });
		expect(cleanSize(Infinity)).toBeNull();
	});

	it("uses the edit-stamp key, so a card keeps its size when it moves lines", () => {
		const before = parseChuks("- first\n- Groceries\n\t- milk", "a.md", 0);
		const after = parseChuks("- Groceries\n\t- milk\n- new one\n- first", "a.md", 0);
		const s = new CardSizes();
		s.set("a.md", cardKey(before[1]), 20);
		const moved = after.find((c) => c.text.startsWith("Groceries"))!;
		expect(moved.line).not.toBe(before[1].line);
		expect(s.get("a.md", cardKey(moved))).toBe(20);
	});

	it("follows renames, drops deleted notes, and prunes cards that are gone", () => {
		const s = new CardSizes({ "a.md": { k1: 8, k2: 9 } });
		s.prune("a.md", ["k1"]);
		expect(s.toJSON()).toEqual({ "a.md": { k1: 8 } });
		s.rename("a.md", "b.md");
		expect(s.get("b.md", "k1")).toBe(8);
		expect(s.has("a.md")).toBe(false);
		s.remove("b.md");
		expect(s.toJSON()).toEqual({});
	});
});
