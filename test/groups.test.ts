import { describe, expect, it } from "vitest";
import { groupHue, groupOf, parentLine } from "../src/groups";
import { countChildBullets, parseCards } from "../src/parser";

describe("group outlines", () => {
	it("hue is stable for the same parent and spread across parents", () => {
		const a = groupHue("Inbox/x.md", "Groceries");
		expect(groupHue("Inbox/x.md", "Groceries")).toBe(a);
		expect(a).toBeGreaterThanOrEqual(0);
		expect(a).toBeLessThan(360);
		// Pinned so a refactor can't silently recolour everyone's cards.
		expect(a).toBe(68);
		const hues = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((t) => groupHue("n.md", t)));
		expect(hues.size).toBeGreaterThan(5);
		expect(groupHue("other.md", "Groceries")).not.toBe(a);
	});

	it("a top-level bullet with depth-1 children is a group; lone bullets are not", () => {
		const md = [
			"- Groceries",
			"\t- milk",
			"\t- eggs",
			"\t\t- free range",
			"- lone thought",
			"- Trip",
			"    - book hotel",
			"- note with prose only",
			"  continued line",
		].join("\n");
		const cs = parseCards(md, "Inbox/x.md", 0);
		expect(cs.map((c) => c.children ?? 0)).toEqual([2, 0, 1, 0]);
		const groups = cs.map((c) => groupOf(c));
		expect(groups[0]).toEqual({ key: "Inbox/x.md\u0000Groceries", hue: groupHue("Inbox/x.md", "Groceries") });
		expect(groups[1]).toBeNull();
		expect(groups[2]?.hue).toBe(groupHue("Inbox/x.md", "Trip"));
		expect(groups[3]).toBeNull();
	});

	it("the group colour follows the parent line, not the children", () => {
		const one = parseCards("- Plan\n\t- a", "p.md", 0)[0];
		const two = parseCards("- Plan\n\t- a\n\t- b changed", "p.md", 0)[0];
		expect(groupOf(one)?.hue).toBe(groupOf(two)?.hue);
		expect(parentLine("Plan  \n- a")).toBe("Plan");
	});

	it("counts only bullets one level down, ignoring code fences", () => {
		expect(countChildBullets(["- a", "  - deeper", "text", "1. b", "```", "- in code", "```"])).toBe(2);
		expect(countChildBullets([])).toBe(0);
	});
});
