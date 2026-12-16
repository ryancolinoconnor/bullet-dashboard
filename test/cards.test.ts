import { describe, expect, it } from "vitest";
import {
	badgeFor,
	CardRule,
	parseByMode,
	parseDateValue,
	parseFileCard,
	parseFrontmatter,
	parseParagraphs,
	ruleFor,
} from "../src/cards";
import { filterChuks, parseChuks } from "../src/parser";

const MTIME = new Date(2026, 0, 1, 12, 0).getTime();
const CTIME = new Date(2025, 5, 2, 9, 30).getTime();

describe("frontmatter", () => {
	it("reads inline, block and string tags plus created/date", () => {
		const a = parseFrontmatter(["---", "tags: [voice, \"idea\", #work]", "created: 2026-03-04T08:15", "---", "body"]);
		expect(a.tags).toEqual(["voice", "idea", "work"]);
		expect(a.created).toBe(new Date(2026, 2, 4, 8, 15).getTime());
		expect(a.bodyStart).toBe(4);

		const b = parseFrontmatter(["---", "tags:", "  - memo", "  - '#todo'", "date: 2026-03-05", "---"]);
		expect(b.tags).toEqual(["memo", "todo"]);
		expect(b.created).toBe(new Date(2026, 2, 5).getTime());

		const c = parseFrontmatter(["---", "tag: one, two", "---"]);
		expect(c.tags).toEqual(["one", "two"]);
		expect(c.created).toBeNull();
	});

	it("prefers created over date and handles zones", () => {
		const fm = parseFrontmatter(["---", "date: 2020-01-01", "created: 2026-03-04T08:15:00Z", "---"]);
		expect(fm.created).toBe(Date.UTC(2026, 2, 4, 8, 15));
		expect(parseDateValue("2026-02-30")).toBeNull();
		expect(parseDateValue('"2026-03-04 07:05"')).toBe(new Date(2026, 2, 4, 7, 5).getTime());
	});

	it("no frontmatter = body starts at line 0", () => {
		expect(parseFrontmatter(["hello", "---"]).bodyStart).toBe(0);
		expect(parseFrontmatter(["---", "unclosed"]).bodyStart).toBe(0);
	});
});

describe("file mode", () => {
	it("makes one card per note, dated by frontmatter", () => {
		const md = "---\ncreated: 2026-03-04T08:15\ntags: [voice]\n---\n\nBought milk. Thought about #ideas\n\nSecond para";
		const [c, ...rest] = parseFileCard(md, "Murlivo/Memo 12.md", MTIME, CTIME);
		expect(rest).toEqual([]);
		expect(c.kind).toBe("file");
		expect(c.title).toBe("Memo 12");
		expect(c.dateSource).toBe("frontmatter");
		expect(c.date).toBe(new Date(2026, 2, 4, 8, 15).getTime());
		expect(c.text).toBe("Bought milk. Thought about #ideas\n\nSecond para");
		expect(c.tags).toEqual(["voice", "ideas"]);
		expect(c.task).toBeNull();
		expect(c.line).toBe(5);
		expect(c.lower).toContain("memo 12");
	});

	it("falls back to ctime, then mtime, and skips empty notes", () => {
		expect(parseFileCard("just text", "a.md", MTIME, CTIME)[0].dateSource).toBe("ctime");
		expect(parseFileCard("just text", "a.md", MTIME, CTIME)[0].date).toBe(CTIME);
		expect(parseFileCard("just text", "a.md", MTIME, 0)[0].dateSource).toBe("mtime");
		expect(parseFileCard("---\ncreated: 2026-01-01\n---\n\n  \n", "a.md", MTIME, CTIME)).toEqual([]);
	});

	it("uses a frontmatter title when present", () => {
		expect(parseFileCard("---\ntitle: Walk thoughts\n---\nhi", "x/2026-01-01 0800.md", MTIME, CTIME)[0].title).toBe(
			"Walk thoughts",
		);
	});
});

describe("paragraphs mode", () => {
	it("splits on blank lines and headings, keeps fences whole", () => {
		const md = [
			"---",
			"tags: [x]",
			"---",
			"# 2026-03-01",
			"first thought",
			"continues here",
			"",
			"second #idea",
			"## later",
			"third",
			"```",
			"code",
			"",
			"more code",
			"```",
			"",
			"",
			"fourth 2026-02-10",
		].join("\n");
		const cards = parseParagraphs(md, "Notes/Day.md", MTIME);
		expect(cards.map((c) => c.text)).toEqual([
			"first thought\ncontinues here",
			"second #idea",
			"third\n```\ncode\n\nmore code\n```",
			"fourth 2026-02-10",
		]);
		expect(cards.every((c) => c.kind === "paragraph")).toBe(true);
		expect(cards[0].dateSource).toBe("heading");
		expect(cards[0].date).toBe(new Date(2026, 2, 1).getTime());
		expect(cards[1].tags).toEqual(["idea"]);
		// "## later" has no date, so the H1 date still applies.
		expect(cards[2].dateSource).toBe("heading");
		expect(cards[0].line).toBe(4);
		expect(cards[0].endLine).toBe(5);
	});

	it("uses inline date then mtime without headings", () => {
		const cards = parseParagraphs("met Sam 2026-02-10\n\nno date", "a.md", MTIME);
		expect(cards[0].dateSource).toBe("inline");
		expect(cards[1].dateSource).toBe("mtime");
	});

	it("a horizontal rule separates blocks", () => {
		expect(parseParagraphs("a\n---\nb", "a.md", MTIME).map((c) => c.text)).toEqual(["a", "b"]);
	});
});

describe("rules", () => {
	const rules: CardRule[] = [
		{ folder: "", mode: "bullets", label: "" },
		{ folder: "Murlivo", mode: "file", label: "" },
		{ folder: "Murlivo/Long", mode: "paragraphs", label: "Long memo" },
		{ folder: "Inbox.md", mode: "paragraphs", label: "" },
	];

	it("most specific folder wins; exact note path beats folders", () => {
		expect(ruleFor("Daily/2026-01-01.md", rules)?.mode).toBe("bullets");
		expect(ruleFor("Murlivo/a.md", rules)?.mode).toBe("file");
		expect(ruleFor("Murlivo/Long/a.md", rules)?.mode).toBe("paragraphs");
		expect(ruleFor("MurlivoX/a.md", rules)?.mode).toBe("bullets");
		expect(ruleFor("Inbox.md", rules)?.mode).toBe("paragraphs");
		expect(ruleFor("/Murlivo/", [{ folder: "/Murlivo/", mode: "file", label: "" }])).toBeNull();
		expect(ruleFor("Murlivo/a.md", [{ folder: "/Murlivo/", mode: "file", label: "" }])?.mode).toBe("file");
		expect(ruleFor("a.md", [{ folder: "Murlivo", mode: "file", label: "" }])).toBeNull();
	});

	it("badge: label, else folder name for file mode, else note name", () => {
		expect(badgeFor("Murlivo/Long/a.md", rules[2])).toBe("Long memo");
		expect(badgeFor("Murlivo/a.md", rules[1])).toBe("Murlivo");
		expect(badgeFor("Daily/2026-01-01.md", rules[0])).toBe("2026-01-01");
	});

	it("parseByMode dispatches", () => {
		expect(parseByMode("bullets", "- a\n- b", "x.md", MTIME, CTIME).length).toBe(2);
		expect(parseByMode("file", "- a\n- b", "x.md", MTIME, CTIME).length).toBe(1);
		expect(parseByMode("paragraphs", "a\n\nb", "x.md", MTIME, CTIME).length).toBe(2);
	});
});

describe("source: search", () => {
	it("filters by badge text, negation and quotes", () => {
		const memos = parseFileCard("milk", "Murlivo/m1.md", MTIME, CTIME).map((c) => ({ ...c, source: "Voice memo" }));
		const bullets = parseChuks("- milk run\n- other", "Daily/d.md", MTIME);
		const all = [...memos, ...bullets];
		expect(filterChuks(all, { query: "source:voice", tags: [] })).toHaveLength(1);
		expect(filterChuks(all, { query: 'source:"voice memo" milk', tags: [] })).toHaveLength(1);
		expect(filterChuks(all, { query: "-source:voice milk", tags: [] }).map((c) => c.text)).toEqual(["milk run"]);
		expect(filterChuks(all, { query: "src:d milk", tags: [] }).map((c) => c.text)).toEqual(["milk run"]);
		// File cards match on their title too.
		expect(filterChuks(all, { query: "m1", tags: [] })).toHaveLength(1);
	});
});
