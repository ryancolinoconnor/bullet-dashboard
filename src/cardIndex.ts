// Incremental per-file index of cards. No Obsidian imports: file access is injected,
// so it is unit-testable and the plugin decides what "source" and "may have lists" mean.

import { EditStamps } from "./editStamps";
import { Card, parseCards, SortMode, sortCards } from "./parser";

export interface IndexFile {
	path: string;
	stat: { mtime: number; ctime?: number };
}

export interface IndexIO<F extends IndexFile> {
	/** All files in the current source. */
	list(): F[];
	/** Is this file part of the current source? */
	include(file: F): boolean;
	/** Cheap pre-check (metadataCache listItems). false = skip without reading. */
	mayHaveCards(file: F): boolean;
	read(file: F): Promise<string>;
	/** Cut a note into cards (per card-source rule). Default: bullets. */
	parse?(content: string, file: F): Card[];
}

const BATCH = 64;

export class CardIndex<F extends IndexFile> {
	private entries = new Map<string, { mtime: number; cards: Card[] }>();
	private sorted: Card[] | null = null;
	private sortedBy: SortMode = "date";
	private building: Promise<void> | null = null;
	/** Bumped by clear() so a scan that started under old settings can't write stale entries. */
	private gen = 0;
	built = false;
	/** Number of file reads done, for tests and debugging. */
	reads = 0;

	/** Per-card edit times; filled on every parse. */
	stamps: EditStamps;

	constructor(private io: IndexIO<F>, stamps?: EditStamps) {
		this.stamps = stamps ?? new EditStamps();
	}

	private parse(content: string, file: F): Card[] {
		return this.io.parse ? this.io.parse(content, file) : parseCards(content, file.path, file.stat.mtime);
	}

	clear() {
		this.entries.clear();
		this.sorted = null;
		this.built = false;
		this.building = null;
		this.gen++;
	}

	/** Full scan, once. Reads only files that may have list items and whose mtime changed. */
	build(): Promise<void> {
		if (this.built) return Promise.resolve();
		if (!this.building) {
			const gen = this.gen;
			this.building = (async () => {
				const files = this.io.list();
				const live = new Set(files.map((f) => f.path));
				for (const k of [...this.entries.keys()]) if (!live.has(k)) this.entries.delete(k);
				for (let i = 0; i < files.length; i += BATCH) {
					await Promise.all(files.slice(i, i + BATCH).map((f) => this.indexFile(f)));
					// Yield so a big vault doesn't freeze the UI.
					if (i + BATCH < files.length) await new Promise((r) => setTimeout(r, 0));
				}
				if (gen === this.gen) {
					this.built = true;
					this.sorted = null;
				}
			})();
		}
		return this.building;
	}

	private async indexFile(file: F, live = false): Promise<boolean> {
		if (!this.io.include(file) || !this.io.mayHaveCards(file)) {
			const had = this.entries.delete(file.path);
			if (had) this.sorted = null;
			return had;
		}
		const hit = this.entries.get(file.path);
		if (hit && hit.mtime === file.stat.mtime) return false;
		const gen = this.gen;
		const content = await this.io.read(file);
		this.reads++;
		if (gen !== this.gen) return false;
		const cards = this.parse(content, file);
		// Re-check: another update for this path may have landed while we were reading.
		const prev = this.entries.get(file.path)?.cards ?? null;
		this.stamps.apply(file.path, cards, file.stat.mtime, prev, live);
		this.entries.set(file.path, { mtime: file.stat.mtime, cards });
		this.sorted = null;
		return true;
	}

	/**
	 * Re-index one file after it changed. Returns true if the feed may need a redraw.
	 * live (default): the user just edited it, so new or changed cards are stamped "now".
	 * Pass live=false for renames and other non-edits.
	 */
	update(file: F, live = true): Promise<boolean> {
		return this.indexFile(file, live);
	}

	remove(path: string): boolean {
		const had = this.entries.delete(path);
		if (had) this.sorted = null;
		return had;
	}

	has(path: string): boolean {
		return this.entries.has(path);
	}

	/** Cards for one file (from the index if present, else parsed on demand, not stored). */
	async forFile(file: F, by: SortMode = "date"): Promise<Card[]> {
		const hit = this.entries.get(file.path);
		if (hit && hit.mtime === file.stat.mtime) return sortCards(hit.cards, by);
		const content = await this.io.read(file);
		this.reads++;
		const cards = this.parse(content, file);
		this.stamps.lookup(file.path, cards, file.stat.mtime, hit?.cards ?? null);
		return sortCards(cards, by);
	}

	/** Flat stream of every indexed card, newest first by date or by last edit (sorted lazily, cached until a change). */
	all(by: SortMode = "date"): Card[] {
		if (!this.sorted || this.sortedBy !== by) {
			const flat: Card[] = [];
			for (const e of this.entries.values()) for (const c of e.cards) flat.push(c);
			this.sorted = sortCards(flat, by);
			this.sortedBy = by;
		}
		return this.sorted;
	}
}
