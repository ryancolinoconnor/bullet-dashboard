// Per-bullet "last edited" times. Obsidian only knows a file's mtime, so we stamp a card
// when the index sees its content change. Pure (no Obsidian imports) so it is unit-testable.
//
// Stamps are keyed by note path + a hash of the card's content (task status + text), so a
// bullet that only moves to another line keeps its stamp. Editing the text makes a new hash,
// which counts as an edit.

import type { Card } from "./parser";

/** Persisted form: { [path]: { [contentHash]: epochMs } } */
export type StampData = Record<string, Record<string, number>>;

/** FNV-1a 32-bit, base36. Fast and plenty for telling a note's bullets apart. */
export function hashText(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

/** What counts as "the content" of a card: ticking a task is an edit too. */
export function cardKey(c: Pick<Card, "text" | "task">): string {
	return hashText((c.task ? "[" + c.task.status + "]" : "") + c.text);
}

export class EditStamps {
	private data: StampData;
	/** Set whenever the persisted data changes; the plugin saves (debounced) and clears it. */
	dirty = false;

	constructor(data?: unknown, private now: () => number = Date.now) {
		this.data = EditStamps.sanitize(data);
	}

	static sanitize(data: unknown): StampData {
		const out: StampData = {};
		if (!data || typeof data !== "object") return out;
		for (const [path, m] of Object.entries(data as Record<string, unknown>)) {
			if (!m || typeof m !== "object") continue;
			const inner: Record<string, number> = {};
			for (const [k, v] of Object.entries(m as Record<string, unknown>)) if (typeof v === "number" && isFinite(v)) inner[k] = v;
			if (Object.keys(inner).length) out[path] = inner;
		}
		return out;
	}

	toJSON(): StampData {
		return this.data;
	}

	/** Number of stamped cards (for debugging/tests). */
	size(): number {
		let n = 0;
		for (const m of Object.values(this.data)) n += Object.keys(m).length;
		return n;
	}

	get(path: string, key: string): number | undefined {
		return this.data[path]?.[key];
	}

	/**
	 * Fill in `edited` on freshly parsed cards of one file.
	 * - A stored stamp for the same content wins (survives restarts and line moves).
	 * - Else the value from the previous parse in this session (keeps fallbacks stable).
	 * - Else, on a live edit of a file we had already seen, it's new or changed: now.
	 * - Else (cold scan, first sight) the file's mtime, not persisted.
	 * On a live edit every card of the file is persisted and stamps for content that is gone
	 * are dropped, so notes you touch are fully stamped and stay small.
	 */
	apply(path: string, cards: Card[], mtime: number, prev: Card[] | null, live: boolean): void {
		const prevByKey = new Map<string, number>();
		if (prev) for (const p of prev) if (p.edited !== undefined) prevByKey.set(cardKey(p), p.edited);
		const stored = this.data[path];
		const stampNew = live && prev !== null;
		const now = stampNew ? this.now() : 0;
		const next: Record<string, number> = {};
		for (const c of cards) {
			const key = cardKey(c);
			const t: number = stored?.[key] ?? prevByKey.get(key) ?? (stampNew ? now : mtime);
			c.edited = t;
			if (stampNew || stored?.[key] !== undefined) next[key] = t;
		}
		if (!stampNew) {
			// Cold read: only keep what we had (don't persist fallbacks), but don't drop anything
			// either: a stale cache read must not lose stamps.
			return;
		}
		if (!sameRecord(stored, next)) {
			if (Object.keys(next).length) this.data[path] = next;
			else delete this.data[path];
			this.dirty = true;
		}
	}

	/** Read-only lookup for cards that are parsed but not stored (current note only). */
	lookup(path: string, cards: Card[], mtime: number, prev: Card[] | null): void {
		const prevByKey = new Map<string, number>();
		if (prev) for (const p of prev) if (p.edited !== undefined) prevByKey.set(cardKey(p), p.edited);
		const stored = this.data[path];
		for (const c of cards) {
			const key = cardKey(c);
			c.edited = stored?.[key] ?? prevByKey.get(key) ?? mtime;
		}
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

function sameRecord(a: Record<string, number> | undefined, b: Record<string, number>): boolean {
	const ka = a ? Object.keys(a) : [];
	const kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (const k of kb) if (a?.[k] !== b[k]) return false;
	return true;
}
