import { describe, expect, it } from "vitest";
import {
	badgeFor,
	isAudioLine,
	isVoiceMemo,
	CardRule,
	parseByMode,
	parseDateValue,
	parseFileCard,
	parseFrontmatter,
	parseParagraphs,
	ruleFor,
} from "../src/cards";
import { filterCards, parseCards } from "../src/parser";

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
		const [c, ...rest] = parseFileCard(md, "Voice/Memo 12.md", MTIME, CTIME);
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
		{ folder: "Voice", mode: "file", label: "" },
		{ folder: "Voice/Long", mode: "paragraphs", label: "Long memo" },
		{ folder: "Inbox.md", mode: "paragraphs", label: "" },
	];

	it("most specific folder wins; exact note path beats folders", () => {
		expect(ruleFor("Daily/2026-01-01.md", rules)?.mode).toBe("bullets");
		expect(ruleFor("Voice/a.md", rules)?.mode).toBe("file");
		expect(ruleFor("Voice/Long/a.md", rules)?.mode).toBe("paragraphs");
		expect(ruleFor("VoiceX/a.md", rules)?.mode).toBe("bullets");
		expect(ruleFor("Inbox.md", rules)?.mode).toBe("paragraphs");
		expect(ruleFor("/Voice/", [{ folder: "/Voice/", mode: "file", label: "" }])).toBeNull();
		expect(ruleFor("Voice/a.md", [{ folder: "/Voice/", mode: "file", label: "" }])?.mode).toBe("file");
		expect(ruleFor("a.md", [{ folder: "Voice", mode: "file", label: "" }])).toBeNull();
	});

	it("badge: label, else folder name for file mode, else note name", () => {
		expect(badgeFor("Voice/Long/a.md", rules[2])).toBe("Long memo");
		expect(badgeFor("Voice/a.md", rules[1])).toBe("Voice");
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
		const memos = parseFileCard("milk", "Voice/m1.md", MTIME, CTIME).map((c) => ({ ...c, source: "Voice memo" }));
		const bullets = parseCards("- milk run\n- other", "Daily/d.md", MTIME);
		const all = [...memos, ...bullets];
		expect(filterCards(all, { query: "source:voice", tags: [] })).toHaveLength(1);
		expect(filterCards(all, { query: 'source:"voice memo" milk', tags: [] })).toHaveLength(1);
		expect(filterCards(all, { query: "-source:voice milk", tags: [] }).map((c) => c.text)).toEqual(["milk run"]);
		expect(filterCards(all, { query: "src:d milk", tags: [] }).map((c) => c.text)).toEqual(["milk run"]);
		// File cards match on their title too.
		expect(filterCards(all, { query: "m1", tags: [] })).toHaveLength(1);
	});
});

describe("voice memos (Murlivo)", () => {
	const MEMO = [
		"---",
		"id: 4441a0ee-88dd-40b2-b86d-89ee75d9fe78",
		"created: 2026-12-20T08:10:34-05:00",
		"duration: 0:19",
		"language: en",
		"source: watch",
		'audio: "081034 I had a dream that I was walking a.ogg"',
		"---",
		"",
		"# I had a dream that I was walking a…",
		"",
		"[Audio](<audio/081034 I had a dream that I was walking a.ogg>)",
		"",
		"I had a dream that I was walking a ridge hike and a woman that was walking with her partner.",
		"",
		"Then we were in Japan and we had to rush for the airplane.",
		"",
	].join("\n");
	const TEXT =
		"I had a dream that I was walking a ridge hike and a woman that was walking with her partner.\n" +
		"Then we were in Japan and we had to rush for the airplane.";

	it("spots audio lines", () => {
		expect(isAudioLine("[Audio](<audio/081034 I had a.ogg>)")).toBe(true);
		expect(isAudioLine("[Audio](audio/081034%20I%20had.m4a)")).toBe(true);
		expect(isAudioLine("![[081034 I had a.ogg]]")).toBe(true);
		expect(isAudioLine("- [[rec.mp3|Audio]]")).toBe(true);
		expect(isAudioLine('<audio controls src="a.ogg"></audio>')).toBe(true);
		expect(isAudioLine("[notes](notes.md)")).toBe(false);
		expect(isAudioLine("listen to [this](a.ogg) later")).toBe(false);
	});

	it("bullets mode: one card with just the transcript, dated from frontmatter", () => {
		const cards = parseByMode("bullets", MEMO, "Voice/081034.md", MTIME, CTIME);
		expect(cards).toHaveLength(1);
		expect(cards[0].text).toBe(TEXT);
		expect(cards[0].kind).toBe("paragraph");
		expect(cards[0].date).toBe(Date.UTC(2026, 11, 20, 13, 10, 34));
		expect(cards[0].dateSource).toBe("frontmatter");
		expect(cards[0].line).toBe(13);
	});

	it("paragraphs mode: same single transcript card (paragraphs stay together)", () => {
		const cards = parseByMode("paragraphs", MEMO, "Voice/081034.md", MTIME, CTIME);
		expect(cards.map((c) => c.text)).toEqual([TEXT]);
	});

	it("whole-note mode drops the auto title and audio link", () => {
		const [c] = parseByMode("file", MEMO, "Voice/081034.md", MTIME, CTIME);
		expect(c.text).toBe(TEXT);
		expect(c.line).toBe(13);
	});

	it("whole-note mode keeps a real heading", () => {
		const md = "---\naudio: a.ogg\n---\n# Groceries\n[Audio](a.ogg)\nmilk and eggs\n";
		const [c] = parseByMode("file", md, "Voice/a.md", MTIME, CTIME);
		expect(c.text).toBe("# Groceries\nmilk and eggs");
	});

	it("a day note with several recordings gives one card each", () => {
		const md = [
			"# 2026-12-20",
			"## 08:10 First memo words",
			"![[0810.ogg]]",
			"First memo words and more.",
			"## 09:00 Second",
			"![[0900.ogg]]",
			"Second memo.",
			"",
			"Its second paragraph.",
		].join("\n");
		const cards = parseByMode("bullets", md, "Inbox/2026-12-20.md", MTIME, CTIME);
		expect(cards.map((c) => c.text)).toEqual(["First memo words and more.", "Second memo.\nIts second paragraph."]);
		expect(cards[0].date).toBe(new Date(2026, 11, 20).getTime());
	});

	it("notes with bullets and no audio are unchanged", () => {
		const md = "# Ideas\n- one\n- two\n";
		expect(parseByMode("bullets", md, "a.md", MTIME, CTIME).map((c) => c.text)).toEqual(["one", "two"]);
		expect(isVoiceMemo(md.split("\n"))).toBe(false);
	});

	it("blank lines are cleared from memo cards, but kept inside code fences", () => {
		const md = "---\naudio: a.ogg\n---\n\none\n\n\n  \ntwo\n\n```\nx\n\ny\n```\n";
		for (const mode of ["bullets", "paragraphs", "file"] as const) {
			expect(parseByMode(mode, md, "Voice/a.md", MTIME, CTIME).map((c) => c.text)).toEqual(["one\ntwo\n```\nx\n\ny\n```"]);
		}
	});

	it("plain paragraph notes without audio still give nothing in bullets mode", () => {
		expect(parseByMode("bullets", "just text\n\nmore text\n", "a.md", MTIME, CTIME)).toEqual([]);
	});
});
