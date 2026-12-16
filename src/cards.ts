// Card sources: how each note is cut into cards. Pure (no Obsidian/Node imports).

import {
	CardKind,
	Card,
	DateSource,
	extractTags,
	FENCE_RE,
	findDate,
	HEADING_RE,
	headingDate,
	inlineDate,
	markerDate,
	noteName,
	parseCards,
	stripMarkers,
	validYMD,
} from "./parser";

export type CardMode = "bullets" | "paragraphs" | "file";

export interface CardRule {
	/** Folder (or a single note path). "" = the whole vault. */
	folder: string;
	mode: CardMode;
	/** Badge text for cards from this rule. Empty = folder name (or note name for bullets/paragraphs at vault root). */
	label: string;
}

export const DEFAULT_RULES: CardRule[] = [{ folder: "", mode: "bullets", label: "" }];

export function normFolder(folder: string): string {
	return folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** The most specific rule for a path: exact note match, else the longest folder prefix. */
export function ruleFor(path: string, rules: CardRule[]): CardRule | null {
	let best: CardRule | null = null;
	let bestLen = -1;
	for (const r of rules) {
		const f = normFolder(r.folder);
		let len = -1;
		if (f === "") len = 0;
		else if (path === f || path === f + ".md") len = 100000 + f.length;
		else if (path.startsWith(f + "/")) len = f.length;
		if (len > bestLen) {
			best = r;
			bestLen = len;
		}
	}
	return best;
}

/** Badge text for a card from this rule. */
export function badgeFor(path: string, rule: CardRule): string {
	if (rule.label.trim()) return rule.label.trim();
	const f = normFolder(rule.folder);
	if (rule.mode === "file" && f) return f.slice(f.lastIndexOf("/") + 1).replace(/\.md$/i, "");
	return noteName(path);
}

// ---------------------------------------------------------------- frontmatter

export interface Frontmatter {
	/** Line index where the body starts (0 when there is no frontmatter). */
	bodyStart: number;
	tags: string[];
	/** Epoch ms from `created` (preferred) or `date`, or null. */
	created: number | null;
	title: string | null;
}

function unquote(v: string): string {
	v = v.trim();
	if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
	return v.trim();
}

/** Parse a date/time value: ISO with optional time and zone, else any date findDate understands. */
export function parseDateValue(v: string): number | null {
	v = unquote(v);
	const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?/);
	if (m) {
		if (validYMD(+m[1], +m[2], +m[3]) === null) return null;
		if (m[7]) {
			const t = Date.parse(
				`${m[1]}-${m[2]}-${m[3]}T${(m[4] ?? "0").padStart(2, "0")}:${m[5] ?? "00"}:${m[6] ?? "00"}${m[7].length === 5 ? m[7].slice(0, 3) + ":" + m[7].slice(3) : m[7]}`,
			);
			return isNaN(t) ? null : t;
		}
		return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)).getTime();
	}
	return findDate(v);
}

function splitTagValue(v: string): string[] {
	v = v.trim();
	if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1);
	return v
		.split(/[,\s]+/)
		.map((t) => unquote(t).replace(/^#/, ""))
		.filter(Boolean);
}

/** Minimal YAML frontmatter reader: tags/tag (inline, list, or block), created/date, title. */
export function parseFrontmatter(lines: string[]): Frontmatter {
	const fm: Frontmatter = { bodyStart: 0, tags: [], created: null, title: null };
	if (lines[0]?.trim() !== "---") return fm;
	let close = -1;
	for (let i = 1; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "---" || t === "...") {
			close = i;
			break;
		}
	}
	if (close < 0) return fm;
	fm.bodyStart = close + 1;
	let created: number | null = null;
	let date: number | null = null;
	for (let i = 1; i < close; i++) {
		const m = lines[i].match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
		if (!m) continue;
		const key = m[1].toLowerCase();
		const val = m[2];
		if (key === "tags" || key === "tag") {
			if (val.trim()) fm.tags.push(...splitTagValue(val));
			else {
				while (i + 1 < close && /^\s*-\s+/.test(lines[i + 1])) {
					i++;
					fm.tags.push(...splitTagValue(lines[i].replace(/^\s*-\s+/, "")));
				}
			}
		} else if ((key === "created" || key === "created_at" || key === "createdat") && created === null) {
			created = parseDateValue(val);
		} else if (key === "date" && date === null) {
			date = parseDateValue(val);
		} else if (key === "title" && val.trim()) {
			fm.title = unquote(val);
		}
	}
	fm.created = created ?? date;
	return fm;
}

function finish(
	partial: Omit<Card, "lower" | "tagsLower" | "source"> & { source?: string },
): Card {
	return {
		...partial,
		source: partial.source ?? noteName(partial.path),
		lower: ((partial.title ? partial.title + "\n" : "") + partial.text).toLowerCase(),
		tagsLower: partial.tags.map((t) => t.toLowerCase()),
	} as Card;
}

function dedupeTags(tags: string[]): string[] {
	const seen = new Set<string>();
	return tags.filter((t) => {
		const k = t.toLowerCase();
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

// ---------------------------------------------------------------- file mode

/** The whole note is one card. Date: frontmatter created/date, else file ctime. */
export function parseFileCard(content: string, path: string, mtime: number, ctime: number): Card[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const fm = parseFrontmatter(lines);
	let start = fm.bodyStart;
	while (start < lines.length && lines[start].trim() === "") start++;
	const text = stripMarkers(lines.slice(start).join("\n")).trim();
	if (!text && !fm.tags.length) return [];
	let date: number;
	let dateSource: DateSource;
	if (fm.created !== null) {
		date = fm.created;
		dateSource = "frontmatter";
	} else if (ctime > 0) {
		date = ctime;
		dateSource = "ctime";
	} else {
		date = mtime;
		dateSource = "mtime";
	}
	const title = fm.title ?? noteName(path);
	return [
		finish({
			path,
			line: start < lines.length ? start : 0,
			endLine: lines.length - 1,
			rawLine: lines[start] ?? "",
			text,
			tags: dedupeTags([...fm.tags, ...extractTags(text)]),
			task: null,
			date,
			dateSource,
			kind: "file",
			title: title || undefined,
		}),
	];
}

// ---------------------------------------------------------------- paragraph mode

/**
 * Each blank-line-separated block is a card. Headings are separators (and set the date like
 * in bullet mode); fenced code stays inside its block.
 */
export function parseParagraphs(content: string, path: string, mtime: number): Card[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const fm = parseFrontmatter(lines);
	const out: Card[] = [];
	const headingDates: (number | null)[] = [];
	const headingNow = (): number | null => {
		for (let k = headingDates.length - 1; k >= 0; k--) if (headingDates[k] != null) return headingDates[k] as number;
		return null;
	};
	let blockStart = -1;
	let inFence = false;
	let fenceChar = "";

	const flush = (end: number) => {
		if (blockStart < 0) return;
		const raw = lines.slice(blockStart, end + 1).join("\n");
		const text = stripMarkers(raw).trim();
		if (text) {
			const md = markerDate(raw);
			const hd = md === null ? headingNow() : null;
			const id = md === null && hd === null ? inlineDate(text) : null;
			const [date, dateSource]: [number, DateSource] =
				md !== null ? [md, "marker"] : hd !== null ? [hd, "heading"] : id !== null ? [id, "inline"] : [mtime, "mtime"];
			out.push(
				finish({
					path,
					line: blockStart,
					endLine: end,
					rawLine: lines[blockStart],
					text,
					tags: extractTags(text),
					task: null,
					date,
					dateSource,
					kind: "paragraph",
				}),
			);
		}
		blockStart = -1;
	};

	for (let i = fm.bodyStart; i < lines.length; i++) {
		const l = lines[i];
		if (inFence) {
			const f = l.match(FENCE_RE);
			if (f && f[1][0] === fenceChar && l.trim() === f[1]) inFence = false;
			continue;
		}
		const f = l.match(FENCE_RE);
		if (f) {
			inFence = true;
			fenceChar = f[1][0];
			if (blockStart < 0) blockStart = i;
			continue;
		}
		const h = l.match(HEADING_RE);
		if (h) {
			flush(i - 1);
			const level = h[1].length;
			headingDates.length = level;
			headingDates[level - 1] = headingDate(h[2]);
			continue;
		}
		if (l.trim() === "") {
			flush(i - 1);
			continue;
		}
		if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(l)) {
			flush(i - 1);
			continue;
		}
		if (blockStart < 0) blockStart = i;
	}
	flush(lines.length - 1);
	return out;
}

// ---------------------------------------------------------------- dispatch

export function parseByMode(
	mode: CardMode,
	content: string,
	path: string,
	mtime: number,
	ctime: number,
): Card[] {
	if (mode === "file") return parseFileCard(content, path, mtime, ctime);
	if (mode === "paragraphs") return parseParagraphs(content, path, mtime);
	return parseCards(content, path, mtime);
}

export const MODE_KIND: Record<CardMode, CardKind> = { bullets: "bullet", paragraphs: "paragraph", file: "file" };
