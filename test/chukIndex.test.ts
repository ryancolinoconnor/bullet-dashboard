import { describe, expect, it } from "vitest";
import { ChukIndex, IndexIO } from "../src/chukIndex";
import { parseByMode, ruleFor, CardRule } from "../src/cards";

interface F {
	path: string;
	stat: { mtime: number };
	content: string;
	hasLists: boolean | null; // null = no metadata yet
}

function vault(files: F[], include: (f: F) => boolean = () => true) {
	const io: IndexIO<F> = {
		list: () => files.filter(include),
		include,
		mayHaveChuks: (f) => f.hasLists !== false,
		read: async (f) => f.content,
	};
	return { io, index: new ChukIndex<F>(io) };
}

const file = (path: string, content: string, mtime = 1, hasLists: boolean | null = true): F => ({
	path,
	stat: { mtime },
	content,
	hasLists,
});

describe("ChukIndex", () => {
	it("builds a flat newest-first stream across files and skips files without lists", async () => {
		const files = [
			file("a.md", "- a1 <!-- chuk:2026-12-10T10:00 -->\n- a2 <!-- chuk:2026-12-12T10:00 -->"),
			file("b.md", "## 2026-12-11\n- b1"),
			file("prose.md", "just prose", 1, false),
			file("nometa.md", "- c1 📅 2026-12-01", 1, null),
		];
		const { index } = vault(files);
		await index.build();
		expect(index.all().map((c) => c.text.split(" ")[0])).toEqual(["a2", "b1", "a1", "c1"]);
		expect(index.reads).toBe(3); // prose.md never read
	});

	it("build happens once; concurrent callers share it", async () => {
		const { index } = vault([file("a.md", "- x")]);
		await Promise.all([index.build(), index.build()]);
		await index.build();
		expect(index.reads).toBe(1);
	});

	it("update re-reads only the changed file, and only when mtime moved", async () => {
		const a = file("a.md", "- a");
		const b = file("b.md", "- b");
		const { index } = vault([a, b]);
		await index.build();
		expect(index.reads).toBe(2);
		expect(await index.update(a)).toBe(false); // same mtime
		expect(index.reads).toBe(2);
		a.content = "- a\n- a2";
		a.stat.mtime = 2;
		expect(await index.update(a)).toBe(true);
		expect(index.reads).toBe(3);
		expect(index.all()).toHaveLength(3);
	});

	it("drops a file when its lists go away, it leaves the source, or it is deleted", async () => {
		const a = file("a.md", "- a");
		const b = file("keep/b.md", "- b");
		let inKeep = false;
		const { index } = vault([a, b], (f) => !inKeep || f.path.startsWith("keep/"));
		await index.build();
		expect(index.all()).toHaveLength(2);
		a.hasLists = false;
		expect(await index.update(a)).toBe(true);
		expect(index.all().map((c) => c.text)).toEqual(["b"]);
		expect(index.remove("keep/b.md")).toBe(true);
		expect(index.all()).toHaveLength(0);
		inKeep = true;
		a.hasLists = true;
		expect(await index.update(a)).toBe(false);
	});

	it("clear() invalidates and a stale in-flight scan cannot write", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const a = file("a.md", "- a");
		const io: IndexIO<F> = {
			list: () => [a],
			include: () => true,
			mayHaveChuks: () => true,
			read: async (f) => {
				await gate;
				return f.content;
			},
		};
		const index = new ChukIndex<F>(io);
		const first = index.build();
		index.clear();
		release();
		await first;
		expect(index.built).toBe(false);
		expect(index.all()).toHaveLength(0);
		await index.build();
		expect(index.all()).toHaveLength(1);
	});

	it("forFile parses a file outside the source without storing it", async () => {
		const out = file("other.md", "- o1\n- o2");
		const { index } = vault([out], () => false);
		await index.build();
		expect((await index.forFile(out)).map((c) => c.text)).toEqual(["o2", "o1"]);
		expect(index.has("other.md")).toBe(false);
	});

	it("handles thousands of files quickly", async () => {
		const files: F[] = [];
		for (let i = 0; i < 3000; i++) files.push(file(`n${i}.md`, `## 2026-01-${String((i % 28) + 1).padStart(2, "0")}\n- item ${i} #t${i % 10}\n  - child\n- [ ] task ${i}`, i));
		const { index } = vault(files);
		const t0 = Date.now();
		await index.build();
		expect(index.all()).toHaveLength(6000);
		const one = files[42];
		one.content += "\n- more";
		one.stat.mtime = 99999;
		const t1 = Date.now();
		await index.update(one);
		expect(index.all()).toHaveLength(6001);
		const t2 = Date.now();
		expect(t1 - t0).toBeLessThan(3000);
		expect(t2 - t1).toBeLessThan(200);
	});

	it("uses the parse hook per rule (whole-note memos alongside bullets)", async () => {
		const rules: CardRule[] = [
			{ folder: "", mode: "bullets", label: "" },
			{ folder: "Murlivo", mode: "file", label: "Voice memo" },
		];
		const files = [
			file("Daily/d.md", "- bullet one\n- bullet two", 5),
			file("Murlivo/m1.md", "---\ncreated: 2026-03-04T08:15\n---\nI was thinking about the trip", 5, false),
		];
		const io: IndexIO<F> = {
			list: () => files,
			include: () => true,
			mayHaveChuks: (f) => ruleFor(f.path, rules)?.mode !== "bullets" || f.hasLists !== false,
			read: async (f) => f.content,
			parse: (content, f) => {
				const r = ruleFor(f.path, rules)!;
				return parseByMode(r.mode, content, f.path, f.stat.mtime, 0).map((c) => ({ ...c, source: r.label || c.source }));
			},
		};
		const index = new ChukIndex<F>(io);
		await index.build();
		const all = index.all();
		expect(all).toHaveLength(3);
		const memo = all.find((c) => c.kind === "file")!;
		expect(memo.source).toBe("Voice memo");
		expect(memo.text).toBe("I was thinking about the trip");
		expect((await index.forFile(files[1])).length).toBe(1);
	});
});
