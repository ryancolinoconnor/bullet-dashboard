// Group outlines: a top-level bullet and the bullets indented one level under it form a group.
// In the feed that group is one card, so the card gets an outline in a colour hashed from the
// parent bullet (note path + its own first line). Pure, so it is unit-testable.

import { hashText } from "./editStamps";
import type { Chuk } from "./parser";

export interface Group {
	/** Stable id of the group (path + parent bullet line). */
	key: string;
	/** 0-359, for hsl(). */
	hue: number;
}

/** The parent bullet's own line: the card text up to the first line break, without trailing space. */
export function parentLine(text: string): string {
	const nl = text.indexOf("\n");
	return (nl < 0 ? text : text.slice(0, nl)).trim();
}

/** FNV-1a of path + parent line, mapped onto the colour wheel. Same input, same hue, every time. */
export function groupHue(path: string, parent: string): number {
	return parseInt(hashText(path + "\u0000" + parent), 36) % 360;
}

/**
 * A card's group, or null when it has no depth-1 child bullets (a lone bullet gets no outline).
 * Child bullets are the card's own nested list items one indent level down (Chuk.children).
 */
export function groupOf(c: Pick<Chuk, "path" | "text" | "children">): Group | null {
	if (!c.children) return null;
	const parent = parentLine(c.text);
	return { key: c.path + "\u0000" + parent, hue: groupHue(c.path, parent) };
}
