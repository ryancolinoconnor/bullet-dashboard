// Groups: a top-level bullet with bullets one indent level under it is not a card itself. Each
// of those child bullets is a full card, and the parent is shown as a thin outline around them
// with its text as a small header. The outline colour is hashed from the parent bullet (note path
// + its own first line). Pure, so it is unit-testable.

import { hashText } from "./editStamps";
import type { Card, CardGroup } from "./parser";

export interface Group {
	/** Stable id of the group (path + parent bullet line number). */
	key: string;
	/** 0-359, for hsl(). */
	hue: number;
}

/** The parent bullet's own line: the text up to the first line break, without trailing space. */
export function parentLine(text: string): string {
	const nl = text.indexOf("\n");
	return (nl < 0 ? text : text.slice(0, nl)).trim();
}

/** FNV-1a of path + parent line, mapped onto the colour wheel. Same input, same hue, every time. */
export function groupHue(path: string, parent: string): number {
	return parseInt(hashText(path + "\u0000" + parent), 36) % 360;
}

/** A card's group, or null for an ordinary card (a top-level bullet with no child bullets). */
export function groupOf(c: Pick<Card, "path" | "group">): Group | null {
	if (!c.group) return null;
	return { key: c.group.key, hue: groupHue(c.path, parentLine(c.group.label)) };
}

/** One entry in the feed: a lone card, or a group of child cards (document order). */
export type FeedItem =
	| { kind: "card"; card: Card }
	| { kind: "group"; group: CardGroup; path: string; hue: number; cards: Card[] };

/**
 * Turn an already sorted and filtered card list into feed entries. A group sits where its best
 * (first-sorted) surviving child would be, and holds every surviving child in document order.
 * Groups with no surviving children never appear. outlines=false: every card stands alone.
 */
export function buildFeed(sorted: Card[], outlines = true): FeedItem[] {
	const out: FeedItem[] = [];
	if (!outlines) {
		for (const card of sorted) out.push({ kind: "card", card });
		return out;
	}
	const byKey = new Map<string, Extract<FeedItem, { kind: "group" }>>();
	for (const card of sorted) {
		const g = card.group;
		if (!g) {
			out.push({ kind: "card", card });
			continue;
		}
		let item = byKey.get(g.key);
		if (!item) {
			item = { kind: "group", group: g, path: card.path, hue: groupHue(card.path, parentLine(g.label)), cards: [] };
			byKey.set(g.key, item);
			out.push(item);
		}
		item.cards.push(card);
	}
	for (const item of byKey.values()) item.cards.sort((a, b) => a.line - b.line);
	return out;
}

/** Number of cards in feed entries (a group counts its cards, not itself). */
export function feedCardCount(items: FeedItem[]): number {
	let n = 0;
	for (const it of items) n += it.kind === "card" ? 1 : it.cards.length;
	return n;
}
