// Incremental per-file index of chuks. No Obsidian imports: file access is injected,
// so it is unit-testable and the plugin decides what "source" and "may have lists" mean.

import { Chuk, parseChuks, sortChuks } from "./parser";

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
	mayHaveChuks(file: F): boolean;
	read(file: F): Promise<string>;
	/** Cut a note into cards (per card-source rule). Default: bullets. */
	parse?(content: string, file: F): Chuk[];
}

const BATCH = 64;

export class ChukIndex<F extends IndexFile> {
	private entries = new Map<string, { mtime: number; chuks: Chuk[] }>();
	private sorted: Chuk[] | null = null;
	private building: Promise<void> | null = null;
	/** Bumped by clear() so a scan that started under old settings can't write stale entries. */
	private gen = 0;
	built = false;
	/** Number of file reads done, for tests and debugging. */
	reads = 0;

	constructor(private io: IndexIO<F>) {}

	private parse(content: string, file: F): Chuk[] {
		return this.io.parse ? this.io.parse(content, file) : parseChuks(content, file.path, file.stat.mtime);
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

	private async indexFile(file: F): Promise<boolean> {
		if (!this.io.include(file) || !this.io.mayHaveChuks(file)) {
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
		this.entries.set(file.path, { mtime: file.stat.mtime, chuks: this.parse(content, file) });
		this.sorted = null;
		return true;
	}

	/** Re-index one file after it changed. Returns true if the feed may need a redraw. */
	update(file: F): Promise<boolean> {
		return this.indexFile(file);
	}

	remove(path: string): boolean {
		const had = this.entries.delete(path);
		if (had) this.sorted = null;
		return had;
	}

	has(path: string): boolean {
		return this.entries.has(path);
	}

	/** Chuks for one file (from the index if present, else parsed on demand, not stored). */
	async forFile(file: F): Promise<Chuk[]> {
		const hit = this.entries.get(file.path);
		if (hit && hit.mtime === file.stat.mtime) return sortChuks(hit.chuks);
		const content = await this.io.read(file);
		this.reads++;
		return sortChuks(this.parse(content, file));
	}

	/** Flat, newest-first stream of every indexed chuk (sorted lazily, cached until a change). */
	all(): Chuk[] {
		if (!this.sorted) {
			const flat: Chuk[] = [];
			for (const e of this.entries.values()) for (const c of e.chuks) flat.push(c);
			this.sorted = sortChuks(flat);
		}
		return this.sorted;
	}
}
