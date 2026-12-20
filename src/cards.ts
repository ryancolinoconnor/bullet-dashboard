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
	/** True when the frontmatter has an `audio` key (voice-memo apps such as Murlivo write one). */
	audio: boolean;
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
	const fm: Frontmatter = { bodyStart: 0, tags: [], created: null, title: null, audio: false };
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
		} else if (key === "audio") {
			fm.audio = true;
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

// ---------------------------------------------------------------- voice memos

const AUDIO_EXT = "(?:ogg|oga|opus|m4a|mp3|wav|webm|flac|aac|3gp|amr)";
const AUDIO_LINK_RE = new RegExp(
	"^\\s*(?:[-*+]\\s+)?(?:" +
		// [Audio](file.ogg), [Audio](<file name.ogg>), ![](file.ogg)
		"!?\\[[^\\]]*\\]\\(\\s*<?[^)]*?\\." + AUDIO_EXT + "(?:[?#][^)>]*)?>?\\s*(?:\"[^\"]*\")?\\s*\\)" +
		// ![[file.ogg]], [[file.ogg|Audio]]
		"|!?\\[\\[[^\\]|]*\\." + AUDIO_EXT + "(?:[|#][^\\]]*)?\\]\\]" +
		// <audio src=...> ... </audio>
		"|<audio\\b[^>]*>(?:.*</audio>)?" +
		")\\s*$",
	"i",
);

/** A line that is only a link to, or embed of, an audio file (Murlivo's "Audio" line). */
export function isAudioLine(line: string): boolean {
	return AUDIO_LINK_RE.test(line);
}

/**
 * A voice-memo note: frontmatter has an `audio` key, or the body has an audio-only line.
 * Murlivo writes frontmatter, a "# First words…" title, an [Audio](….ogg) link, then the transcript.
 */
export function isVoiceMemo(lines: string[], fm: Frontmatter = parseFrontmatter(lines)): boolean {
	if (fm.audio) return true;
	for (let i = fm.bodyStart; i < lines.length; i++) if (isAudioLine(lines[i])) return true;
	return false;
}

function normWords(s: string): string {
	return s
		.toLowerCase()
		.replace(/(?:\.\.\.|…)\s*$/, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

/** The heading is just the first words of the text that follows it (a Murlivo-style auto title). */
export function isEchoTitle(heading: string, text: string): boolean {
	const h = normWords(heading);
	return h.length > 0 && normWords(text).startsWith(h);
}

/**
 * Voice-memo notes: one card per recording with just the spoken text. Headings and audio lines
 * are dropped and split recordings (a note holding several memos gets one card each); the
 * transcript's paragraphs stay together in one card. Date: frontmatter created, else heading
 * date, else file mtime.
 */
/** Drop blank lines (outside fenced code) so a transcript reads as one tight block. */
export function dropBlankLines(text: string): string {
	let inFence = false;
	let fenceChar = "";
	return text
		.split("\n")
		.filter((l) => {
			const f = l.match(FENCE_RE);
			if (inFence) {
				if (f && f[1][0] === fenceChar && l.trim() === f[1]) inFence = false;
				return true;
			}
			if (f) {
				inFence = true;
				fenceChar = f[1][0];
				return true;
			}
			return l.trim() !== "";
		})
		.join("\n");
}

export function parseVoiceMemo(content: string, path: string, mtime: number): Card[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const fm = parseFrontmatter(lines);
	const out: Card[] = [];
	const headingDates: (number | null)[] = [];
	let headingDateNow: number | null = null;
	let start = -1;
	let end = -1;
	let inFence = false;
	let fenceChar = "";
	let recordings = 0;

	const flush = () => {
		if (start < 0) return;
		const raw = lines.slice(start, end + 1).join("\n");
		const text = dropBlankLines(stripMarkers(raw)).trim();
		if (text) {
			const md = markerDate(raw);
			const [date, dateSource]: [number, DateSource] =
				md !== null
					? [md, "marker"]
					: headingDateNow !== null && recordings > 0
						? [headingDateNow, "heading"]
						: fm.created !== null
							? [fm.created, "frontmatter"]
							: headingDateNow !== null
								? [headingDateNow, "heading"]
								: [mtime, "mtime"];
			out.push(
				finish({
					path,
					line: start,
					endLine: end,
					rawLine: lines[start],
					text,
					tags: dedupeTags([...fm.tags, ...extractTags(text)]),
					task: null,
					date,
					dateSource,
					kind: "paragraph",
				}),
			);
			recordings++;
		}
		start = -1;
		end = -1;
	};

	for (let i = fm.bodyStart; i < lines.length; i++) {
		const l = lines[i];
		if (inFence) {
			const f = l.match(FENCE_RE);
			if (f && f[1][0] === fenceChar && l.trim() === f[1]) inFence = false;
			end = i;
			continue;
		}
		const f = l.match(FENCE_RE);
		if (f) {
			inFence = true;
			fenceChar = f[1][0];
			if (start < 0) start = i;
			end = i;
			continue;
		}
		const h = l.match(HEADING_RE);
		if (h) {
			flush();
			headingDates.length = h[1].length;
			headingDates[h[1].length - 1] = headingDate(h[2]);
			headingDateNow = null;
			for (let k = headingDates.length - 1; k >= 0; k--) {
				if (headingDates[k] != null) {
					headingDateNow = headingDates[k] as number;
					break;
				}
			}
			continue;
		}
		if (isAudioLine(l)) {
			// The audio link sits between a recording's title and its text: it ends the previous
			// recording only when text came after it.
			if (start >= 0) flush();
			continue;
		}
		if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(l)) {
			flush();
			continue;
		}
		if (l.trim() === "") continue;
		if (start < 0) start = i;
		end = i;
	}
	flush();
	return out;
}

// ---------------------------------------------------------------- file mode

/** The whole note is one card. Date: frontmatter created/date, else file ctime. */
export function parseFileCard(content: string, path: string, mtime: number, ctime: number): Card[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const fm = parseFrontmatter(lines);
	let start = fm.bodyStart;
	const memo = isVoiceMemo(lines, fm);
	// Voice memos: skip the leading blank, audio and auto-title lines so the card is just the text.
	const skippable = (i: number): boolean => {
		const l = lines[i];
		if (l.trim() === "") return true;
		if (!memo) return false;
		if (isAudioLine(l)) return true;
		const h = l.match(HEADING_RE);
		if (!h) return false;
		const rest = lines.slice(i + 1).filter((x) => x.trim() && !isAudioLine(x) && !HEADING_RE.test(x)).join(" ");
		return isEchoTitle(h[2], rest);
	};
	while (start < lines.length && skippable(start)) start++;
	const body = memo ? lines.slice(start).filter((l) => !isAudioLine(l)) : lines.slice(start);
	const stripped = stripMarkers(body.join("\n"));
	const text = (memo ? dropBlankLines(stripped) : stripped).trim();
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
	if (mode === "paragraphs") {
		const lines = content.replace(/\r\n?/g, "\n").split("\n");
		if (isVoiceMemo(lines)) return parseVoiceMemo(content, path, mtime);
		return parseParagraphs(content, path, mtime);
	}
	const cards = parseCards(content, path, mtime);
	// A voice memo is plain text with no bullets: show its transcript instead of nothing.
	if (!cards.length && isVoiceMemo(content.replace(/\r\n?/g, "\n").split("\n"))) return parseVoiceMemo(content, path, mtime);
	return cards;
}

export const MODE_KIND: Record<CardMode, CardKind> = { bullets: "bullet", paragraphs: "paragraph", file: "file" };
