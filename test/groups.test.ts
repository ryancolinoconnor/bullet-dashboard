import { describe, expect, it } from "vitest";
import { buildFeed, feedCardCount, groupHue, groupOf, parentLine } from "../src/groups";
import { Card, countChildBullets, filterCards, parseCards, sortCards, splitChildren, toggleTaskLine } from "../src/parser";

const MD = [
	"- Groceries #shop",
	"\t- milk",
	"\t- [ ] eggs #urgent",
	"\t\t- free range",
	"- lone thought",
	"- Trip",
	"    - book hotel",
	"- note with prose only",
	"  continued line",
].join("\n");

describe("groups: parsing", () => {
	it("hue is stable for the same parent and spread across parents", () => {
		const a = groupHue("Inbox/x.md", "Groceries");
		expect(groupHue("Inbox/x.md", "Groceries")).toBe(a);
		expect(a).toBeGreaterThanOrEqual(0);
		expect(a).toBeLessThan(360);
		// Pinned so a refactor can't silently recolour everyone's groups.
		expect(a).toBe(68);
		const hues = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((t) => groupHue("n.md", t)));
		expect(hues.size).toBeGreaterThan(5);
		expect(groupHue("other.md", "Groceries")).not.toBe(a);
	});

	it("each depth-1 child is a full card; the parent is only a group; lone bullets stay cards", () => {
		const cs = parseCards(MD, "Inbox/x.md", 0);
		expect(cs.map((c) => c.text)).toEqual([
			"milk",
			"eggs #urgent\n- free range",
			"lone thought",
			"book hotel",
			"note with prose only\ncontinued line",
		]);
		expect(cs.map((c) => c.line)).toEqual([1, 2, 4, 6, 7]);
		expect(cs[1].endLine).toBe(3);
		expect(cs[1].task).toEqual({ checked: false, status: " " });
		expect(cs[1].rawLine).toBe("\t- [ ] eggs #urgent");
		// Same group object for siblings, distinct per parent.
		expect(cs[0].group).toBe(cs[1].group);
		expect(cs[0].group).toMatchObject({ key: "Inbox/x.md\u00000", line: 0, label: "Groceries #shop", tags: ["shop"] });
		expect(cs[2].group).toBeUndefined();
		expect(cs[3].group?.label).toBe("Trip");
		expect(cs[4].group).toBeUndefined();
		expect(groupOf(cs[0])).toEqual({ key: "Inbox/x.md\u00000", hue: groupHue("Inbox/x.md", "Groceries #shop") });
		expect(groupOf(cs[2])).toBeNull();
	});

	it("children inherit the parent's tags (own tags first)", () => {
		const cs = parseCards(MD, "x.md", 0);
		expect(cs[0].tags).toEqual(["shop"]);
		expect(cs[1].tags).toEqual(["urgent", "shop"]);
		expect(cs[1].tagsLower).toEqual(["urgent", "shop"]);
	});

	it("a child's task line toggles on its own (indented) raw line", () => {
		const cs = parseCards(MD, "x.md", 0);
		expect(toggleTaskLine(cs[1].rawLine)).toBe("\t- [x] eggs #urgent");
	});

	it("parent task, prose before the first child, dates and markers", () => {
		const md = [
			"- [x] Project 2026-03-04 <!-- bd:2026-05-06T07:08 -->",
			"  some context",
			"  - step one",
			"  - step two 2026-01-02",
			"  - step three <!-- bd:2026-07-08T09:10 -->",
		].join("\n");
		const cs = parseCards(md, "p.md", 123);
		expect(cs).toHaveLength(3);
		const g = cs[0].group!;
		expect(g.task).toEqual({ checked: true, status: "x" });
		expect(g.label).toBe("Project 2026-03-04\nsome context");
		expect(g.rawLine).toBe(md.split("\n")[0]);
		// Parent marker beats the child's inline date; the child's own marker wins.
		expect(cs[0].dateSource).toBe("marker");
		expect(cs[0].date).toBe(new Date(2026, 4, 6, 7, 8).getTime());
		expect(cs[1].date).toBe(new Date(2026, 4, 6, 7, 8).getTime());
		expect(cs[2].date).toBe(new Date(2026, 6, 8, 9, 10).getTime());
		expect(cs[2].text).toBe("step three");
	});

	it("a child inherits the parent's inline date when it has none of its own", () => {
		const cs = parseCards("- Trip 2026-03-04\n  - pack\n  - flight 2026-03-05", "t.md", 1);
		expect(cs.map((c) => c.date)).toEqual([new Date(2026, 2, 4).getTime(), new Date(2026, 2, 5).getTime()]);
	});

	it("same parent text twice in a note makes two groups", () => {
		const cs = parseCards("## 2026-01-01\n- Todo\n  - a\n## 2026-01-02\n- Todo\n  - b", "d.md", 0);
		expect(cs[0].group!.key).not.toBe(cs[1].group!.key);
		expect(groupOf(cs[0])!.hue).toBe(groupOf(cs[1])!.hue);
		expect(cs.map((c) => c.dateSource)).toEqual(["heading", "heading"]);
	});

	it("bullets inside a child's code fence don't start new children", () => {
		const md = ["- P", "  - a", "    ```", "  - not a child", "    ```", "  - b"].join("\n");
		const { segments } = splitChildren(["- a", "  ```", "- x", "  ```", "- b"]);
		expect(segments).toEqual([
			[0, 3],
			[4, 4],
		]);
		expect(parseCards(md, "f.md", 0).map((c) => c.text.split("\n")[0])).toEqual(["a", "b"]);
	});

	it("counts only bullets one level down, ignoring code fences", () => {
		expect(countChildBullets(["- a", "  - deeper", "text", "1. b", "```", "- in code", "```"])).toBe(2);
		expect(countChildBullets([])).toBe(0);
		expect(parentLine("Plan  \n- a")).toBe("Plan");
	});
});

describe("groups: filtering", () => {
	const cs = parseCards(MD, "x.md", 0);
	const texts = (r: Card[]) => r.map((c) => c.text.split("\n")[0]);

	it("a child matches its own text only, unless the parent matches", () => {
		expect(texts(filterCards(cs, { query: "milk", tags: [] }))).toEqual(["milk"]);
		// Parent text matches: the whole group.
		expect(texts(filterCards(cs, { query: "groceries", tags: [] }))).toEqual(["milk", "eggs #urgent"]);
		// Terms can split across parent and child.
		expect(texts(filterCards(cs, { query: "groceries eggs", tags: [] }))).toEqual(["eggs #urgent"]);
		expect(texts(filterCards(cs, { query: "-groceries", tags: [] }))).toEqual(["lone thought", "book hotel", "note with prose only"]);
	});

	it("inherited tags filter, own tags filter, task view sees child tasks", () => {
		expect(texts(filterCards(cs, { query: "#shop", tags: [] }))).toEqual(["milk", "eggs #urgent"]);
		expect(texts(filterCards(cs, { query: "", tags: ["urgent"] }))).toEqual(["eggs #urgent"]);
		expect(texts(filterCards(cs, { query: "", tags: [], tasks: "open" }))).toEqual(["eggs #urgent"]);
	});
});

describe("groups: feed", () => {
	const withEdits = (edits: number[]) => {
		const cs = parseCards(MD, "x.md", 0);
		cs.forEach((c, i) => (c.edited = edits[i]));
		return cs;
	};

	it("a group sorts by its best child; children keep document order", () => {
		// eggs (in Groceries) newest, then lone thought, then book hotel, then milk.
		const cs = withEdits([10, 50, 40, 30, 5]);
		const feed = buildFeed(sortCards(cs, "edited"));
		expect(feed.map((f) => (f.kind === "card" ? f.card.text : "G:" + f.group.label))).toEqual([
			"G:Groceries #shop",
			"lone thought",
			"G:Trip",
			"note with prose only\ncontinued line",
		]);
		const g = feed[0];
		expect(g.kind === "group" && g.cards.map((c) => c.text.split("\n")[0])).toEqual(["milk", "eggs #urgent"]);
		expect(g.kind === "group" && g.hue).toBe(groupHue("x.md", "Groceries #shop"));
		expect(feedCardCount(feed)).toBe(5);
	});

	it("hides groups with no surviving cards and counts cards, not groups", () => {
		const cs = parseCards(MD, "x.md", 0);
		const feed = buildFeed(filterCards(cs, { query: "milk", tags: [] }));
		expect(feed).toHaveLength(1);
		expect(feed[0].kind).toBe("group");
		expect(feedCardCount(feed)).toBe(1);
		expect(buildFeed(filterCards(cs, { query: "lone", tags: [] })).map((f) => f.kind)).toEqual(["card"]);
	});

	it("outlines off: every child is a loose card in sort order", () => {
		const cs = withEdits([10, 50, 40, 30, 5]);
		const feed = buildFeed(sortCards(cs, "edited"), false);
		expect(feed.every((f) => f.kind === "card")).toBe(true);
		expect(feed.map((f) => (f.kind === "card" ? f.card.text.split("\n")[0] : ""))).toEqual([
			"eggs #urgent",
			"lone thought",
			"book hotel",
			"milk",
			"note with prose only",
		]);
	});
});
