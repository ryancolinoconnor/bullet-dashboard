import { describe, expect, it } from "vitest";
import {
	extractTags,
	stripMarkers,
	LEGACY_MARKER,
	markerDate,
	filterCards,
	parseQuery,
	headingDate,
	inlineDate,
	parseCards,
	sortCards,
	toggleTaskLine,
} from "../src/parser";

const MTIME = new Date(2026, 0, 1, 12).getTime();
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

describe("parseCards: items and nesting", () => {
	it("treats each top-level bullet as one card; a bullet with child bullets becomes a group of child cards", () => {
		const md = [
			"- first",
			"  - child a",
			"    - grandchild",
			"  continuation",
			"* second",
			"+ third",
			"1. fourth",
			"2) fifth",
		].join("\n");
		const cs = parseCards(md, "Card.md", MTIME);
		expect(cs.map((c) => c.line)).toEqual([1, 4, 5, 6, 7]);
		expect(cs[0].endLine).toBe(3);
		expect(cs[0].rawLine).toBe("  - child a");
		expect(cs[0].text).toBe("child a\n  - grandchild\ncontinuation");
		expect(cs[0].group?.label).toBe("first");
		expect(cs[0].group?.line).toBe(0);
		expect(cs[1].group).toBeUndefined();
		expect(cs[1].text).toBe("second");
		expect(cs[3].text).toBe("fourth");
	});

	it("keeps children across blank lines only when indented", () => {
		const md = ["- a", "", "  still a", "", "- b", "", "paragraph", "- c"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.text)).toEqual(["a\n\nstill a", "b", "c"]);
	});

	it("absorbs lazy continuation lines but not headings", () => {
		const md = ["- a", "lazy", "# Head", "- b"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.text)).toEqual(["a\nlazy", "b"]);
	});

	it("an indented bullet with no top-level parent is not a card", () => {
		const md = ["  - indented orphan", "- top"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.text)).toEqual(["top"]);
	});

	it("skips frontmatter", () => {
		const md = ["---", "tags: [x]", "- not a bullet", "---", "- real"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.text)).toEqual(["real"]);
	});
});

describe("tasks", () => {
	it("parses open and done tasks and strips the box", () => {
		const md = ["- [ ] open #todo", "- [x] done", "- [X] Done", "- [/] doing", "- not a task"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.task?.checked)).toEqual([false, true, true, true, undefined]);
		expect(cs[0].text).toBe("open #todo");
		expect(cs[4].task).toBeNull();
	});

	it("toggleTaskLine flips the box and preserves the rest", () => {
		expect(toggleTaskLine("- [ ] buy milk")).toBe("- [x] buy milk");
		expect(toggleTaskLine("- [x] buy milk")).toBe("- [ ] buy milk");
		expect(toggleTaskLine("1. [ ] one")).toBe("1. [x] one");
		expect(toggleTaskLine("- plain")).toBeNull();
	});
});

describe("tags", () => {
	it("extracts simple and nested tags, dedupes", () => {
		expect(extractTags("idea #work and #a/b/c plus #Work again")).toEqual(["work", "a/b/c"]);
	});
	it("ignores numbers, headings-like '# ', urls fragments and inline code", () => {
		expect(extractTags("issue #123 `#notatag` see http://x.com/#frag # not")).toEqual([]);
	});
	it("ignores tags inside fenced code in a card", () => {
		const md = ["- snippet #real", "  ```", "  #fake", "  ```", "  after #also"].join("\n");
		const [c] = parseCards(md, "x.md", MTIME);
		expect(c.tags).toEqual(["real", "also"]);
		expect(c.endLine).toBe(4);
	});
	it("headings are not cards and their #s are not tags", () => {
		const md = ["## Ideas #nope", "- yes #ok"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs).toHaveLength(1);
		expect(cs[0].tags).toEqual(["ok"]);
	});
});

describe("code blocks", () => {
	it("bullets inside top-level fenced code are not cards", () => {
		const md = ["```", "- not me", "# not heading", "```", "~~~md", "- nor me", "~~~", "- me"].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => c.text)).toEqual(["me"]);
	});
});

describe("dates", () => {
	it("uses the nearest preceding date heading", () => {
		const md = [
			"- before any heading",
			"## 2026-12-15",
			"- on the 15th",
			"## 2026-12-16",
			"- on the 16th 2020-01-01",
			"### Work",
			"- under a sub heading inherits 16th",
			"## Someday",
			"- no date 📅 2027-02-03",
			"- nothing",
		].join("\n");
		const cs = parseCards(md, "x.md", MTIME);
		expect(cs.map((c) => [c.dateSource, c.date])).toEqual([
			["mtime", MTIME],
			["heading", day(2026, 12, 15)],
			["heading", day(2026, 12, 16)],
			["heading", day(2026, 12, 16)],
			["inline", day(2027, 2, 3)],
			["mtime", MTIME],
		]);
	});
	it("headingDate accepts date-ish headings only", () => {
		expect(headingDate("2026-12-16")).toBe(day(2026, 12, 16));
		expect(headingDate("[[2026-12-16]]")).toBe(day(2026, 12, 16));
		expect(headingDate("Wednesday, December 16, 2026")).toBe(day(2026, 12, 16));
		expect(headingDate("16 Dec 2026")).toBe(day(2026, 12, 16));
		expect(headingDate("Meeting notes from 2026-12-16 with the team")).toBeNull();
		expect(headingDate("2026-13-40")).toBeNull();
		expect(headingDate("Ideas")).toBeNull();
	});
	it("inlineDate prefers 📅", () => {
		expect(inlineDate("x 2026-01-02 📅 2026-03-04")).toBe(day(2026, 3, 4));
		expect(inlineDate("x 2026-01-02")).toBe(day(2026, 1, 2));
		expect(inlineDate("#2026-01-02")).toBeNull();
	});
});

describe("sort and filter", () => {
	const md = [
		"## 2026-12-15",
		"- old #a",
		"## 2026-12-16",
		"- new one #a/b #c",
		"- new two #c",
	].join("\n");
	const cs = sortCards(parseCards(md, "x.md", MTIME));
	it("sorts newest first, later lines first within a day", () => {
		expect(cs.map((c) => c.text.split(" ")[0] + c.text.split(" ")[1])).toEqual(["newtwo", "newone", "old#a"]);
	});
	it("filters by text and AND tags (parent tag matches nested)", () => {
		expect(filterCards(cs, { query: "", tags: ["a"] })).toHaveLength(2);
		expect(filterCards(cs, { query: "", tags: ["a", "c"] })).toHaveLength(1);
		expect(filterCards(cs, { query: "TWO", tags: [] })).toHaveLength(1);
	});
});

describe("date marker (quick add)", () => {
	it("still reads the legacy marker prefix written by older versions", () => {
		const legacy = `<!-- ${LEGACY_MARKER}:2026-12-16T13:45 -->`;
		expect(markerDate("x " + legacy)).toBe(new Date(2026, 11, 16, 13, 45).getTime());
		expect(markerDate("x <!-- bd:2026-12-16T13:45 -->")).toBe(new Date(2026, 11, 16, 13, 45).getTime());
		expect(stripMarkers("a " + legacy)).toBe("a");
	});

	const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime();


	it("marker date wins over heading, inline and mtime; marker is stripped from text", () => {
		const md = [
			"## 2026-12-01",
			"- under heading <!-- bd:2026-12-16T13:45 --> #idea",
			"- 📅 2027-01-01 <!-- bd:2026-12-15T08:00 -->",
			"- plain under heading",
		].join("\n");
		const cs = parseCards(md, "Card.md", MTIME);
		expect(cs.map((c) => [c.dateSource, c.date])).toEqual([
			["marker", at(2026, 12, 16, 13, 45)],
			["marker", at(2026, 12, 15, 8, 0)],
			["heading", day(2026, 12, 1)],
		]);
		expect(cs[0].text).toBe("under heading #idea");
		expect(cs[0].tags).toEqual(["idea"]);
		expect(cs[1].text).toBe("📅 2027-01-01");
		expect(cs[0].rawLine).toContain("<!-- bd:");
	});

	it("invalid marker falls back", () => {
		const [c] = parseCards("- x <!-- bd:2026-13-01T10:00 -->", "x.md", MTIME);
		expect(c.dateSource).toBe("mtime");
	});

	it("stripMarkers removes every marker", () => {
		expect(stripMarkers("a <!-- bd:2026-12-16T13:45 -->\nb<!--bd:2026-12-16T13:46-->")).toBe("a\nb");
	});

	it("same-minute quick adds: the top one is newest", () => {
		const md = ["- second <!-- bd:2026-12-16T13:45 -->", "- first <!-- bd:2026-12-16T13:45 -->"].join("\n");
		expect(sortCards(parseCards(md, "x.md", MTIME)).map((c) => c.text)).toEqual(["second", "first"]);
	});
});

describe("search query", () => {
	const files: Record<string, string> = {
		"Projects/Garden/plan.md": "- Buy Tomato seeds #garden/veg\n- [ ] water the beds #garden\n- [x] order compost",
		"Journal/2026-12-16.md": "- tomato soup recipe #food\n- [ ] call mum about Christmas",
	};
	const all = Object.entries(files).flatMap(([p, c]) => parseCards(c, p, MTIME));
	const q = (query: string, tags: string[] = []) => filterCards(all, { query, tags }).map((c) => c.text.split(" ").slice(0, 2).join(" "));

	it("parses tokens, quotes and negation", () => {
		expect(parseQuery('Tomato #Garden path:"Projects/Gar" file:plan is:open -soup "the beds" foo:bar')).toEqual([
			{ kind: "word", value: "tomato", negate: false },
			{ kind: "tag", value: "garden", negate: false },
			{ kind: "path", value: "projects/gar", negate: false },
			{ kind: "file", value: "plan", negate: false },
			{ kind: "is", value: "open", negate: false },
			{ kind: "word", value: "soup", negate: true },
			{ kind: "word", value: "the beds", negate: false },
			{ kind: "word", value: "foo:bar", negate: false },
		]);
	});
	it("is case-insensitive and ANDs all words", () => {
		expect(q("TOMATO")).toEqual(["Buy Tomato", "tomato soup"]);
		expect(q("tomato seeds")).toEqual(["Buy Tomato"]);
		expect(q("tomato nope")).toEqual([]);
	});
	it("#tag matches nested tags, combines with chips", () => {
		expect(q("#garden")).toEqual(["Buy Tomato", "water the"]);
		expect(q("#garden/veg")).toEqual(["Buy Tomato"]);
		expect(q("tomato", ["food"])).toEqual(["tomato soup"]);
		expect(q("tag:food")).toEqual(["tomato soup"]);
	});
	it("path: and file:", () => {
		expect(q("path:projects")).toHaveLength(3);
		expect(q("path:journal tomato")).toEqual(["tomato soup"]);
		expect(q("file:2026-12")).toHaveLength(2);
		expect(q("file:projects")).toEqual([]); // file: is the note name only
	});
	it("is:task / is:done / is:open and negation", () => {
		expect(q("is:task")).toEqual(["water the", "order compost", "call mum"]);
		expect(q("is:done")).toEqual(["order compost"]);
		expect(q("is:open")).toEqual(["water the", "call mum"]);
		expect(q("is:task -is:done -#garden")).toEqual(["call mum"]);
	});
	it("empty query returns the same array (no copy)", () => {
		expect(filterCards(all, { query: "  ", tags: [] })).toBe(all);
	});
	it("skips empty bullets", () => {
		const md = "- one\n-\n- \n- [ ] \n- two\n- group\n  - kid\n  -\n";
		expect(parseCards(md, "a.md", 0).map((c) => c.text)).toEqual(["one", "two", "kid"]);
	});
});
