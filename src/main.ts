import {
	App,
	Component,
	debounce,
	ItemView,
	MarkdownRenderer,
	MarkdownView,
	moment,
	normalizePath,
	Notice,
	Plugin,
	PluginSettingTab,
	setIcon,
	Setting,
	TFile,
	TFolder,
	WorkspaceLeaf,
} from "obsidian";
import { CardIndex } from "./cardIndex";
import { badgeFor, CardMode, CardRule, DEFAULT_RULES, normFolder, parseByMode, ruleFor } from "./cards";
import { appendBullet, bulletText, DailyOptions, dailyNotePath, fillTemplate, templatePath } from "./daily";
import { CardSizes, MIN_SIZE_EM } from "./cardSizes";
import { cardKey, EditStamps } from "./editStamps";
import { buildFeed, FeedItem, feedCardCount } from "./groups";
import { groupOutline } from "./outline";
import { packMasonry } from "./masonry";
import { cleanLocation, startupAction, StartupLocation } from "./startup";
import { clampLines, DEFAULT_MAX_LINES, MAX_MAX_LINES, MIN_MAX_LINES, PREVIEW_CHARS, previewChars } from "./cardLines";
import { Card, CardGroup, filterCards, normExcluded, SortMode, TaskView, toggleTaskLine, withoutExcluded } from "./parser";


export const VIEW_TYPE_BD = "bullet-dashboard-feed";

type SourceMode = "note" | "folder" | "vault";

interface BulletDashboardSettings {
	source: SourceMode;
	notePath: string;
	folderPath: string;
	/** Folders hidden from the feed and search (reachable with path:). One per entry. */
	excludedFolders: string[];
	pageSize: number;
	currentNoteOnly: boolean;
	compact: boolean;
	/** Compact cards: how many lines a card shows before it's clipped (3-30). */
	maxLines: number;
	/** Show a top-level bullet as a hash-coloured outline (with its text as a header) around its child cards. */
	groupOutlines: boolean;
	/** Open the dashboard by itself when Obsidian starts. */
	openOnStartup: boolean;
	startupLocation: StartupLocation;
	/** Card sources: how notes under each folder become cards. Most specific folder wins. */
	rules: CardRule[];
	/** "all" cards, or only "tasks" (filtered by taskFilter). */
	view: "all" | "tasks";
	taskFilter: TaskView;
	/** Newest by card date, or by last edit. */
	sort: SortMode;
}

const DEFAULT_SETTINGS: BulletDashboardSettings = {
	source: "vault",
	notePath: "Inbox.md",
	folderPath: "",
	excludedFolders: [],
	pageSize: 100,
	currentNoteOnly: false,
	compact: true,
	maxLines: DEFAULT_MAX_LINES,
	groupOutlines: true,
	openOnStartup: false,
	startupLocation: "tab",
	rules: DEFAULT_RULES,
	view: "all",
	taskFilter: "open",
	sort: "date",
};

/** How long to wait after the last stamp change before writing data.json. */
const STAMP_SAVE_MS = 3000;

const BULLETS_RULE: CardRule = { folder: "", mode: "bullets", label: "" };

/**
 * Read-only view of existing bullets. The only write the plugin ever makes is
 * toggling a task checkbox on the source line.
 */
export default class BulletDashboardPlugin extends Plugin {
	settings: BulletDashboardSettings = DEFAULT_SETTINGS;
	index!: CardIndex<TFile>;
	/** Last markdown file open in the main area (for "current note only"). */
	activePath: string | null = null;
	private refreshSoon = debounce(() => this.refreshViews(), 300, true);
	stamps!: EditStamps;
	/** Write stamps at most every few seconds while you type (no timer reset, so it always lands). */
	private saveStampsSoon = debounce(() => void this.persist(), STAMP_SAVE_MS, false);
	/** Per-card heights from dragging a card's grip. */
	sizes!: CardSizes;
	saveSizesSoon = debounce(() => void this.persist(), 1000, true);

	async onload() {
		await this.loadSettings();

		this.index = new CardIndex<TFile>({
			list: () => this.sourceFiles(),
			include: (f) => this.inSource(f),
			mayHaveCards: (f) => {
				// Whole-note and paragraph sources are always read; bullet sources need list items.
				if (this.ruleFor(f.path).mode !== "bullets") return true;
				const meta = this.app.metadataCache.getFileCache(f);
				// No metadata yet: read it to be safe. Otherwise skip files with no list items at all.
				if (!meta) return true;
				if (meta.listItems?.length) return true;
				// Voice memos (Murlivo): no bullets, but their transcript becomes a card.
				if (meta.frontmatter && "audio" in meta.frontmatter) return true;
				const audio = /\.(?:ogg|oga|opus|m4a|mp3|wav|webm|flac|aac|3gp|amr)$/i;
				return [...(meta.links ?? []), ...(meta.embeds ?? [])].some((l) => audio.test(l.link.split(/[|#]/)[0]));
			},
			read: (f) => this.app.vault.cachedRead(f),
			parse: (content, f) => {
				const rule = this.ruleFor(f.path);
				const cards = parseByMode(rule.mode, content, f.path, f.stat.mtime, f.stat.ctime);
				const badge = badgeFor(f.path, rule);
				for (const c of cards) c.source = badge;
				return cards;
			},
		}, this.stamps);

		this.registerView(VIEW_TYPE_BD, (leaf) => new BulletDashboardView(leaf, this));
		this.app.workspace.onLayoutReady(() => void this.openOnStartup());
		this.addRibbonIcon("sticky-note", "Open Bullet Dashboard", () => this.activateView("sidebar"));
		this.addCommand({ id: "open-feed", name: "Open feed in sidebar", callback: () => this.activateView("sidebar") });
		this.addCommand({ id: "open-feed-tab", name: "Open feed in new tab", callback: () => this.activateView("tab") });
		// Shown as "Bullet Dashboard: Search"; bind a hotkey in Settings > Hotkeys.
		this.addCommand({ id: "search", name: "Focus search", callback: () => this.activateView("existing", "search") });
		this.addCommand({ id: "focus-add", name: "Focus add", callback: () => this.activateView("existing", "add") });
		this.addCommand({
			id: "toggle-current-note",
			name: "Toggle current note only",
			callback: () => this.setCurrentNoteOnly(!this.settings.currentNoteOnly),
		});
		this.addCommand({ id: "show-tasks", name: "Show tasks", callback: () => void this.showTasks() });
		this.addCommand({ id: "show-all", name: "Show all cards", callback: () => void this.setView({ view: "all" }, true) });
		this.addCommand({
			id: "toggle-sort",
			name: "Toggle sort (newest date / last edited)",
			callback: () => void this.setView({ sort: this.settings.sort === "date" ? "edited" : "date" }, true),
		});
		this.addSettingTab(new BulletDashboardSettingTab(this.app, this));

		this.activePath = this.app.workspace.getActiveFile()?.path ?? null;

		// metadataCache "changed" fires after the cache (and listItems) is up to date for that file.
		this.registerEvent(
			this.app.metadataCache.on("changed", async (file) => {
				if (file.extension !== "md") return;
				const isActive = this.settings.currentNoteOnly && file.path === this.activePath;
				if (!this.index.built) {
					if (isActive) this.refreshSoon();
					return;
				}
				const changed = await this.index.update(file);
				if (this.stamps.dirty) this.saveStampsSoon();
				if (changed && this.sizes.has(file.path)) {
					// Drop sizes of cards whose content is gone (edited or deleted bullets).
					this.sizes.prune(file.path, (await this.index.forFile(file)).map(cardKey));
					if (this.sizes.dirty) this.saveSizesSoon();
				}
				if (changed || isActive) this.refreshSoon();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				this.stamps.remove(f.path);
				this.sizes.remove(f.path);
				if (this.stamps.dirty || this.sizes.dirty) this.saveStampsSoon();
				if (this.index.remove(f.path) || f.path === this.activePath) this.refreshSoon();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", async (f, oldPath) => {
				this.stamps.rename(oldPath, f.path);
				this.sizes.rename(oldPath, f.path);
				if (this.stamps.dirty || this.sizes.dirty) this.saveStampsSoon();
				let changed = this.index.remove(oldPath);
				if (oldPath === this.activePath) this.activePath = f.path;
				// A rename is not an edit: don't stamp its bullets "now".
				if (f instanceof TFile && this.index.built) changed = (await this.index.update(f, false)) || changed;
				if (changed) this.refreshSoon();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (!file || file.path === this.activePath) return;
				this.activePath = file.path;
				if (this.settings.currentNoteOnly) this.refreshSoon();
			}),
		);
	}

	onunload() {
		if (this.stamps?.dirty || this.sizes?.dirty) void this.persist();
		this.index?.clear();
	}

	/** data.json = settings plus the per-bullet edit stamps and card sizes. */
	async persist() {
		this.stamps.dirty = false;
		this.sizes.dirty = false;
		await this.saveData({ ...this.settings, editStamps: this.stamps.toJSON(), cardSizes: this.sizes.toJSON() });
	}

	async loadSettings() {
		const data = ((await this.loadData()) ?? {}) as Partial<BulletDashboardSettings> & { editStamps?: unknown; cardSizes?: unknown };
		const { editStamps, cardSizes, ...restAll } = data;
		// Old comma-separated "exclude" string becomes the excluded-folders list.
		const { exclude: oldExclude, ...rest } = restAll as typeof restAll & { exclude?: unknown };
		this.stamps = new EditStamps(editStamps);
		this.sizes = new CardSizes(cardSizes);
		this.settings = Object.assign({}, DEFAULT_SETTINGS, rest);
		if (this.settings.view !== "tasks") this.settings.view = "all";
		if (!["open", "done", "any"].includes(this.settings.taskFilter)) this.settings.taskFilter = "open";
		if (this.settings.sort !== "edited") this.settings.sort = "date";
		this.settings.maxLines = clampLines(this.settings.maxLines);
		this.settings.groupOutlines = this.settings.groupOutlines !== false;
		this.settings.openOnStartup = this.settings.openOnStartup === true;
		this.settings.startupLocation = cleanLocation(this.settings.startupLocation);
		const ex = Array.isArray(this.settings.excludedFolders) ? this.settings.excludedFolders.map(String) : [];
		if (typeof oldExclude === "string") ex.push(...oldExclude.split(","));
		this.settings.excludedFolders = ex.map((f) => f.trim()).filter(Boolean);
		const rules = Array.isArray(this.settings.rules) ? this.settings.rules : DEFAULT_RULES;
		this.settings.rules = rules
			.filter((r) => r && typeof r.folder === "string")
			.map((r) => ({
				folder: r.folder,
				mode: (["bullets", "paragraphs", "file"].includes(r.mode) ? r.mode : "bullets") as CardMode,
				label: typeof r.label === "string" ? r.label : "",
			}));
	}

	/** The card-source rule for a path. Notes no rule covers fall back to bullets (used by "current note only"). */
	ruleFor(path: string): CardRule {
		return ruleFor(path, this.settings.rules) ?? BULLETS_RULE;
	}

	/** Is any rule covering this path? Notes outside every rule are left out of the feed. */
	private covered(path: string): boolean {
		return ruleFor(path, this.settings.rules) !== null;
	}

	private reindexSoon = debounce(() => {
		this.index.clear();
		this.refreshViews();
	}, 800, true);

	async saveSettings(reindex = true) {
		await this.persist();
		if (reindex) this.reindexSoon();
		else this.refreshViews();
	}

	async setCurrentNoteOnly(on: boolean) {
		this.settings.currentNoteOnly = on;
		await this.saveSettings(false);
	}

	/** Change view/sort/task filter and redraw (no reindex). reveal: also open the feed. */
	async setView(patch: Partial<Pick<BulletDashboardSettings, "view" | "taskFilter" | "sort">>, reveal = false) {
		Object.assign(this.settings, patch);
		await this.saveSettings(false);
		if (reveal) await this.activateView("existing", "none");
	}

	async showTasks() {
		await this.setView({ view: "tasks" }, true);
	}

	notePath(): string {
		let p = normalizePath(this.settings.notePath.trim() || "Inbox.md");
		if (!p.toLowerCase().endsWith(".md")) p += ".md";
		return p;
	}

	/** Normalized excluded folders (cached until the setting changes). */
	private exCache: { src: string; list: string[] } = { src: "", list: [] };
	excluded(): string[] {
		const src = this.settings.excludedFolders.join("\n");
		if (src !== this.exCache.src) this.exCache = { src, list: normExcluded(this.settings.excludedFolders) };
		return this.exCache.list;
	}

	inSource(file: TFile): boolean {
		if (file.extension !== "md") return false;
		const s = this.settings;
		if (s.source === "note") return file.path === this.notePath();
		// Excluded folders are still indexed (so path: can reach them); the feed hides them.
		if (!this.covered(file.path)) return false;
		if (s.source === "folder") {
			const folder = normalizePath(s.folderPath.trim());
			if (!folder || folder === "/") return true;
			return file.path.startsWith(folder + "/");
		}
		return true;
	}

	sourceFiles(): TFile[] {
		if (this.settings.source === "note") {
			const f = this.app.vault.getAbstractFileByPath(this.notePath());
			return f instanceof TFile ? [f] : [];
		}
		return this.app.vault.getMarkdownFiles().filter((f) => this.inSource(f));
	}

	/** What the feed should show right now. */
	async feed(): Promise<{ cards: Card[]; empty: string }> {
		if (this.settings.currentNoteOnly) {
			const f = this.activePath ? this.app.vault.getAbstractFileByPath(this.activePath) : null;
			if (!(f instanceof TFile) || f.extension !== "md") return { cards: [], empty: "Open a note to see its cards." };
			return { cards: await this.index.forFile(f, this.settings.sort), empty: "No cards in this note." };
		}
		if (this.settings.source === "note" && !this.sourceFiles().length) {
			return { cards: [], empty: `${this.notePath()} not found. Change the source in Bullet Dashboard settings.` };
		}
		await this.index.build();
		return { cards: this.index.all(this.settings.sort), empty: "No cards found. Check the card sources in Bullet Dashboard settings." };
	}

	async toggleTask(card: Pick<Card, "path" | "line" | "rawLine">): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) return;
		let ok = false;
		await this.app.vault.process(file, (data) => {
			const nl = data.includes("\r\n") ? "\r\n" : "\n";
			const lines = data.split(nl);
			let idx = lines[card.line] === card.rawLine ? card.line : -1;
			if (idx === -1) {
				// File shifted since we parsed: find the closest identical line.
				let best = Infinity;
				lines.forEach((l, i) => {
					if (l === card.rawLine && Math.abs(i - card.line) < best) {
						best = Math.abs(i - card.line);
						idx = i;
					}
				});
			}
			if (idx === -1) return data;
			const next = toggleTaskLine(lines[idx]);
			if (next === null) return data;
			lines[idx] = next;
			ok = true;
			return lines.join(nl);
		});
		if (!ok) {
			new Notice("Bullet Dashboard: couldn't find that task line any more. Refreshing.");
			this.refreshViews();
		}
	}

	async openCard(card: Pick<Card, "path" | "line">, newLeaf: boolean) {
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) return;
		const leaf = this.app.workspace.getLeaf(newLeaf ? "tab" : false);
		await leaf.openFile(file, { eState: { line: card.line } });
		const view = leaf.view;
		if (view instanceof MarkdownView) {
			const pos = { line: card.line, ch: 0 };
			view.editor.setCursor(pos);
			view.editor.scrollIntoView({ from: pos, to: pos }, true);
		}
	}

	/** Cards just added from the input float to the top of the feed for a while. */
	recentAdds: { path: string; text: string; at: number }[] = [];

	private dailyOptions(): DailyOptions {
		// Core Daily Notes plugin settings (not part of the public API).
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const opts = (this.app as any).internalPlugins?.getPluginById?.("daily-notes")?.instance?.options;
		return opts && typeof opts === "object" ? opts : {};
	}

	private async ensureFolder(path: string) {
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (!dir) return;
		let cur = "";
		for (const part of dir.split("/")) {
			cur = cur ? cur + "/" + part : part;
			const f = this.app.vault.getAbstractFileByPath(cur);
			if (f instanceof TFolder) continue;
			if (f) throw new Error(`${cur} is a file, not a folder`);
			try {
				await this.app.vault.createFolder(cur);
			} catch (e) {
				if (!(this.app.vault.getAbstractFileByPath(cur) instanceof TFolder)) throw e;
			}
		}
	}

	/** Today's daily note, created (from the template, if set) when missing. */
	async todayNote(): Promise<TFile> {
		const opts = this.dailyOptions();
		const now = moment();
		const path = normalizePath(dailyNotePath(opts, (f) => now.format(f)));
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) return existing;
		if (existing) throw new Error(`${path} is a folder`);
		let body = "";
		const tp = templatePath(opts);
		if (tp) {
			const t = this.app.vault.getAbstractFileByPath(normalizePath(tp));
			if (t instanceof TFile) {
				const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
				body = fillTemplate(await this.app.vault.read(t), title, (f) => now.format(f), opts.format?.trim() || "YYYY-MM-DD");
			} else {
				new Notice(`Bullet Dashboard: daily note template ${tp} not found; creating an empty note.`);
			}
		}
		await this.ensureFolder(path);
		try {
			return await this.app.vault.create(path, body);
		} catch (e) {
			// Someone (sync, Daily Notes) created it a moment ago: use theirs, never overwrite.
			const f = this.app.vault.getAbstractFileByPath(path);
			if (f instanceof TFile) return f;
			throw e;
		}
	}

	/** Append "- text" to the end of today's daily note. Returns false if nothing was added. */
	async addToDaily(input: string): Promise<boolean> {
		const text = bulletText(input);
		if (!text) return false;
		try {
			const file = await this.todayNote();
			await this.app.vault.process(file, (data) => appendBullet(data, text));
			this.recentAdds = this.recentAdds.filter((r) => Date.now() - r.at < 10 * 60_000);
			this.recentAdds.push({ path: file.path, text, at: Date.now() });
			if (this.index.built) {
				await this.index.update(file);
				if (this.stamps.dirty) this.saveStampsSoon();
			}
			this.refreshViews();
			return true;
		} catch (err) {
			console.error("Bullet Dashboard: couldn't add to daily note", err);
			new Notice("Bullet Dashboard: couldn't add to today's daily note (see console).");
			return false;
		}
	}

	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BD)) {
			const v = leaf.view;
			if (v instanceof BulletDashboardView) void v.reload();
		}
	}

	/**
	 * Show the feed and focus its search box (or the add box, or nothing).
	 * "existing": reuse an open feed (sidebar or tab), else open in the sidebar.
	 */
	/** Startup: show a restored dashboard, or open one; never a second copy, never replace the open note. */
	async openOnStartup() {
		const { workspace } = this.app;
		const restored = workspace.getLeavesOfType(VIEW_TYPE_BD).map((leaf) => ({
			leaf,
			inSidebar: leaf.getRoot() === workspace.rightSplit || leaf.getRoot() === workspace.leftSplit,
		}));
		const act = startupAction(this.settings.openOnStartup, this.settings.startupLocation, restored);
		if (act.kind === "none") return;
		if (act.kind === "open") {
			// "tab" opens a new tab next to the current note (getLeaf("tab")), so nothing is replaced.
			await this.activateView(act.where === "sidebar" ? "sidebar" : "tab", "none");
			return;
		}
		await workspace.revealLeaf(act.leaf);
		if (act.leaf.getRoot() === workspace.rootSplit) workspace.setActiveLeaf(act.leaf, { focus: true });
	}

	async activateView(where: "sidebar" | "tab" | "existing", focus: "search" | "add" | "none" = "search") {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		if (where === "tab") {
			leaf = workspace.getLeaf("tab");
		} else {
			const open = workspace.getLeavesOfType(VIEW_TYPE_BD);
			leaf =
				where === "existing"
					? open[0] ?? null
					: open.find((l) => l.getRoot() === workspace.rightSplit || l.getRoot() === workspace.leftSplit) ?? null;
			if (!leaf) leaf = workspace.getRightLeaf(false);
		}
		if (!leaf) return;
		if (leaf.view.getViewType() !== VIEW_TYPE_BD) {
			await leaf.setViewState({ type: VIEW_TYPE_BD, active: true });
		}
		await workspace.revealLeaf(leaf);
		workspace.setActiveLeaf(leaf, { focus: true });
		const v = leaf.view;
		if (v instanceof BulletDashboardView) {
			if (focus === "search") v.focusSearch();
			else if (focus === "add") v.focusAdd();
		}
	}
}

function shortDate(ms: number): string {
	const m = moment(ms);
	const now = moment();
	if (m.isSame(now, "day")) return "today";
	if (m.isSame(now.clone().subtract(1, "day"), "day")) return "yesterday";
	if (m.isSame(now, "year")) return m.format("MMM D");
	return m.format("MMM D, YYYY");
}

/** First ~chars characters, cut at a word or line break, with any open code fence closed. */
export function preview(text: string, chars = PREVIEW_CHARS): string {
	let cut = text.slice(0, chars);
	const ws = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"));
	if (ws > chars * 0.6) cut = cut.slice(0, ws);
	cut = cut.trimEnd() + " …";
	if ((cut.match(/^[ \t]*(```|~~~)/gm) ?? []).length % 2 === 1) cut += "\n```";
	return cut;
}

function quoteToken(v: string): string {
	return /\s/.test(v) ? `"${v}"` : v;
}

function addToken(query: string, token: string): string {
	if (query.toLowerCase().includes(token.toLowerCase())) return query;
	return (query.trim() + " " + token).trim();
}

class BulletDashboardView extends ItemView {
	private plugin: BulletDashboardPlugin;
	private cards: Card[] = [];
	/** cards minus excluded folders: what the feed shows with no path: search. */
	private base: Card[] = [];
	private baseKey = "";
	private baseSrc: Card[] | null = null;
	private emptyText = "";
	private query = "";
	private selected: string[] = [];
	private shown = 0;
	private tagBarEl!: HTMLElement;
	private listEl!: HTMLElement;
	private scopeBtn!: HTMLElement;
	private controlsEl!: HTMLElement;
	private renderScope: Component | null = null;
	private loading = false;
	private pending = false;
	private lastMode = "";
	private searchEl!: HTMLInputElement;
	private addEl!: HTMLInputElement;
	private countEl!: HTMLElement;
	private frame = 0;
	private renderGen = 0;

	constructor(leaf: WorkspaceLeaf, plugin: BulletDashboardPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_BD;
	}
	getDisplayText() {
		return "Bullet Dashboard";
	}
	getIcon() {
		return "sticky-note";
	}

	async onOpen() {
		const root = this.contentEl;
		root.empty();
		root.addClass("bd-view");

		const top = root.createDiv({ cls: "bd-top" });
		const row = top.createDiv({ cls: "bd-toprow" });

		const search = row.createDiv({ cls: "bd-search" });
		const sIcon = search.createSpan({ cls: "bd-search-icon" });
		setIcon(sIcon, "search");
		const sInput = search.createEl("input", {
			type: "search",
			cls: "bd-search-input",
			attr: { placeholder: "Search  #tag  source:  path:  is:open", "aria-label": "Search cards", spellcheck: "false" },
		});
		this.searchEl = sInput;
		this.countEl = search.createSpan({ cls: "bd-count" });
		// Filter on every keystroke; coalesce to one render per animation frame.
		sInput.addEventListener("input", () => {
			this.query = sInput.value;
			this.shown = 0;
			if (this.frame) cancelAnimationFrame(this.frame);
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.renderList();
			});
		});
		sInput.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && sInput.value) {
				e.preventDefault();
				e.stopPropagation();
				sInput.value = "";
				this.query = "";
				this.shown = 0;
				this.renderList();
			}
		});

		this.scopeBtn = row.createEl("button", { cls: "bd-scope-btn" });
		setIcon(this.scopeBtn, "file-text");
		this.scopeBtn.addEventListener("click", () => {
			void this.plugin.setCurrentNoteOnly(!this.plugin.settings.currentNoteOnly);
		});
		this.updateScopeBtn();

		// Second cursor: type a thought, Enter appends it to today's daily note.
		const add = top.createDiv({ cls: "bd-add" });
		setIcon(add.createSpan({ cls: "bd-add-icon" }), "plus");
		const aInput = add.createEl("input", {
			type: "text",
			cls: "bd-add-input",
			attr: { placeholder: "Add a thought…", "aria-label": "Add a bullet to today's daily note", enterkeyhint: "send" },
		});
		this.addEl = aInput;
		let adding = false;
		aInput.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && aInput.value) {
				e.preventDefault();
				e.stopPropagation();
				aInput.value = "";
				return;
			}
			if (e.key !== "Enter" || e.isComposing || adding) return;
			e.preventDefault();
			const value = aInput.value;
			if (!bulletText(value)) return;
			adding = true;
			add.addClass("is-busy");
			aInput.value = ""; // clear at once; restored if the write fails
			void this.plugin.addToDaily(value).then((ok) => {
				adding = false;
				add.removeClass("is-busy");
				if (!ok && !aInput.value) aInput.value = value;
				aInput.focus();
			});
		});

		this.controlsEl = top.createDiv({ cls: "bd-controls" });
		this.renderControls();

		this.tagBarEl = top.createDiv({ cls: "bd-tagbar" });
		this.listEl = root.createDiv({ cls: "bd-list" });

		// Internal links inside rendered cards.
		this.registerDomEvent(
			this.listEl,
			"click",
			(e) => {
				const a = (e.target as HTMLElement).closest("a.internal-link") as HTMLAnchorElement | null;
				if (!a) return;
				e.preventDefault();
				e.stopPropagation();
				const href = a.getAttribute("data-href") ?? a.getAttribute("href") ?? "";
				const card = a.closest(".bd-card, .bd-group-tag") as HTMLElement | null;
				const src = card?.dataset.path ?? "";
				void this.app.workspace.openLinkText(href, src, e.ctrlKey || e.metaKey);
			},
			{ capture: true },
		);

		await this.reload();
		if (this.app.workspace.getActiveViewOfType(BulletDashboardView) === this) this.focusSearch();
	}

	focusAdd() {
		if (!this.addEl) return;
		window.setTimeout(() => this.addEl.focus(), 0);
	}

	focusSearch() {
		if (!this.searchEl) return;
		window.setTimeout(() => {
			this.searchEl.focus();
			this.searchEl.select();
		}, 0);
	}

	async onClose() {
		if (this.frame) cancelAnimationFrame(this.frame);
		this.outlineRO?.disconnect();
		this.outlineRO = null;
		if (this.outlineFrame) cancelAnimationFrame(this.outlineFrame);
		this.renderScope?.unload();
		this.renderScope = null;
	}

	private updateScopeBtn() {
		const on = this.plugin.settings.currentNoteOnly;
		this.scopeBtn.toggleClass("is-active", on);
		this.scopeBtn.setAttr("aria-pressed", String(on));
		this.scopeBtn.setAttr("aria-label", on ? "Showing current note only (click for all)" : "Show current note only");
	}

	/** One row of small toggles: All / Tasks, (Open / Done / Any), and the sort pill. */
	private renderControls() {
		const el = this.controlsEl;
		if (!el) return;
		el.empty();
		const s = this.plugin.settings;
		const seg = <T extends string>(cls: string, label: string, opts: [T, string][], value: T, set: (v: T) => void) => {
			const g = el.createDiv({ cls: "bd-seg " + cls, attr: { role: "group", "aria-label": label } });
			for (const [v, text] of opts) {
				const b = g.createEl("button", { cls: "bd-seg-btn" + (v === value ? " is-active" : ""), text });
				b.setAttr("aria-pressed", String(v === value));
				b.addEventListener("click", () => {
					if (v !== value) set(v);
				});
			}
		};
		seg("bd-seg-view", "Show", [["all", "All"], ["tasks", "Tasks"]], s.view, (v) => {
			this.shown = 0;
			void this.plugin.setView({ view: v });
		});
		if (s.view === "tasks") {
			seg("bd-seg-sub", "Task status", [["open", "Open"], ["done", "Done"], ["any", "Any"]], s.taskFilter, (v) => {
				this.shown = 0;
				void this.plugin.setView({ taskFilter: v });
			});
		}
		el.createDiv({ cls: "bd-spacer" });
		const edited = s.sort === "edited";
		const sort = el.createEl("button", {
			cls: "bd-sort" + (edited ? " is-active" : ""),
			attr: { "aria-label": edited ? "Sorted by last edited (click for newest date)" : "Sorted by newest date (click for last edited)" },
		});
		setIcon(sort.createSpan({ cls: "bd-sort-icon" }), edited ? "history" : "calendar");
		sort.createSpan({ text: edited ? "Edited" : "Newest" });
		sort.addEventListener("click", () => {
			this.shown = 0;
			void this.plugin.setView({ sort: edited ? "date" : "edited" });
		});
	}

	async reload() {
		if (!this.listEl) return;
		this.renderControls();
		if (this.loading) {
			this.pending = true;
			return;
		}
		this.loading = true;
		this.updateScopeBtn();
		const mode = this.plugin.settings.currentNoteOnly ? "note:" + this.plugin.activePath : "all";
		if (mode !== this.lastMode) this.shown = 0;
		this.lastMode = mode;
		if (!this.plugin.index.built && !this.plugin.settings.currentNoteOnly && !this.cards.length) {
			this.listEl.empty();
			this.listEl.createDiv({ cls: "bd-empty", text: "Gathering cards…" });
		}
		try {
			const { cards, empty } = await this.plugin.feed();
			this.cards = cards;
			this.emptyText = empty;
		} catch (err) {
			console.error("Bullet Dashboard: failed to load", err);
			new Notice("Bullet Dashboard: failed to load cards (see console).");
		} finally {
			this.loading = false;
		}
		this.renderTags();
		this.renderList();
		if (this.pending) {
			this.pending = false;
			void this.reload();
		}
	}

	private setQuery(q: string) {
		this.query = q;
		this.searchEl.value = q;
		this.shown = 0;
		this.renderList();
	}

	private toggleTag(tag: string) {
		const i = this.selected.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
		if (i >= 0) this.selected.splice(i, 1);
		else this.selected.push(tag);
		this.shown = 0;
		this.renderTags();
		this.renderList();
	}

	private baseCards(): Card[] {
		const ex = this.plugin.excluded();
		const key = ex.join("\n");
		if (this.baseKey !== key || this.baseSrc !== this.cards) {
			this.base = withoutExcluded(this.cards, ex);
			this.baseKey = key;
			this.baseSrc = this.cards;
		}
		return this.base;
	}

	private renderTags() {
		const bar = this.tagBarEl;
		bar.empty();
		const counts = new Map<string, { tag: string; n: number }>();
		for (const c of this.baseCards()) {
			for (const t of c.tags) {
				const k = t.toLowerCase();
				const e = counts.get(k);
				if (e) e.n++;
				else counts.set(k, { tag: t, n: 1 });
			}
		}
		const sel = new Set(this.selected.map((t) => t.toLowerCase()));
		// Keep selected tags even if they disappeared, so the user can clear them.
		for (const t of this.selected) if (!counts.has(t.toLowerCase())) counts.set(t.toLowerCase(), { tag: t, n: 0 });
		const tags = [...counts.values()].sort((a, b) => {
			const sa = sel.has(a.tag.toLowerCase()) ? 1 : 0;
			const sb = sel.has(b.tag.toLowerCase()) ? 1 : 0;
			return sb - sa || b.n - a.n || a.tag.localeCompare(b.tag);
		});
		bar.toggleClass("is-empty", tags.length === 0);
		if (this.selected.length) {
			const clear = bar.createEl("button", { cls: "bd-chip bd-chip-clear", attr: { "aria-label": "Clear tag filter" } });
			setIcon(clear, "x");
			clear.addEventListener("click", () => {
				this.selected = [];
				this.shown = 0;
				this.renderTags();
				this.renderList();
			});
		}
		for (const { tag, n } of tags.slice(0, 60)) {
			const chip = bar.createEl("button", {
				cls: "bd-chip" + (sel.has(tag.toLowerCase()) ? " is-active" : ""),
				text: "#" + tag,
			});
			chip.createSpan({ cls: "bd-chip-count", text: String(n) });
			chip.addEventListener("click", () => this.toggleTag(tag));
		}
	}

	/** Move cards just added from the input to the top (newest add first). */
	private floatRecent(items: Card[]): Card[] {
		const recent = this.plugin.recentAdds;
		if (!recent.length) return items;
		const rank = new Map<string, number>();
		recent.forEach((r, i) => rank.set(r.path + "\u0000" + r.text, i));
		const top: [number, Card][] = [];
		const rest: Card[] = [];
		for (const c of items) {
			const r = rank.get(c.path + "\u0000" + c.text);
			if (r !== undefined) top.push([r, c]);
			else rest.push(c);
		}
		if (!top.length) return items;
		top.sort((a, b) => b[0] - a[0]);
		return [...top.map((t) => t[1]), ...rest];
	}

	private renderList() {
		if (this.renderScope) this.removeChild(this.renderScope);
		this.renderScope = this.addChild(new Component());
		const scope = this.renderScope;
		const gen = ++this.renderGen;

		const list = this.listEl;
		list.empty();
		this.resetOutlines(list);
		list.toggleClass("is-compact", this.plugin.settings.compact);
		// The clip height (and so the fade and is-clipped check) follows the Card max lines setting.
		list.style.setProperty("--bd-max-lines", String(clampLines(this.plugin.settings.maxLines)));
		const s = this.plugin.settings;
		const tasks = s.view === "tasks" ? s.taskFilter : null;
		const excluded = this.plugin.excluded();
		const items = this.floatRecent(filterCards(this.cards, { query: this.query, tags: this.selected, tasks, excluded }));
		const total = this.baseCards().length;
		const filtered = !!this.query.trim() || this.selected.length > 0 || !!tasks;
		this.countEl?.setText(
			filtered ? `${items.length.toLocaleString()} / ${total.toLocaleString()}` : total.toLocaleString(),
		);
		if (!items.length) {
			const none = tasks ? (tasks === "done" ? "No done tasks." : tasks === "open" ? "No open tasks. 🎉" : "No tasks.") : "No cards match.";
			list.createDiv({ cls: "bd-empty", text: this.cards.length ? (total ? none : "Every card is in an excluded folder. Search path:folder to see them.") : this.emptyText });
			return;
		}
		const page = this.plugin.settings.pageSize || 150;
		this.shown = Math.min(Math.max(this.shown, page), items.length);
		const showPaths = !this.plugin.settings.currentNoteOnly;
		// Groups sit where their best child sorts and are never split across pages, so a page holds
		// at least `shown` cards (or all of them).
		const feed = buildFeed(items, this.plugin.settings.groupOutlines);
		const todo: FeedItem[] = [];
		let cardsShown = 0;
		for (const it of feed) {
			if (cardsShown >= this.shown) break;
			todo.push(it);
			cardsShown += it.kind === "card" ? 1 : it.cards.length;
		}

		// Paint the first screenful now, the rest over the next frames, so typing never waits.
		const FIRST = 24;
		const CHUNK = 40;
		const more = items.length - cardsShown;
		const addMore = () => {
			if (more <= 0) return;
			const btn = list.createEl("button", { cls: "bd-more", text: `Show more (${more.toLocaleString()})` });
			btn.addEventListener("click", () => {
				this.shown = cardsShown + page;
				this.renderList();
			});
		};
		const paintItem = (it: FeedItem) => {
			if (it.kind === "card") this.renderCard(list, it.card, scope, showPaths);
			else this.renderGroup(list, it, scope, showPaths);
		};
		let i = 0;
		for (let painted = 0; i < todo.length && painted < FIRST; i++) {
			paintItem(todo[i]);
			painted += feedCardCount([todo[i]]);
		}
		const step = () => {
			if (gen !== this.renderGen) return;
			const end = Math.min(i + CHUNK, todo.length);
			for (; i < end; i++) paintItem(todo[i]);
			if (i < todo.length) requestAnimationFrame(step);
			else addMore();
		};
		if (i < todo.length) requestAnimationFrame(step);
		else addMore();
	}

	/**
	 * A top-level bullet with child bullets. Its child cards go straight into the normal grid (so
	 * they flow like any other cards, side by side); a small tag with the parent's text (tick it if
	 * it's a task, click to open it) is pinned to the outline, which drawOutlines() traces around
	 * wherever those cards landed.
	 */
	private renderGroup(
		list: HTMLElement,
		it: Extract<FeedItem, { kind: "group" }>,
		scope: Component,
		showPath: boolean,
	) {
		const g: CardGroup = it.group;
		const tag = list.createDiv({ cls: "bd-group-tag" });
		tag.dataset.path = it.path;
		tag.style.setProperty("--bd-group-hue", String(it.hue));
		tag.setAttr("title", g.label);
		if (g.task) {
			tag.addClass("is-task");
			if (g.task.checked) tag.addClass("is-done");
			const cb = tag.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox bd-check" });
			cb.checked = g.task.checked;
			cb.addEventListener("click", (e) => {
				e.stopPropagation();
				cb.disabled = true;
				void this.plugin.toggleTask({ path: it.path, line: g.line, rawLine: g.rawLine });
			});
		}
		const label = tag.createDiv({ cls: "bd-group-label markdown-rendered" });
		if (g.label) void MarkdownRenderer.render(this.app, g.label, label, it.path, scope);
		else label.setText("…");
		tag.createSpan({ cls: "bd-group-count", text: String(it.cards.length) });
		tag.addEventListener("click", (e) => {
			const t = e.target as HTMLElement;
			if (t.closest("a, input, button")) return;
			if (window.getSelection()?.toString()) return;
			void this.plugin.openCard({ path: it.path, line: g.line }, e.ctrlKey || e.metaKey);
		});
		const cards = it.cards.map((c) => this.renderCard(list, c, scope, showPath, true));
		for (const el of cards) {
			el.dataset.group = g.key;
			el.style.setProperty("--bd-group-hue", String(it.hue));
			this.outlineRO?.observe(el);
		}
		cards[0]?.addClass("has-group-tag");
		this.outlineGroups.push({ hue: it.hue, cards, tag });
		this.scheduleOutlines();
	}

	/** Groups painted in the current list, for the outline overlay. */
	private outlineGroups: { hue: number; cards: HTMLElement[]; tag: HTMLElement }[] = [];
	private outlineSvg: SVGSVGElement | null = null;
	private outlineRO: ResizeObserver | null = null;
	private outlineFrame = 0;

	private resetOutlines(list: HTMLElement) {
		this.outlineRO?.disconnect();
		this.outlineRO = null;
		if (this.outlineFrame) cancelAnimationFrame(this.outlineFrame);
		this.outlineFrame = 0;
		this.outlineGroups = [];
		this.outlineSvg = null;
		// Card heights change after markdown renders, on grip drags and "more"; the list's width
		// changes with the pane. Any of those: re-pack the masonry and redraw outlines, next frame.
		this.outlineRO = new ResizeObserver(() => this.scheduleOutlines());
		this.outlineRO.observe(list);
		if (!this.plugin.settings.groupOutlines) return;
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("class", "bd-outlines");
		svg.setAttribute("aria-hidden", "true");
		list.prepend(svg);
		this.outlineSvg = svg;
	}

	private scheduleOutlines() {
		if (this.outlineFrame) return;
		this.outlineFrame = requestAnimationFrame(() => {
			this.outlineFrame = 0;
			this.layoutMasonry();
			if (this.outlineSvg) this.drawOutlines();
		});
	}

	/**
	 * Tight packing: each card goes into the currently shortest column (a group's cards stack in
	 * one column), spanning 1px grid rows as tall as it is, so short cards don't leave empty space
	 * under them. "Show more" / empty-state lines go full width below everything.
	 */
	private layoutMasonry() {
		const list = this.listEl;
		if (!list || !list.isConnected || !list.offsetWidth) return;
		const cs = getComputedStyle(list);
		const cols = cs.gridTemplateColumns.split(" ").filter(Boolean).length || 1;
		const gap = parseFloat(cs.columnGap) || 0;
		const kids = Array.from(list.children) as HTMLElement[];
		const blocks: HTMLElement[][] = [];
		let last: string | undefined;
		for (const el of kids) {
			if (!el.hasClass("bd-card")) continue;
			const g = el.dataset.group;
			if (g && g === last) blocks[blocks.length - 1].push(el);
			else blocks.push([el]);
			last = g;
		}
		const heights = blocks.map((b) => b.map((el) => el.offsetHeight));
		const { placements, height } = packMasonry(heights, cols, gap);
		blocks.forEach((b, i) =>
			b.forEach((el, j) => {
				const pl = placements[i][j];
				el.style.gridColumn = String(pl.col);
				el.style.gridRow = `${pl.row} / span ${pl.span}`;
				el.addClass("is-laid");
			}),
		);
		let row = height + 1;
		for (const el of kids) {
			if (!el.hasClass("bd-more") && !el.hasClass("bd-empty")) continue;
			const ecs = getComputedStyle(el);
			const span = Math.max(1, Math.ceil(el.offsetHeight + (parseFloat(ecs.marginTop) || 0) + (parseFloat(ecs.marginBottom) || 0)));
			el.style.gridRow = `${row} / span ${span}`;
			row += span;
		}
	}

	/** Measure every grouped card (one read pass), then trace each group's outline (one write pass). */
	private drawOutlines() {
		const svg = this.outlineSvg;
		const list = this.listEl;
		if (!svg || !svg.isConnected || !list.offsetWidth) return;
		const PAD = 2; // under half of --bd-gap, so neighbouring outlines never touch
		const shapes = this.outlineGroups.map((g) =>
			groupOutline(
				g.cards
					.filter((el) => el.isConnected)
					.map((el) => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight })),
				PAD,
				14,
			),
		);
		const paths: SVGPathElement[] = [];
		this.outlineGroups.forEach((g, i) => {
			const { d, label } = shapes[i];
			if (d) {
				const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
				path.setAttribute("d", d);
				path.setAttribute("class", "bd-outline");
				path.style.setProperty("--bd-group-hue", String(g.hue));
				paths.push(path);
			}
			if (label) {
				g.tag.style.left = label.l + 10 + "px";
				g.tag.style.top = label.t + "px";
				g.tag.style.maxWidth = Math.max(40, label.r - label.l - 20) + "px";
				g.tag.addClass("is-placed");
			} else g.tag.removeClass("is-placed");
		});
		svg.replaceChildren(...paths);
	}

	private renderCard(list: HTMLElement, c: Card, scope: Component, showPath: boolean, inGroup = false): HTMLElement {
		const card = list.createDiv({ cls: "bd-card" });
		card.dataset.path = c.path;
		this.outlineRO?.observe(card);
		this.scheduleOutlines();
		if (c.task) card.addClass("is-task");
		if (c.kind === "file") card.addClass("is-note");
		if (c.task?.checked) card.addClass("is-done");
		const key = cardKey(c);
		if (inGroup) card.addClass("is-child");

		const row = card.createDiv({ cls: "bd-row" });
		if (c.task) {
			const cb = row.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox bd-check" });
			cb.checked = c.task.checked;
			cb.addEventListener("click", (e) => {
				e.stopPropagation();
				cb.disabled = true;
				void this.plugin.toggleTask(c);
			});
		}
		const main = row.createDiv({ cls: "bd-main" });
		if (c.kind === "file") {
			card.addClass("is-file");
			if (c.title) main.createDiv({ cls: "bd-title", text: c.title });
		}
		const body = main.createDiv({ cls: "bd-body markdown-rendered" });
		const chars = previewChars(this.plugin.settings.maxLines);
		const long = c.kind === "file" && c.text.length > chars;
		// A dragged size (in em) beats Card max lines; "more" still shows everything.
		let size = this.plugin.sizes.get(c.path, key);
		const applySize = () => {
			if (size === undefined || body.hasClass("is-expanded")) body.style.removeProperty("max-height");
			else body.style.maxHeight = size + "em";
			body.toggleClass("is-sized", size !== undefined);
		};
		const checkClip = () =>
			requestAnimationFrame(() =>
				body.toggleClass(
					"is-clipped",
					!body.hasClass("is-expanded") && body.scrollHeight > body.clientHeight + 1,
				),
			);
		applySize();
		const paint = (text: string) => {
			body.empty();
			void MarkdownRenderer.render(this.app, text, body, c.path, scope).then(() => {
				if ((!this.plugin.settings.compact && size === undefined) || body.hasClass("is-expanded")) return;
				checkClip();
			});
		};
		paint(long ? preview(c.text, chars) : c.text);
		if (long) {
			const btn = main.createEl("button", { cls: "bd-expand", text: "more" });
			btn.addEventListener("click", (e) => {
				e.stopPropagation();
				const open = !body.hasClass("is-expanded");
				body.toggleClass("is-expanded", open);
				body.removeClass("is-clipped");
				applySize();
				btn.setText(open ? "less" : "more");
				paint(open ? c.text : preview(c.text, chars));
			});
		}

		const meta = card.createDiv({ cls: "bd-meta" });
		const tagsEl = meta.createDiv({ cls: "bd-card-tags" });
		// Inside a group the parent's tags are in its header; show only the card's own tags.
		const inherited = inGroup && c.group ? new Set(c.group.tags.map((t) => t.toLowerCase())) : null;
		for (const t of c.tags) {
			if (inherited?.has(t.toLowerCase()) && !c.lower.includes("#" + t.toLowerCase())) continue;
			const chip = tagsEl.createSpan({ cls: "bd-tag", text: "#" + t });
			chip.addEventListener("click", (e) => {
				e.stopPropagation();
				this.toggleTag(t);
			});
		}
		const right = meta.createDiv({ cls: "bd-when" });
		if (showPath && c.source) {
			const badge = right.createSpan({ cls: "bd-source", text: c.source, attr: { title: c.path } });
			badge.addEventListener("click", (e) => {
				e.stopPropagation();
				this.setQuery(addToken(this.query, "source:" + quoteToken(c.source)));
			});
		}
		const dateTitle =
			moment(c.date).format(c.dateSource === "marker" ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD") +
			(c.dateSource === "mtime" ? " (file modified)" : c.dateSource === "ctime" ? " (file created)" : "");
		if (this.plugin.settings.sort === "edited" && c.edited !== undefined) {
			right.createSpan({
				cls: "bd-date is-edited",
				text: moment(c.edited).isSame(moment(), "day") ? moment(c.edited).format("LT") : shortDate(c.edited),
				attr: { title: "Edited " + moment(c.edited).format("YYYY-MM-DD HH:mm") + "\nDate " + dateTitle },
			});
		} else {
			right.createSpan({ cls: "bd-date", text: shortDate(c.date), attr: { title: dateTitle } });
		}

		this.addGrip(card, body, c, key, {
			get: () => size,
			set: (em) => {
				size = em;
				applySize();
				checkClip();
			},
		});

		card.addEventListener("click", (e) => {
			const t = e.target as HTMLElement;
			if (t.closest("a, input, button, .bd-tag, .bd-source, .bd-grip")) return;
			if (Date.now() - this.resizedAt < 400) return; // the click that ends a drag isn't a tap
			if (window.getSelection()?.toString()) return; // let people select text
			void this.plugin.openCard(c, e.ctrlKey || e.metaKey);
		});
		return card;
	}

	/** When the last grip drag ended, so its trailing click doesn't open the note. */
	private resizedAt = 0;

	/**
	 * Bottom-edge grip: drag to set this card's height (min ~2 lines, no max), double-click to
	 * reset to Card max lines. Pointer events, so mouse, pen and touch all work.
	 */
	private addGrip(
		card: HTMLElement,
		body: HTMLElement,
		c: Card,
		key: string,
		size: { get: () => number | undefined; set: (em: number | undefined) => void },
	) {
		const grip = card.createDiv({
			cls: "bd-grip",
			attr: { "aria-label": "Drag to resize. Double-click to reset.", role: "separator", "aria-orientation": "horizontal" },
		});
		const save = (em: number | null) => {
			this.plugin.sizes.set(c.path, key, em);
			if (this.plugin.sizes.dirty) this.plugin.saveSizesSoon();
		};
		grip.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation();
			const fontPx = parseFloat(getComputedStyle(body).fontSize) || 14;
			const startY = e.clientY;
			const startH = body.getBoundingClientRect().height;
			let moved = false;
			let em: number | undefined;
			grip.setPointerCapture(e.pointerId);
			card.addClass("is-resizing");
			const move = (ev: PointerEvent) => {
				const dy = ev.clientY - startY;
				if (!moved && Math.abs(dy) < 3) return;
				moved = true;
				em = Math.max(MIN_SIZE_EM, (startH + dy) / fontPx);
				body.removeClass("is-clipped");
				body.addClass("is-sized");
				body.style.maxHeight = em + "em";
			};
			const end = () => {
				grip.removeEventListener("pointermove", move);
				grip.removeEventListener("pointerup", end);
				grip.removeEventListener("pointercancel", end);
				if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
				card.removeClass("is-resizing");
				if (!moved || em === undefined) return;
				this.resizedAt = Date.now();
				save(em);
				size.set(this.plugin.sizes.get(c.path, key));
			};
			grip.addEventListener("pointermove", move);
			grip.addEventListener("pointerup", end);
			grip.addEventListener("pointercancel", end);
		});
		grip.addEventListener("click", (e) => e.stopPropagation());
		grip.addEventListener("dblclick", (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.resizedAt = Date.now();
			save(null);
			size.set(undefined);
		});
	}
}

class BulletDashboardSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: BulletDashboardPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;

		new Setting(containerEl)
			.setName("Source")
			.setDesc("Which notes Bullet Dashboard reads. How each note becomes cards is set under Card sources below. It never adds notes or text.")
			.addDropdown((d) =>
				d
					.addOption("vault", "The whole vault")
					.addOption("folder", "A folder")
					.addOption("note", "A single note")
					.setValue(s.source)
					.onChange(async (v) => {
						s.source = v as SourceMode;
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		if (s.source === "note") {
			new Setting(containerEl)
				.setName("Note")
				.setDesc("Path of the note to show, e.g. Inbox.md. It is not created if missing.")
				.addText((t) =>
					t.setPlaceholder("Inbox.md").setValue(s.notePath).onChange(async (v) => {
						s.notePath = v;
						await this.plugin.saveSettings();
					}),
				);
		}
		if (s.source === "folder") {
			new Setting(containerEl)
				.setName("Folder")
				.setDesc("Includes subfolders.")
				.addText((t) =>
					t.setPlaceholder("Inbox").setValue(s.folderPath).onChange(async (v) => {
						s.folderPath = v;
						await this.plugin.saveSettings();
					}),
				);
		}
		if (s.source !== "note") this.renderExcluded(containerEl);

		this.renderRules(containerEl);

		new Setting(containerEl)
			.setName("Current note only")
			.setDesc("Show only the bullets of the note you're looking at. Same as the file button in the feed.")
			.addToggle((t) => t.setValue(s.currentNoteOnly).onChange((v) => void this.plugin.setCurrentNoteOnly(v)));

		new Setting(containerEl)
			.setName("Compact cards")
			.setDesc("Clip long bullets to a few lines so more cards fit on screen.")
			.addToggle((t) =>
				t.setValue(s.compact).onChange(async (v) => {
					s.compact = v;
					await this.plugin.saveSettings(false);
				}),
			);
		new Setting(containerEl)
			.setName("Open on startup")
			.setDesc("Open the dashboard by itself when Obsidian starts. If it is already open from last time, that one is shown instead of a second copy.")
			.addToggle((t) =>
				t.setValue(s.openOnStartup).onChange(async (v) => {
					s.openOnStartup = v;
					await this.plugin.saveSettings(false);
				}),
			);
		new Setting(containerEl)
			.setName("Startup location")
			.setDesc("Where Open on startup puts the dashboard. A main tab opens next to your note; it never replaces it.")
			.addDropdown((d) =>
				d
					.addOption("tab", "Main tab")
					.addOption("sidebar", "Right sidebar")
					.setValue(s.startupLocation)
					.onChange(async (v) => {
						s.startupLocation = cleanLocation(v);
						await this.plugin.saveSettings(false);
					}),
			);
		new Setting(containerEl)
			.setName("Group outlines")
			.setDesc(
				"Each bullet indented one level under a top-level bullet is its own card. With this on, those cards sit " +
					"side by side in the normal grid with a thin outline around them in a colour picked from the parent " +
					"bullet, and the parent's text as a small tag. Off: the same cards, no outline.",
			)
			.addToggle((t) =>
				t.setValue(s.groupOutlines).onChange(async (v) => {
					s.groupOutlines = v;
					await this.plugin.saveSettings(false);
				}),
			);
		new Setting(containerEl)
			.setName("Card max lines")
			.setDesc(`Compact cards show up to this many lines (${MIN_MAX_LINES}-${MAX_MAX_LINES}, default ${DEFAULT_MAX_LINES}), then fade out. Click "more" or open the note to read the rest.`)
			.addSlider((sl) =>
				sl
					.setLimits(MIN_MAX_LINES, MAX_MAX_LINES, 1)
					.setValue(clampLines(s.maxLines))
					.setDynamicTooltip()
					.onChange(async (v) => {
						s.maxLines = clampLines(v);
						await this.plugin.saveSettings(false);
					}),
			);

		new Setting(containerEl).setName("Cards per page").addText((t) =>
			t.setValue(String(s.pageSize)).onChange(async (v) => {
				const n = parseInt(v, 10);
				if (n > 0) {
					s.pageSize = n;
					await this.plugin.saveSettings(false);
				}
			}),
		);
	}

	private renderExcluded(containerEl: HTMLElement) {
		const s = this.plugin.settings;
		const save = () => void this.plugin.saveSettings(false); // no reindex: the feed re-filters at once
		new Setting(containerEl)
			.setName("Excluded folders")
			.setDesc(
				"One per line. A plain name (agent-kb) hides every folder with exactly that name, at any depth; " +
						"a path with a slash (Archive/Old) hides that folder from the vault root. Subfolders are hidden too, " +
						"and agent-kb never hides agent-kb-old. " +
					"Search path:folder to see them anyway.",
			)
			.addTextArea((t) => {
				t.setPlaceholder("Templates\nArchive")
					.setValue(s.excludedFolders.join("\n"))
					.onChange((v) => {
						s.excludedFolders = v.split("\n").map((x) => x.trim()).filter(Boolean);
						save();
					});
				t.inputEl.rows = 3;
				t.inputEl.addClass("bd-exclude-input");
			});
		// Cheap folder picker: a text box with the vault's folders as autocomplete.
		const listId = "bd-folder-list";
		new Setting(containerEl).setClass("bd-exclude-add").addText((t) => {
			const dl = containerEl.createEl("datalist", { attr: { id: listId } });
			for (const f of this.app.vault.getAllLoadedFiles()) if (f instanceof TFolder && f.path !== "/") dl.createEl("option", { attr: { value: f.path } });
			t.setPlaceholder("Pick a folder to exclude…");
			t.inputEl.setAttr("list", listId);
			const add = () => {
				const v = t.getValue().trim().replace(/^\/+|\/+$/g, "");
				if (!v) return;
				if (!normExcluded(s.excludedFolders).includes(v.toLowerCase())) s.excludedFolders.push(v);
				save();
				this.display();
			};
			t.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					add();
				}
			});
			t.inputEl.addEventListener("change", () => {
				if (normExcluded([t.getValue()]).length && this.app.vault.getAbstractFileByPath(normalizePath(t.getValue().trim())) instanceof TFolder) add();
			});
		});
	}

	private renderRules(containerEl: HTMLElement) {
		const rules = this.plugin.settings.rules;
		new Setting(containerEl)
			.setName("Card sources")
			.setDesc(
				"How notes become cards, per folder. The most specific folder wins; an empty folder means the whole vault. " +
					"Bullets: each top-level bullet is a card. Paragraphs: each blank-line-separated block is a card. " +
					"Whole note: each note is one card (dated by frontmatter created/date, else when the file was created). " +
					"Voice memos (a note with an audio link, e.g. from Murlivo) show just the spoken text in every mode, without the title or audio link. " +
					"Notes no rule covers are left out. The label is the badge on each card; search it with source:label.",
			)
			.setHeading();
		const save = () => void this.plugin.saveSettings();
		rules.forEach((rule, i) => {
			const row = new Setting(containerEl).setClass("bd-rule");
			row.setName(rule.folder.trim() ? normFolder(rule.folder) : "Whole vault");
			row.addText((t) =>
				t
					.setPlaceholder("Folder (empty = whole vault)")
					.setValue(rule.folder)
					.onChange((v) => {
						rule.folder = v;
						row.setName(v.trim() ? normFolder(v) : "Whole vault");
						save();
					}),
			);
			row.addDropdown((d) =>
				d
					.addOption("bullets", "Bullets")
					.addOption("paragraphs", "Paragraphs")
					.addOption("file", "Whole note")
					.setValue(rule.mode)
					.onChange((v) => {
						rule.mode = v as CardMode;
						save();
					}),
			);
			row.addText((t) =>
				t
					.setPlaceholder("Label (optional)")
					.setValue(rule.label)
					.onChange((v) => {
						rule.label = v;
						save();
					}),
			);
			row.addExtraButton((b) =>
				b
					.setIcon("trash")
					.setTooltip("Remove rule")
					.onClick(() => {
						rules.splice(i, 1);
						save();
						this.display();
					}),
			);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add rule").onClick(() => {
				rules.push({ folder: "", mode: "file", label: "" });
				save();
				this.display();
			}),
		);
	}
}
