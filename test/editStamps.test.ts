import { describe, expect, it } from "vitest";
import { ChukIndex, IndexIO } from "../src/chukIndex";
import { cardKey, EditStamps, hashText } from "../src/editStamps";
import { filterChuks, sortChuks } from "../src/parser";

interface F {
	path: string;
	stat: { mtime: number };
	content: string;
}

function setup(files: F[], stored?: unknown) {
	let clock = 1_000_000;
	const stamps = new EditStamps(stored, () => clock);
	const io: IndexIO<F> = {
		list: () => files,
		include: () => true,
		mayHaveChuks: () => true,
		read: async (f) => f.content,
	};
	const index = new ChukIndex<F>(io, stamps);
	return { index, stamps, tick: (t: number) => (clock = t) };
}

const texts = (cs: { text: string }[]) => cs.map((c) => c.text);

describe("EditStamps", () => {
	it("hash is stable and content-sensitive; ticking a task changes the key", () => {
		expect(hashText("abc")).toBe(hashText("abc"));
		expect(hashText("abc")).not.toBe(hashText("abd"));
		const open = { text: "water plants", task: { checked: false, status: " " } };
		const done = { text: "water plants", task: { checked: true, status: "x" } };
		expect(cardKey(open)).not.toBe(cardKey(done));
	});

	it("cold scan uses file mtime and persists nothing", async () => {
		const a: F = { path: "a.md", stat: { mtime: 500 }, content: "- one\n- two" };
		const { index, stamps } = setup([a]);
		await index.build();
		expect(index.all().map((c) => c.edited)).toEqual([500, 500]);
		expect(stamps.size()).toBe(0);
		expect(stamps.dirty).toBe(false);
	});

	it("a live edit stamps only new/changed bullets with now; moves keep their stamp", async () => {
		const a: F = { path: "a.md", stat: { mtime: 500 }, content: "- one\n- two\n- three" };
		const { index, stamps, tick } = setup([a]);
		await index.build();

		tick(2000);
		a.content = "- one\n- two edited\n- three";
		a.stat.mtime = 2000;
		await index.update(a);
		const byText = (t: string) => index.all().find((c) => c.text === t)!.edited;
		expect(byText("two edited")).toBe(2000);
		expect(byText("one")).toBe(500); // untouched: keeps its first-seen time
		expect(stamps.dirty).toBe(true);
		expect(texts(index.all("edited"))[0]).toBe("two edited");

		// Move "one" to the bottom and add a new bullet: "one" keeps 500, new gets 3000.
		tick(3000);
		a.content = "- new idea\n- two edited\n- three\n- one";
		a.stat.mtime = 3000;
		await index.update(a);
		expect(byText("one")).toBe(500);
		expect(byText("new idea")).toBe(3000);
		expect(byText("two edited")).toBe(2000);
		// Equal edit times (500) fall back to date, then later line first.
		expect(texts(index.all("edited")).slice(2)).toEqual(["one", "three"]);
		expect(texts(index.all("edited")).slice(0, 2)).toEqual(["new idea", "two edited"]);
	});

	it("stamps survive a restart (persisted data) and a rename", async () => {
		const a: F = { path: "a.md", stat: { mtime: 500 }, content: "- one\n- two" };
		const first = setup([a]);
		await first.index.build();
		first.tick(9000);
		a.content = "- one\n- two!";
		a.stat.mtime = 9000;
		await first.index.update(a);
		const saved = JSON.parse(JSON.stringify(first.stamps));

		// Restart: file mtime now later than both, but stamps win.
		a.stat.mtime = 9999;
		const second = setup([a], saved);
		await second.index.build();
		const ed = Object.fromEntries(second.index.all().map((c) => [c.text, c.edited]));
		expect(ed).toEqual({ one: 500, "two!": 9000 });

		second.stamps.rename("a.md", "b.md");
		expect(second.stamps.get("b.md", cardKey({ text: "two!", task: null }))).toBe(9000);
		expect(second.stamps.get("a.md", cardKey({ text: "two!", task: null }))).toBeUndefined();
		second.stamps.remove("b.md");
		expect(second.stamps.size()).toBe(0);
	});

	it("drops stamps for deleted bullets on a live edit; rename update (live=false) stamps nothing new", async () => {
		const a: F = { path: "a.md", stat: { mtime: 1 }, content: "- x\n- y" };
		const { index, stamps, tick } = setup([a]);
		await index.build();
		tick(50);
		a.content = "- x";
		a.stat.mtime = 50;
		await index.update(a);
		expect(stamps.size()).toBe(1); // only x is kept

		const b: F = { path: "b.md", stat: { mtime: 60 }, content: "- moved" };
		tick(70);
		await index.update(b, false);
		expect(index.all().find((c) => c.text === "moved")!.edited).toBe(60);
	});

	it("sanitizes junk persisted data", () => {
		const s = new EditStamps({ "a.md": { k: 5, bad: "x" }, "b.md": null, "c.md": {} });
		expect(s.toJSON()).toEqual({ "a.md": { k: 5 } });
		expect(new EditStamps("nope").size()).toBe(0);
	});

	it("sort by edited breaks ties by date; tasks filter", () => {
		const base = { path: "a.md", endLine: 0, rawLine: "", tags: [], tagsLower: [], kind: "bullet" as const, source: "a", dateSource: "mtime" as const };
		const cs = [
			{ ...base, line: 0, text: "a", lower: "a", task: null, date: 1, edited: 10 },
			{ ...base, line: 1, text: "b", lower: "b", task: { checked: false, status: " " }, date: 5, edited: 10 },
			{ ...base, line: 2, text: "c", lower: "c", task: { checked: true, status: "x" }, date: 9, edited: 1 },
		];
		expect(texts(sortChuks(cs, "edited"))).toEqual(["b", "a", "c"]);
		expect(texts(sortChuks(cs, "date"))).toEqual(["c", "b", "a"]);
		expect(texts(filterChuks(cs, { query: "", tags: [], tasks: "any" }))).toEqual(["b", "c"]);
		expect(texts(filterChuks(cs, { query: "", tags: [], tasks: "open" }))).toEqual(["b"]);
		expect(texts(filterChuks(cs, { query: "", tags: [], tasks: "done" }))).toEqual(["c"]);
		expect(texts(filterChuks(cs, { query: "", tags: [], tasks: null }))).toEqual(["a", "b", "c"]);
	});

	it("is fast on a big vault", async () => {
		const files: F[] = [];
		for (let f = 0; f < 2000; f++) {
			files.push({ path: `n${f}.md`, stat: { mtime: f }, content: Array.from({ length: 16 }, (_, i) => `- bullet ${f}-${i} #t${i % 5}`).join("\n") });
		}
		const { index } = setup(files);
		const t0 = performance.now();
		await index.build();
		const all = index.all("edited");
		const ms = performance.now() - t0;
		expect(all.length).toBe(32000);
		expect(ms).toBeLessThan(3000);
	});
});
