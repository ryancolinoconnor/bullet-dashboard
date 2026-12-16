import { describe, expect, it } from "vitest";
import { appendBullet, bulletText, dailyNotePath, fillTemplate, templatePath } from "../src/daily";
import { parseCards } from "../src/parser";

// Tiny stand-in for moment().format for a fixed day (2026-12-16 09:05).
const fmt = (f: string) =>
	f.replace(/YYYY/g, "2026").replace(/MM/g, "12").replace(/DD/g, "16").replace(/dddd/g, "Wednesday").replace(/HH/g, "09").replace(/mm/g, "05");

describe("daily note path", () => {
	it("defaults to YYYY-MM-DD at the vault root", () => {
		expect(dailyNotePath(undefined, fmt)).toBe("2026-12-16.md");
		expect(dailyNotePath({ folder: "", format: "" }, fmt)).toBe("2026-12-16.md");
	});
	it("uses folder and format, trimming slashes; formats may contain folders", () => {
		expect(dailyNotePath({ folder: "/Daily/", format: "YYYY-MM-DD dddd" }, fmt)).toBe("Daily/2026-12-16 Wednesday.md");
		expect(dailyNotePath({ folder: "Journal", format: "YYYY/MM/YYYY-MM-DD" }, fmt)).toBe("Journal/2026/12/2026-12-16.md");
	});
	it("template path gets .md, empty means none", () => {
		expect(templatePath({ template: "Templates/Daily" })).toBe("Templates/Daily.md");
		expect(templatePath({ template: "Templates/Daily.md" })).toBe("Templates/Daily.md");
		expect(templatePath({ template: " " })).toBeNull();
		expect(templatePath(undefined)).toBeNull();
	});
	it("fills template variables", () => {
		expect(fillTemplate("# {{title}}\n{{date}} {{time}} {{date:dddd}}", "2026-12-16", fmt, "YYYY-MM-DD")).toBe(
			"# 2026-12-16\n2026-12-16 09:05 Wednesday",
		);
	});
});

describe("appendBullet", () => {
	it("adds a newline only when needed", () => {
		expect(appendBullet("", "hi")).toBe("- hi\n");
		expect(appendBullet("# Day\n", "hi")).toBe("# Day\n- hi\n");
		expect(appendBullet("# Day", "hi")).toBe("# Day\n- hi\n");
		expect(appendBullet("- a\n\n", "hi")).toBe("- a\n\n- hi\n");
	});
	it("keeps CRLF and never changes existing text", () => {
		expect(appendBullet("a\r\nb", "hi")).toBe("a\r\nb\r\n- hi\r\n");
		const before = "---\ntags: [x]\n---\n- old";
		expect(appendBullet(before, "new").startsWith(before)).toBe(true);
	});
	it("the appended bullet is its own card, last in the note", () => {
		const cards = parseCards(appendBullet("- old\n  child", "new thought"), "d.md", 0);
		expect(cards.map((c) => c.text)).toEqual(["old\nchild", "new thought"]);
	});
	it("bulletText trims and flattens, rejects empty", () => {
		expect(bulletText("  a\nb  ")).toBe("a b");
		expect(bulletText("   ")).toBeNull();
	});
});
