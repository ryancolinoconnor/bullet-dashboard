import { describe, expect, it } from "vitest";
import { cleanLocation, startupAction } from "../src/startup";

describe("open on startup", () => {
	it("does nothing when the setting is off, even with a restored dashboard", () => {
		expect(startupAction(false, "tab", [])).toEqual({ kind: "none" });
		expect(startupAction(false, "sidebar", [{ leaf: "a", inSidebar: true }])).toEqual({ kind: "none" });
	});

	it("reuses a dashboard Obsidian restored, preferring the chosen location", () => {
		const tab = { leaf: "tab-leaf", inSidebar: false };
		const side = { leaf: "side-leaf", inSidebar: true };
		expect(startupAction(true, "tab", [side, tab])).toEqual({ kind: "reveal", leaf: "tab-leaf" });
		expect(startupAction(true, "sidebar", [tab, side])).toEqual({ kind: "reveal", leaf: "side-leaf" });
		// Restored somewhere else: still reuse it rather than open a second one.
		expect(startupAction(true, "sidebar", [tab])).toEqual({ kind: "reveal", leaf: "tab-leaf" });
	});

	it("opens one in the chosen location when none was restored", () => {
		expect(startupAction(true, "tab", [])).toEqual({ kind: "open", where: "tab" });
		expect(startupAction(true, "sidebar", [])).toEqual({ kind: "open", where: "sidebar" });
	});

	it("defaults the location to a main tab", () => {
		expect(cleanLocation(undefined)).toBe("tab");
		expect(cleanLocation("junk")).toBe("tab");
		expect(cleanLocation("sidebar")).toBe("sidebar");
	});
});
