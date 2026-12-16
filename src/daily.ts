// Daily-note helpers for the "Add a thought" input. Pure: date formatting is injected
// (the plugin passes moment), so it is unit-testable.

export interface DailyOptions {
	folder?: string;
	format?: string;
	template?: string;
}

export const DEFAULT_DAILY_FORMAT = "YYYY-MM-DD";

/** Formats a date with a moment-style format string. */
export type FormatFn = (format: string) => string;

function cleanFolder(folder: string | undefined): string {
	return (folder ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** Vault path of today's daily note from the core Daily Notes settings. */
export function dailyNotePath(opts: DailyOptions | null | undefined, format: FormatFn): string {
	const fmt = (opts?.format ?? "").trim() || DEFAULT_DAILY_FORMAT;
	const name = format(fmt);
	const folder = cleanFolder(opts?.folder);
	const file = name.toLowerCase().endsWith(".md") ? name : name + ".md";
	return folder ? `${folder}/${file}` : file;
}

/** Template path (as configured, may lack .md), or null when none is set. */
export function templatePath(opts: DailyOptions | null | undefined): string | null {
	const t = cleanFolder(opts?.template);
	if (!t) return null;
	return t.toLowerCase().endsWith(".md") ? t : t + ".md";
}

/**
 * Fill the core daily-notes template variables: {{title}}, {{date}}, {{time}},
 * and {{date:FMT}} / {{time:FMT}}.
 */
export function fillTemplate(template: string, title: string, format: FormatFn, dateFormat: string): string {
	return template
		.replace(/{{\s*(date|time)\s*:\s*([^}]*?)\s*}}/gi, (_, __, f: string) => format(f))
		.replace(/{{\s*title\s*}}/gi, title)
		.replace(/{{\s*date\s*}}/gi, format(dateFormat || DEFAULT_DAILY_FORMAT))
		.replace(/{{\s*time\s*}}/gi, format("HH:mm"));
}

/** One bullet from what was typed: collapse to a single trimmed line, or null if empty. */
export function bulletText(input: string): string | null {
	const t = input.replace(/\r?\n+/g, " ").trim();
	return t ? t : null;
}

/**
 * Append "- text" as a new last line. Never rewrites existing content; only adds a newline
 * before the bullet when the note doesn't already end with one. Keeps the note's line endings.
 */
export function appendBullet(content: string, text: string): string {
	const nl = content.includes("\r\n") ? "\r\n" : "\n";
	const sep = content === "" || content.endsWith("\n") ? "" : nl;
	return content + sep + "- " + text + nl;
}
