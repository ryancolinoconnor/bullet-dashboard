// Pure parsing helpers for Card. No Obsidian or Node imports so it runs
// anywhere (desktop, mobile, unit tests).

export type DateSource = "marker" | "heading" | "inline" | "frontmatter" | "ctime" | "mtime";
export type CardKind = "bullet" | "paragraph" | "file";

/**
 * Optional timestamp marker on a bullet (wins over other dates): <!-- bd:2026-12-16T13:45 -->
 * LEGACY_MARKER is a compatibility alias: the plugin's old name, which older versions wrote into
 * notes as the marker prefix. Keep accepting it so dates already saved in notes still work.
 */
export const LEGACY_MARKER = "chuk";
const MARKER_RE = new RegExp(`[ \\t]*<!--\\s*(?:bd|${LEGACY_MARKER}):(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})\\s*-->`);
const MARKER_RE_G = new RegExp(MARKER_RE.source, "g");

/** Local epoch ms of the first date marker in the text, or null. */
export function markerDate(text: string): number | null {
	const m = text.match(MARKER_RE);
	if (!m) return null;
	const [y, mo, d, h, mi] = m.slice(1).map(Number);
	if (validYMD(y, mo, d) === null || h > 23 || mi > 59) return null;
	return new Date(y, mo - 1, d, h, mi).getTime();
}

/** Remove date markers so cards don't show them. */
export function stripMarkers(text: string): string {
	return text.replace(MARKER_RE_G, "");
}

export interface Card {
	/** Vault path of the source file. */
	path: string;
	/** 0-based line of the top-level bullet. */
	line: number;
	/** 0-based last line (inclusive) that belongs to this card. */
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
	/** Lowercased text and tags, precomputed so filtering 30k+ cards per keystroke stays instant. */
	lower: string;
	tagsLower: string[];
	/** How this card was cut from its note. */
	kind: CardKind;
	/** Badge text (rule label, or note name); set by the plugin from the card-source rules. */
	source: string;
	/** Note title for whole-note cards. */
	title?: string;
	/** Last time this card's content was seen changing (epoch ms); file mtime when never seen. */
	edited?: number;
	/**
	 * Set when this card is a depth-1 child of a top-level bullet. That parent bullet is not a card
	 * itself: it is the group (header + outline) its child cards are shown in.
	 */
	group?: CardGroup;
}

/** The top-level bullet a child card belongs to. Shared (same object) by all its child cards. */
export interface CardGroup {
	/** Unique within the vault: path + parent line number. */
	key: string;
	/** 0-based line of the parent bullet. */
	line: number;
	/** The parent's raw line, exactly as in the file. */
	rawLine: string;
	/** Header markdown: the parent's own text (first line plus any prose before its first child). */
	label: string;
	/** Lowercased label, so a query that matches the parent shows the whole group. */
	lower: string;
	/** The parent's own tags; child cards inherit them (already merged into their tags). */
	tags: string[];
	task: { checked: boolean; status: string } | null;
}

export type SortMode = "date" | "edited";
export type TaskView = "open" | "done" | "any";

export const LIST_RE = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const TASK_RE = /^\[(.)\][ \t]+/;
export const HEADING_RE = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
export const FENCE_RE = /^[ \t]*(`{3,}|~{3,})/;

const MONTHS: Record<string, number> = {
	jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
	jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export function validYMD(y: number, m: number, d: number): number | null {
	if (m < 1 || m > 12 || d < 1 || d > 31) return null;
	const dt = new Date(y, m - 1, d);
	if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
	return dt.getTime();
}

/** Find a date anywhere in a string: 2026-12-16, 2026/12/16, Dec 16 2026, 16 December 2026. */
/** Note name without folders or extension. */
export function noteName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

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

/** Bullets one indent level under the parent: unindented list items in its dedented children. */
export function countChildBullets(children: string[]): number {
	let n = 0;
	let fence = "";
	for (const l of children) {
		const f = l.match(FENCE_RE);
		if (fence) {
			if (f && f[1][0] === fence) fence = "";
			continue;
		}
		if (f) {
			fence = f[1][0];
			continue;
		}
		if (indentWidth(l) === 0 && LIST_RE.test(l)) n++;
	}
	return n;
}

/**
 * Split a parent's dedented child lines into its own header lines and one segment per bullet
 * one indent level down. A segment runs from its bullet to the line before the next one (deeper
 * bullets, indented prose and code belong to it). Returns [] segments when there are no child bullets.
 */
export function splitChildren(children: string[]): { header: number; segments: [number, number][] } {
	const starts: number[] = [];
	let fence = "";
	children.forEach((l, k) => {
		const f = l.match(FENCE_RE);
		if (fence) {
			if (f && f[1][0] === fence) fence = "";
			return;
		}
		if (f) {
			fence = f[1][0];
			return;
		}
		if (indentWidth(l) === 0 && LIST_RE.test(l)) starts.push(k);
	});
	const segments: [number, number][] = starts.map((s, n) => {
		let e = n + 1 < starts.length ? starts[n + 1] - 1 : children.length - 1;
		while (e > s && children[e].trim() === "") e--;
		return [s, e];
	});
	return { header: starts.length ? starts[0] : children.length, segments };
}

function takeTask(first: string): { task: { checked: boolean; status: string }; len: number } | null {
	const tm = first.match(TASK_RE);
	return tm ? { task: { status: tm[1], checked: tm[1] !== " " }, len: tm[0].length } : null;
}

/**
 * One bullet card. Date: its own <!-- bd: --> marker, else the parent's marker, else the nearest
 * date heading, else an inline date in it, else one in the parent, else the note's mtime.
 */
function makeBullet(
	path: string,
	line: number,
	end: number,
	rawLine: string,
	first: string,
	children: string[],
	task: Card["task"],
	headingDate: number | null,
	mtime: number,
	parent?: { marker: number | null; inline: number | null },
): Card {
	const rawText = [first, ...children].join("\n");
	const text = stripMarkers(rawText);
	let date: number;
	let dateSource: DateSource;
	const md = markerDate(rawText) ?? parent?.marker ?? null;
	const id = md === null && headingDate === null ? inlineDate(text) ?? parent?.inline ?? null : null;
	if (md !== null) {
		date = md;
		dateSource = "marker";
	} else if (headingDate !== null) {
		date = headingDate;
		dateSource = "heading";
	} else if (id !== null) {
		date = id;
		dateSource = "inline";
	} else {
		date = mtime;
		dateSource = "mtime";
	}
	const tags = extractTags(text);
	return {
		path,
		line,
		endLine: end,
		rawLine,
		text,
		tags,
		lower: text.toLowerCase(),
		tagsLower: tags.map((t) => t.toLowerCase()),
		kind: "bullet",
		source: noteName(path),
		task,
		date,
		dateSource,
	};
}

/**
 * Parse every top-level list item in a markdown file into a card.
 * Nested bullets, indented lines and lazy continuation lines belong to their parent.
 */
export function parseCards(content: string, path: string, mtime: number): Card[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	const cards: Card[] = [];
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
		const task = takeTask(first);
		if (task) first = first.slice(task.len);
		const children = dedent(lines.slice(start + 1, end + 1));
		// Trim trailing blank child lines.
		while (children.length && children[children.length - 1].trim() === "") children.pop();
		const hd = currentHeadingDate();
		const { header, segments } = splitChildren(children);

		if (!segments.length) {
			const card = makeBullet(path, start, end, line, first, children, task?.task ?? null, hd, mtime);
			// Empty bullets ("-" or "- [ ]" with nothing after) are not cards.
			if (card.text.trim()) cards.push(card);
		} else {
			// A top-level bullet with bullets one level down is a group: each child is its own card.
			const headLines = children.slice(0, header);
			while (headLines.length && headLines[headLines.length - 1].trim() === "") headLines.pop();
			const rawHead = [first, ...headLines].join("\n");
			const label = stripMarkers(rawHead).trim();
			const gTags = extractTags(label);
			const group: CardGroup = {
				key: path + "\u0000" + start,
				line: start,
				rawLine: line,
				label,
				lower: label.toLowerCase(),
				tags: gTags,
				task: task?.task ?? null,
			};
			const parentMarker = markerDate(rawHead);
			const parentInline = inlineDate(label);
			for (const [a, b] of segments) {
				const abs = start + 1 + a;
				const cl = lines[abs];
				const clm = cl.trimStart().match(LIST_RE);
				let cfirst = cl.trimStart().slice(clm ? clm[0].length : 0);
				const ct = takeTask(cfirst);
				if (ct) cfirst = cfirst.slice(ct.len);
				const sub = dedent(children.slice(a + 1, b + 1));
				const card = makeBullet(path, abs, start + 1 + b, cl, cfirst, sub, ct?.task ?? null, hd, mtime, {
					marker: parentMarker,
					inline: parentInline,
				});
				if (!card.text.trim()) continue;
				// Inherit the parent's tags (own tags first).
				const seen = new Set(card.tags.map((t) => t.toLowerCase()));
				for (const t of gTags) if (!seen.has(t.toLowerCase())) card.tags.push(t);
				card.tagsLower = card.tags.map((t) => t.toLowerCase());
				card.group = group;
				cards.push(card);
			}
		}
		i = end + 1;
	}
	return cards;
}

/**
 * Newest first by date. Ties within a file: quick-add (marker) cards are prepended,
 * so the earlier line is newer; other bullets are usually appended, so the later line is newer.
 */
export function sortCards(cards: Card[], by: SortMode = "date"): Card[] {
	return [...cards].sort((a, b) => {
		if (by === "edited") {
			const ea = a.edited ?? 0;
			const eb = b.edited ?? 0;
			if (eb !== ea) return eb - ea;
		}
		if (b.date !== a.date) return b.date - a.date;
		if (a.path !== b.path) return a.path < b.path ? -1 : 1;
		if (a.dateSource === "marker" && b.dateSource === "marker") return a.line - b.line;
		return b.line - a.line;
	});
}

export interface Filter {
	query: string;
	/** Tags selected with the chips (AND). */
	tags: string[];
	/** Tasks-only view: open, done or any task. Omitted/null = all cards. */
	tasks?: TaskView | null;
	/** Excluded folders (from normExcluded). Hidden unless a path: term points into them. */
	excluded?: string[];
}

/** Clean an excluded-folder list: one per entry, slashes trimmed, lowercased, deduped, no empties. */
export function normExcluded(folders: string[] | string): string[] {
	const list = typeof folders === "string" ? folders.split(/[\n,]/) : folders;
	const out: string[] = [];
	for (const f of list) {
		const n = String(f ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
		if (n && !out.includes(n)) out.push(n);
	}
	return out;
}

/**
 * The excluded entry a note lives under, or null. Folder-boundary aware, so "voice" never matches
 * "voice-notes". An entry with a "/" is a vault-relative path prefix ("Archive/Old"); an entry
 * without one is a folder name matched at any depth ("agent-kb" hides "Brain/agent-kb/x.md").
 */
export function excludedBy(path: string, excluded: string[]): string | null {
	const p = path.toLowerCase();
	for (const f of excluded) {
		if (p.startsWith(f + "/")) return f;
		if (!f.includes("/") && p.includes("/" + f + "/")) return f;
	}
	return null;
}

/** Does a path: term point at (or into, or is a prefix of) this excluded folder? */
function reveals(term: string, folder: string): boolean {
	const t = term.replace(/\/+$/g, "");
	if (!t) return false;
	if (folder.startsWith(t) || t.startsWith(folder + "/") || t === folder) return true;
	// A bare folder name lives at any depth: path:brain/agent-kb or path:brain/agent-kb/sub reveal it.
	return !folder.includes("/") && t.split("/").slice(1).includes(folder);
}

/** Cards outside every excluded folder (the base feed, before any search). */
export function withoutExcluded(cards: Card[], excluded: string[]): Card[] {
	if (!excluded.length) return cards;
	const memo = new Map<string, boolean>();
	return cards.filter((c) => {
		let hide = memo.get(c.path);
		if (hide === undefined) memo.set(c.path, (hide = excludedBy(c.path, excluded) !== null));
		return !hide;
	});
}

export type IsFlag = "task" | "done" | "open";

export interface Term {
	kind: "word" | "tag" | "path" | "file" | "is" | "source";
	value: string;
	negate: boolean;
}

/** Split a query into terms, honouring "quoted phrases" and key:"quoted values". */
export function parseQuery(query: string): Term[] {
	const terms: Term[] = [];
	const re = /(-?)(?:([a-z]+):)?(?:"([^"]*)"?|(\S+))/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(query))) {
		const negate = m[1] === "-";
		const key = (m[2] ?? "").toLowerCase();
		let value = (m[3] ?? m[4] ?? "").toLowerCase();
		if (!value && !key) continue;
		let kind: Term["kind"] = "word";
		if (key === "path" || key === "folder") kind = "path";
		else if (key === "file") kind = "file";
		else if (key === "source" || key === "src") kind = "source";
		else if (key === "tag") kind = "tag";
		else if (key === "is" && (value === "task" || value === "done" || value === "open")) kind = "is";
		else if (key) value = key + ":" + value; // unknown key: search it literally
		if (kind === "word" && value.startsWith("#") && value.length > 1 && m[3] === undefined) {
			kind = "tag";
			value = value.slice(1);
		}
		if (kind === "tag") value = value.replace(/^#/, "").replace(/\/+$/, "");
		if (kind === "path") value = value.replace(/^\/+/, "");
		if (!value) continue;
		terms.push({ kind, value, negate });
	}
	return terms;
}

function hasTag(c: Card, tag: string): boolean {
	// A nested tag (#a/b) also satisfies its parent (#a).
	for (const h of c.tagsLower) if (h === tag || h.startsWith(tag + "/")) return true;
	return false;
}

function baseName(path: string): string {
	const slash = path.lastIndexOf("/");
	return path.slice(slash + 1).replace(/\.md$/i, "").toLowerCase();
}

function matchTerm(c: Card, t: Term): boolean {
	switch (t.kind) {
		case "word":
			// A child card also matches on its parent's text, so a hit on the parent shows the group.
			return c.lower.includes(t.value) || (!!c.group && c.group.lower.includes(t.value));
		case "tag":
			return hasTag(c, t.value);
		case "path":
			return c.path.toLowerCase().includes(t.value);
		case "file":
			return baseName(c.path).includes(t.value);
		case "source":
			return c.source.toLowerCase().includes(t.value);
		case "is":
			if (t.value === "task") return c.task !== null;
			if (t.value === "done") return !!c.task?.checked;
			return !!c.task && !c.task.checked;
	}
}

/**
 * Case-insensitive; every term must match (AND). Supports words, "phrases", #tag / tag:x,
 * path:folder, file:name, source:badge, is:task / is:done / is:open, and -term to exclude.
 */
export function filterCards(cards: Card[], filter: Filter): Card[] {
	const terms = parseQuery(filter.query);
	for (const t of filter.tags) terms.push({ kind: "tag", value: t.toLowerCase(), negate: false });
	if (filter.tasks) terms.push({ kind: "is", value: filter.tasks === "any" ? "task" : filter.tasks, negate: false });
	const excluded = filter.excluded ?? [];
	// Excluded folders an explicit path: term asks for stay visible; the rest are hidden.
	const pathTerms = terms.filter((t) => t.kind === "path" && !t.negate).map((t) => t.value);
	const hidden = excluded.filter((f) => !pathTerms.some((t) => reveals(t, f)));
	if (!terms.length && !hidden.length) return cards;
	const memo = new Map<string, boolean>();
	const out: Card[] = [];
	outer: for (const c of cards) {
		if (hidden.length) {
			let hide = memo.get(c.path);
			if (hide === undefined) memo.set(c.path, (hide = excludedBy(c.path, hidden) !== null));
			if (hide) continue;
		}
		for (const t of terms) if (matchTerm(c, t) === t.negate) continue outer;
		out.push(c);
	}
	return out;
}

/** Toggle the checkbox on a task line. Returns null if the line is not a task. */
export function toggleTaskLine(line: string): string | null {
	const m = line.match(/^(\s*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[(.)\]/);
	if (!m) return null;
	const next = m[2] === " " ? "x" : " ";
	return m[1] + "[" + next + "]" + line.slice(m[0].length);
}
