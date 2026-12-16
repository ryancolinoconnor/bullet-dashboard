// Per-card heights set by dragging a card's grip. Pure (no Obsidian imports) so it is unit-testable.
//
// Keyed like the edit stamps: note path + a hash of the card's content (cardKey), so a card
// keeps its size when it moves to another line. Heights are stored in em so they follow the
// font size.

/** Persisted form: { [path]: { [cardKey]: heightEm } } */
export type SizeData = Record<string, Record<string, number>>;

/** Smallest height a card can be dragged to: about 2 lines at line-height 1.5. */
export const MIN_SIZE_EM = 3;

/** Round to 0.1em and keep at or above the minimum; null for anything unusable. */
export function cleanSize(em: unknown): number | null {
	if (typeof em !== "number" || !Number.isFinite(em) || em <= 0) return null;
	return Math.max(MIN_SIZE_EM, Math.round(em * 10) / 10);
}

export class CardSizes {
	private data: SizeData;
	/** Set whenever the persisted data changes; the plugin saves (debounced) and clears it. */
	dirty = false;

	constructor(data?: unknown) {
		this.data = CardSizes.sanitize(data);
	}

	static sanitize(data: unknown): SizeData {
		const out: SizeData = {};
		if (!data || typeof data !== "object") return out;
		for (const [path, m] of Object.entries(data as Record<string, unknown>)) {
			if (!m || typeof m !== "object") continue;
			const inner: Record<string, number> = {};
			for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
				const em = cleanSize(v);
				if (em !== null) inner[k] = em;
			}
			if (Object.keys(inner).length) out[path] = inner;
		}
		return out;
	}

	toJSON(): SizeData {
		return this.data;
	}

	has(path: string): boolean {
		return !!this.data[path];
	}

	get(path: string, key: string): number | undefined {
		return this.data[path]?.[key];
	}

	/** Set a card's height in em; null (or junk) resets it to the default. */
	set(path: string, key: string, em: number | null): void {
		const v = em === null ? null : cleanSize(em);
		const cur = this.data[path]?.[key];
		if (v === null) {
			if (cur === undefined) return;
			delete this.data[path][key];
			if (!Object.keys(this.data[path]).length) delete this.data[path];
		} else {
			if (cur === v) return;
			(this.data[path] ??= {})[key] = v;
		}
		this.dirty = true;
	}

	/** Drop sizes for cards that no longer exist in a note (live keys = current cardKeys). */
	prune(path: string, liveKeys: Iterable<string>): void {
		const m = this.data[path];
		if (!m) return;
		const live = new Set(liveKeys);
		for (const k of Object.keys(m)) {
			if (!live.has(k)) {
				delete m[k];
				this.dirty = true;
			}
		}
		if (!Object.keys(m).length) delete this.data[path];
	}

	remove(path: string): void {
		if (this.data[path]) {
			delete this.data[path];
			this.dirty = true;
		}
	}

	rename(oldPath: string, newPath: string): void {
		const m = this.data[oldPath];
		if (!m) return;
		delete this.data[oldPath];
		this.data[newPath] = m;
		this.dirty = true;
	}
}
