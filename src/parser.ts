// Pure parsing helpers for Chuk. No Obsidian or Node imports so it runs
// anywhere (desktop, mobile, unit tests).

export type DateSource = "marker" | "heading" | "inline" | "mtime";

/** Quick-add timestamp marker: <!-- chuk:2026-12-16T13:45 --> */
const MARKER_RE = /[ \t]*<!--\s*chuk:(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})\s*-->/;
const MARKER_RE_G = new RegExp(MARKER_RE.source, "g");

/** Local epoch ms of the first chuk marker in the text, or null. */
export function markerDate(text: string): number | null {
	const m = text.match(MARKER_RE);
	if (!m) return null;
	const [y, mo, d, h, mi] = m.slice(1).map(Number);
	if (validYMD(y, mo, d) === null || h > 23 || mi > 59) return null;
	return new Date(y, mo - 1, d, h, mi).getTime();
}

/** Remove chuk markers so cards don't show them. */
export function stripMarkers(text: string): string {
	return text.replace(MARKER_RE_G, "");
}

/** Format a local time as the marker comment. */
export function marker(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `<!-- chuk:${ymd(d)}T${p(d.getHours())}:${p(d.getMinutes())} -->`;
}

export interface Chuk {
	/** Vault path of the source file. */
	path: string;
	/** 0-based line of the top-level bullet. */
	line: number;
	/** 0-based last line (inclusive) that belongs to this chuk. */
	endLine: number;
	/** The raw first line, exactly as in the file (used to re-find it on edit). */
	rawLine: string;
	/** Markdown body: first line without list marker / checkbox, children dedented. */
	text: string;
	/** Tags without the leading '#', lowercased for matching but de-duplicated. */
	tags: string[];
	/** null when the bullet is not a task. */
	task: { checked: boolean; status: string } | null;
	/** Epoch ms (local midnight for parsed dates, mtime otherwise). */
	date: number;
	dateSource: DateSource;
}

const LIST_RE = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const TASK_RE = /^\[(.)\][ \t]+/;
const HEADING_RE = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})/;

const MONTHS: Record<string, number> = {
	jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
	jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function validYMD(y: number, m: number, d: number): number | null {
	if (m < 1 || m > 12 || d < 1 || d > 31) return null;
	const dt = new Date(y, m - 1, d);
	if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
	return dt.getTime();
}

/** Find a date anywhere in a string: 2026-12-16, 2026/12/16, Dec 16 2026, 16 December 2026. */
export function findDate(s: string): number | null {
	let m = s.match(/(?:^|\D)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
	if (m) {
		const t = validYMD(+m[1], +m[2], +m[3]);
		if (t !== null) return t;
	}
	m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
	if (m) {
		const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
		if (mon !== undefined) {
			const t = validYMD(+m[3], mon + 1, +m[2]);
			if (t !== null) return t;
		}
	}
	m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
	if (m) {
		const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
		if (mon !== undefined) {
			const t = validYMD(+m[3], mon + 1, +m[1]);
			if (t !== null) return t;
		}
	}
	return null;
}

/** A heading "parses as a date" when its text is essentially just a date. */
export function headingDate(text: string): number | null {
	const t = findDate(text);
	if (t === null) return null;
	// Strip the date-ish parts and wiki-link brackets; if little prose is left it's a date heading.
	const rest = text
		.replace(/\[\[|\]\]/g, "")
		.replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/, "")
		.replace(/\b\d{1,4}(st|nd|rd|th)?\b/g, "")
		.replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/gi, "")
		.replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi, "")
		.replace(/[\s,.\-–—/()|:]+/g, "");
	return rest.length <= 3 ? t : null;
}

/** Inline date in a bullet: prefer the 📅 marker, else the first YYYY-MM-DD. */
export function inlineDate(text: string): number | null {
	const cal = text.match(/📅\s*(\d{4}-\d{2}-\d{2})/u);
	if (cal) {
		const [y, m, d] = cal[1].split("-").map(Number);
		const t = validYMD(y, m, d);
		if (t !== null) return t;
	}
	const iso = text.match(/(?:^|[^\d#/])(\d{4})-(\d{2})-(\d{2})(?!\d)/);
	if (iso) return validYMD(+iso[1], +iso[2], +iso[3]);
	return null;
}

/** Extract #tags (Obsidian rules: letters/digits/_-/, not purely numeric). Skips code. */
export function extractTags(markdown: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	let inFence = false;
	let fenceChar = "";
	for (const line of markdown.split("\n")) {
		const f = line.match(FENCE_RE);
		if (f) {
			if (!inFence) {
				inFence = true;
				fenceChar = f[1][0];
				continue;
			} else if (f[1][0] === fenceChar) {
				inFence = false;
				continue;
			}
		}
		if (inFence) continue;
		const noCode = line.replace(/(`+)[\s\S]*?\1/g, " ").replace(/\]\([^)]*\)/g, "]");
		const re = /(?:^|[\s,;:!?([{"'])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;
		let m: RegExpExecArray | null;
		while ((m = re.exec(noCode))) {
			const tag = m[1].replace(/\/+$/, "");
			if (!tag) continue;
			const key = tag.toLowerCase();
			if (!seen.has(key)) {
				seen.add(key);
				out.push(tag);
			}
		}
	}
	return out;
}

function indentWidth(line: string): number {
	let w = 0;
	for (const ch of line) {
		if (ch === " ") w += 1;
		else if (ch === "\t") w += 4;
		else break;
	}
	return w;
}

function dedent(lines: string[]): string[] {
	let min = Infinity;
	for (const l of lines) if (l.trim()) min = Math.min(min, indentWidth(l));
	if (!isFinite(min) || min === 0) return lines;
	return lines.map((l) => {
		let w = 0;
		let i = 0;
		while (i < l.length && w < min) {
			w += l[i] === "\t" ? 4 : 1;
			i++;
		}
		return l.slice(i);
	});
}

function isBlockStart(line: string): boolean {
	return (
		LIST_RE.test(line) ||
		HEADING_RE.test(line) ||
		FENCE_RE.test(line) ||
		/^(>|\||---+\s*$|\*\*\*+\s*$|___+\s*$|<)/.test(line)
	);
}

/**
 * Parse every top-level list item in a markdown file into a chuk.
 * Nested bullets, indented lines and lazy continuation lines belong to their parent.
 */
export function parseChuks(content: string, path: string, mtime: number): Chuk[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const chuks: Chuk[] = [];
	let i = 0;

	// Skip YAML frontmatter.
	if (lines[0] === "---") {
		const end = lines.indexOf("---", 1);
		const endDots = lines.indexOf("...", 1);
		const close = [end, endDots].filter((x) => x > 0).sort((a, b) => a - b)[0];
		if (close !== undefined) i = close + 1;
	}

	// Heading stack: headingDates[level-1] = parsed date or null.
	const headingDates: (number | null)[] = [];
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;

	const currentHeadingDate = (): number | null => {
		// Nearest heading first, then its ancestors.
		for (let k = headingDates.length - 1; k >= 0; k--) {
			const d = headingDates[k];
			if (d !== undefined && d !== null) return d;
		}
		return null;
	};

	while (i < lines.length) {
		const line = lines[i];

		if (inFence) {
			const f = line.match(FENCE_RE);
			if (f && f[1][0] === fenceChar && f[1].length >= fenceLen && line.trim() === f[1]) inFence = false;
			i++;
			continue;
		}
		const f = line.match(FENCE_RE);
		if (f && indentWidth(line) < 4) {
			inFence = true;
			fenceChar = f[1][0];
			fenceLen = f[1].length;
			i++;
			continue;
		}

		const h = line.match(HEADING_RE);
		if (h) {
			const level = h[1].length;
			headingDates.length = level; // drop deeper headings
			headingDates[level - 1] = headingDate(h[2]);
			for (let k = 0; k < level - 1; k++) if (headingDates[k] === undefined) headingDates[k] = null;
			i++;
			continue;
		}

		const lm = line.match(LIST_RE);
		if (!lm) {
			i++;
			continue;
		}

		// Top-level list item.
		const start = i;
		let end = i;
		let j = i + 1;
		let childFence = false;
		let childFenceChar = "";
		while (j < lines.length) {
			const l = lines[j];
			if (childFence) {
				end = j;
				const cf = l.match(FENCE_RE);
				if (cf && cf[1][0] === childFenceChar) childFence = false;
				j++;
				continue;
			}
			if (l.trim() === "") {
				// Blank line: keep going only if the next non-blank line is indented.
				let k = j + 1;
				while (k < lines.length && lines[k].trim() === "") k++;
				if (k < lines.length && indentWidth(lines[k]) > 0) {
					j = k;
					continue;
				}
				break;
			}
			if (indentWidth(l) > 0) {
				const cf = l.match(FENCE_RE);
				if (cf) {
					childFence = true;
					childFenceChar = cf[1][0];
				}
				end = j;
				j++;
				continue;
			}
			// Lazy continuation: unindented prose directly after the item.
			if (!isBlockStart(l) && j === end + 1) {
				end = j;
				j++;
				continue;
			}
			break;
		}

		let first = line.slice(lm[0].length);
		let task: Chuk["task"] = null;
		const tm = first.match(TASK_RE);
		if (tm) {
			task = { status: tm[1], checked: tm[1] !== " " };
			first = first.slice(tm[0].length);
		}
		const children = dedent(lines.slice(start + 1, end + 1));
		// Trim trailing blank child lines.
		while (children.length && children[children.length - 1].trim() === "") children.pop();
		const rawText = [first, ...children].join("\n");
		const md = markerDate(rawText);
		const text = stripMarkers(rawText);

		let date: number;
		let dateSource: DateSource;
		const hd = md === null ? currentHeadingDate() : null;
		const id = md === null && hd === null ? inlineDate(text) : null;
		if (md !== null) {
			date = md;
			dateSource = "marker";
		} else if (hd !== null) {
			date = hd;
			dateSource = "heading";
		} else if (id !== null) {
			date = id;
			dateSource = "inline";
		} else {
			date = mtime;
			dateSource = "mtime";
		}

		chuks.push({
			path,
			line: start,
			endLine: end,
			rawLine: line,
			text,
			tags: extractTags(text),
			task,
			date,
			dateSource,
		});
		i = end + 1;
	}
	return chuks;
}

/**
 * Newest first by date. Ties within a file: quick-add (marker) chuks are prepended,
 * so the earlier line is newer; other bullets are usually appended, so the later line is newer.
 */
export function sortChuks(chuks: Chuk[]): Chuk[] {
	return [...chuks].sort((a, b) => {
		if (b.date !== a.date) return b.date - a.date;
		if (a.path !== b.path) return a.path < b.path ? -1 : 1;
		if (a.dateSource === "marker" && b.dateSource === "marker") return a.line - b.line;
		return b.line - a.line;
	});
}

export interface Filter {
	query: string;
	tags: string[];
}

export function filterChuks(chuks: Chuk[], filter: Filter): Chuk[] {
	const q = filter.query.trim().toLowerCase();
	const words = q ? q.split(/\s+/) : [];
	const want = filter.tags.map((t) => t.toLowerCase());
	return chuks.filter((c) => {
		if (want.length) {
			const have = c.tags.map((t) => t.toLowerCase());
			// AND across selected tags; a nested tag (#a/b) also satisfies its parent (#a).
			for (const w of want) {
				if (!have.some((h) => h === w || h.startsWith(w + "/"))) return false;
			}
		}
		if (words.length) {
			const hay = c.text.toLowerCase();
			for (const w of words) if (!hay.includes(w)) return false;
		}
		return true;
	});
}

/** Toggle the checkbox on a task line. Returns null if the line is not a task. */
export function toggleTaskLine(line: string): string | null {
	const m = line.match(/^(\s*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[(.)\]/);
	if (!m) return null;
	const next = m[2] === " " ? "x" : " ";
	return m[1] + "[" + next + "]" + line.slice(m[0].length);
}

/** Format a local date as YYYY-MM-DD. */
export function ymd(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Turn free text into a bullet: "- first line" plus indented continuation lines. */
export function toBullet(text: string): string {
	const lines = text.replace(/\r\n?/g, "\n").trim().split("\n");
	const first = lines[0].replace(/^([-*+]|\d{1,9}[.)])[ \t]+/, "");
	return ["- " + first, ...lines.slice(1).map((l) => (l.trim() ? "  " + l : ""))].join("\n");
}

/**
 * Insert `- text <!-- chuk:... -->` as the first top-level list item of the file
 * (flat list, newest first). Never writes headings. If the file has no list yet,
 * the bullet goes at the end of the file.
 */
export function prependChuk(content: string, text: string, stamp: string): string {
	const bulletLines = toBullet(text).split("\n");
	bulletLines[0] = bulletLines[0].replace(/\s+$/, "") + " " + stamp;
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	let i = 0;
	if (lines[0] === "---") {
		const close = lines.indexOf("---", 1);
		if (close > 0) i = close + 1;
	}
	let inFence = false;
	for (; i < lines.length; i++) {
		const l = lines[i];
		if (FENCE_RE.test(l)) {
			inFence = !inFence;
			continue;
		}
		if (!inFence && LIST_RE.test(l)) {
			return [...lines.slice(0, i), ...bulletLines, ...lines.slice(i)].join("\n");
		}
	}
	const body = content.replace(/\s+$/, "");
	return (body.length ? body + "\n\n" : "") + bulletLines.join("\n") + "\n";
}
