// What to do when Obsidian finishes loading the workspace. Pure, so it is unit-testable.

export type StartupLocation = "tab" | "sidebar";

export interface RestoredLeaf<L> {
	leaf: L;
	/** True when the leaf sits in the left or right sidebar. */
	inSidebar: boolean;
}

export type StartupAction<L> =
	| { kind: "none" }
	/** A dashboard Obsidian already restored from the saved workspace: show it, never open a second. */
	| { kind: "reveal"; leaf: L }
	/** No dashboard anywhere yet: open one in the chosen place. */
	| { kind: "open"; where: StartupLocation };

export function startupAction<L>(enabled: boolean, where: StartupLocation, restored: RestoredLeaf<L>[]): StartupAction<L> {
	if (!enabled) return { kind: "none" };
	if (restored.length) {
		// Prefer one already in the chosen place; any restored dashboard beats opening another.
		const match = restored.find((r) => r.inSidebar === (where === "sidebar")) ?? restored[0];
		return { kind: "reveal", leaf: match.leaf };
	}
	return { kind: "open", where };
}

export function cleanLocation(v: unknown): StartupLocation {
	return v === "sidebar" ? "sidebar" : "tab";
}
