import { describe, expect, it } from "vitest";
import { Chuk, excludedBy, filterChuks, normExcluded, withoutExcluded } from "../src/parser";

const card = (path: string, text = "hello"): Chuk => ({
	path, line: 0, endLine: 0, rawLine: "- " + text, text, lower: text.toLowerCase(), tags: [], tagsLower: [],
	task: null, date: 0, dateSource: "mtime", kind: "bullet", source: "x",
});

describe("excluded folders", () => {
	it("normalizes: trims slashes and spaces, lowercases, dedupes, accepts lines or commas", () => {
		expect(normExcluded(["/Voice/", " Archive ", "", "voice", "Templates\\Old"])).toEqual(["voice", "archive", "templates/old"]);
		expect(normExcluded("Voice/\n\n Archive, Old")).toEqual(["voice", "archive", "old"]);
	});

	it("matches on folder boundaries only: voice does not exclude voice-notes", () => {
		const ex = normExcluded(["voice/"]);
		expect(excludedBy("Voice/memo.md", ex)).toBe("voice");
		expect(excludedBy("voice/deep/sub/memo.md", ex)).toBe("voice");
		expect(excludedBy("voice-notes/memo.md", ex)).toBeNull();
		expect(excludedBy("voice.md", ex)).toBeNull();
		expect(excludedBy("other/voice/memo.md", ex)).toBeNull();
		expect(excludedBy("Voice/x.md", normExcluded(["/Voice"]))).toBe("voice");
	});

	it("hides excluded cards from the feed and search, but path: reaches them", () => {
		const cs = [card("Voice/a.md", "milk"), card("voice-notes/b.md", "milk"), card("Inbox/c.md", "milk"), card("Archive/Old/d.md", "milk")];
		const excluded = normExcluded(["Voice", "Archive/Old/"]);
		const paths = (r: Chuk[]) => r.map((c) => c.path);
		expect(paths(withoutExcluded(cs, excluded))).toEqual(["voice-notes/b.md", "Inbox/c.md"]);
		expect(paths(filterChuks(cs, { query: "", tags: [], excluded }))).toEqual(["voice-notes/b.md", "Inbox/c.md"]);
		expect(paths(filterChuks(cs, { query: "milk", tags: [], excluded }))).toEqual(["voice-notes/b.md", "Inbox/c.md"]);
		expect(paths(filterChuks(cs, { query: "path:voice/", tags: [], excluded }))).toEqual(["Voice/a.md"]);
		expect(paths(filterChuks(cs, { query: "path:Voice milk", tags: [], excluded }))).toEqual(["Voice/a.md", "voice-notes/b.md"]);
		expect(paths(filterChuks(cs, { query: "path:archive/old", tags: [], excluded }))).toEqual(["Archive/Old/d.md"]);
		expect(paths(filterChuks(cs, { query: "-path:voice milk", tags: [], excluded }))).toEqual(["Inbox/c.md"]);
		expect(paths(filterChuks(cs, { query: "", tags: [], excluded: [] }))).toHaveLength(4);
	});
});
