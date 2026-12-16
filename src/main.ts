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
	WorkspaceLeaf,
} from "obsidian";
import { ChukIndex } from "./chukIndex";
import { badgeFor, CardMode, CardRule, DEFAULT_RULES, normFolder, parseByMode, ruleFor } from "./cards";
import { Chuk, filterChuks, toggleTaskLine } from "./parser";

/** File cards longer than this get a "more" button. */
const PREVIEW_CHARS = 300;

export const VIEW_TYPE_CHUK = "chuk-feed";

type SourceMode = "note" | "folder" | "vault";

interface ChukSettings {
	source: SourceMode;
	notePath: string;
	folderPath: string;
	exclude: string;
	pageSize: number;
	currentNoteOnly: boolean;
	compact: boolean;
	/** Card sources: how notes under each folder become cards. Most specific folder wins. */
	rules: CardRule[];
}

const DEFAULT_SETTINGS: ChukSettings = {
	source: "vault",
	notePath: "Chuk.md",
	folderPath: "",
	exclude: "",
	pageSize: 100,
	currentNoteOnly: false,
	compact: true,
	rules: DEFAULT_RULES,
};

const BULLETS_RULE: CardRule = { folder: "", mode: "bullets", label: "" };

/**
 * Read-only view of existing bullets. The only write the plugin ever makes is
 * toggling a task checkbox on the source line.
 */
export default class ChukPlugin extends Plugin {
	settings: ChukSettings = DEFAULT_SETTINGS;
	index!: ChukIndex<TFile>;
	/** Last markdown file open in the main area (for "current note only"). */
	activePath: string | null = null;
	private refreshSoon = debounce(() => this.refreshViews(), 300, true);

	async onload() {
		await this.loadSettings();

		this.index = new ChukIndex<TFile>({
			list: () => this.sourceFiles(),
			include: (f) => this.inSource(f),
			mayHaveChuks: (f) => {
				// Whole-note and paragraph sources are always read; bullet sources need list items.
				if (this.ruleFor(f.path).mode !== "bullets") return true;
				const meta = this.app.metadataCache.getFileCache(f);
				// No metadata yet: read it to be safe. Otherwise skip files with no list items at all.
				if (!meta) return true;
				return !!meta.listItems?.length;
			},
			read: (f) => this.app.vault.cachedRead(f),
			parse: (content, f) => {
				const rule = this.ruleFor(f.path);
				const cards = parseByMode(rule.mode, content, f.path, f.stat.mtime, f.stat.ctime);
				const badge = badgeFor(f.path, rule);
				for (const c of cards) c.source = badge;
				return cards;
			},
		});

		this.registerView(VIEW_TYPE_CHUK, (leaf) => new ChukView(leaf, this));
		this.addRibbonIcon("sticky-note", "Open Chuk feed", () => this.activateView("sidebar"));
		this.addCommand({ id: "open-feed", name: "Open feed in sidebar", callback: () => this.activateView("sidebar") });
		this.addCommand({ id: "open-feed-tab", name: "Open feed in new tab", callback: () => this.activateView("tab") });
		// Shown as "Chuk: Search"; bind a hotkey in Settings > Hotkeys.
		this.addCommand({ id: "search", name: "Search", callback: () => this.activateView("existing") });
		this.addCommand({
			id: "toggle-current-note",
			name: "Toggle current note only",
			callback: () => this.setCurrentNoteOnly(!this.settings.currentNoteOnly),
		});
		this.addSettingTab(new ChukSettingTab(this.app, this));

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
				if (changed || isActive) this.refreshSoon();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				if (this.index.remove(f.path) || f.path === this.activePath) this.refreshSoon();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", async (f, oldPath) => {
				let changed = this.index.remove(oldPath);
				if (oldPath === this.activePath) this.activePath = f.path;
				if (f instanceof TFile && this.index.built) changed = (await this.index.update(f)) || changed;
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
		this.index?.clear();
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
		await this.saveData(this.settings);
		if (reindex) this.reindexSoon();
		else this.refreshViews();
	}

	async setCurrentNoteOnly(on: boolean) {
		this.settings.currentNoteOnly = on;
		await this.saveSettings(false);
	}

	notePath(): string {
		let p = normalizePath(this.settings.notePath.trim() || "Chuk.md");
		if (!p.toLowerCase().endsWith(".md")) p += ".md";
		return p;
	}

	private excluded(path: string): boolean {
		return this.settings.exclude
			.split(",")
			.map((s) => s.trim().replace(/^\/+|\/+$/g, ""))
			.filter(Boolean)
			.some((ex) => path === ex || path.startsWith(ex + "/"));
	}

	inSource(file: TFile): boolean {
		if (file.extension !== "md") return false;
		const s = this.settings;
		if (s.source === "note") return file.path === this.notePath();
		if (this.excluded(file.path) || !this.covered(file.path)) return false;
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
	async feed(): Promise<{ chuks: Chuk[]; empty: string }> {
		if (this.settings.currentNoteOnly) {
			const f = this.activePath ? this.app.vault.getAbstractFileByPath(this.activePath) : null;
			if (!(f instanceof TFile) || f.extension !== "md") return { chuks: [], empty: "Open a note to see its cards." };
			return { chuks: await this.index.forFile(f), empty: "No cards in this note." };
		}
		if (this.settings.source === "note" && !this.sourceFiles().length) {
			return { chuks: [], empty: `${this.notePath()} not found. Change the source in Chuk settings.` };
		}
		await this.index.build();
		return { chuks: this.index.all(), empty: "No cards found. Check the card sources in Chuk settings." };
	}

	async toggleTask(chuk: Chuk): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(chuk.path);
		if (!(file instanceof TFile)) return;
		let ok = false;
		await this.app.vault.process(file, (data) => {
			const nl = data.includes("\r\n") ? "\r\n" : "\n";
			const lines = data.split(nl);
			let idx = lines[chuk.line] === chuk.rawLine ? chuk.line : -1;
			if (idx === -1) {
				// File shifted since we parsed: find the closest identical line.
				let best = Infinity;
				lines.forEach((l, i) => {
					if (l === chuk.rawLine && Math.abs(i - chuk.line) < best) {
						best = Math.abs(i - chuk.line);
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
			new Notice("Chuk: couldn't find that task line any more. Refreshing.");
			this.refreshViews();
		}
	}

	async openChuk(chuk: Chuk, newLeaf: boolean) {
		const file = this.app.vault.getAbstractFileByPath(chuk.path);
		if (!(file instanceof TFile)) return;
		const leaf = this.app.workspace.getLeaf(newLeaf ? "tab" : false);
		await leaf.openFile(file, { eState: { line: chuk.line } });
		const view = leaf.view;
		if (view instanceof MarkdownView) {
			const pos = { line: chuk.line, ch: 0 };
			view.editor.setCursor(pos);
			view.editor.scrollIntoView({ from: pos, to: pos }, true);
		}
	}

	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHUK)) {
			const v = leaf.view;
			if (v instanceof ChukView) void v.reload();
		}
	}

	/**
	 * Show the feed and focus its search box.
	 * "existing": reuse an open feed (sidebar or tab), else open in the sidebar.
	 */
	async activateView(where: "sidebar" | "tab" | "existing") {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		if (where === "tab") {
			leaf = workspace.getLeaf("tab");
		} else {
			const open = workspace.getLeavesOfType(VIEW_TYPE_CHUK);
			leaf =
				where === "existing"
					? open[0] ?? null
					: open.find((l) => l.getRoot() === workspace.rightSplit || l.getRoot() === workspace.leftSplit) ?? null;
			if (!leaf) leaf = workspace.getRightLeaf(false);
		}
		if (!leaf) return;
		if (leaf.view.getViewType() !== VIEW_TYPE_CHUK) {
			await leaf.setViewState({ type: VIEW_TYPE_CHUK, active: true });
		}
		await workspace.revealLeaf(leaf);
		workspace.setActiveLeaf(leaf, { focus: true });
		const v = leaf.view;
		if (v instanceof ChukView) v.focusSearch();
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

/** First ~PREVIEW_CHARS characters, cut at a word or line break, with any open code fence closed. */
export function preview(text: string): string {
	let cut = text.slice(0, PREVIEW_CHARS);
	const ws = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"));
	if (ws > PREVIEW_CHARS * 0.6) cut = cut.slice(0, ws);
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

class ChukView extends ItemView {
	private plugin: ChukPlugin;
	private chuks: Chuk[] = [];
	private emptyText = "";
	private query = "";
	private selected: string[] = [];
	private shown = 0;
	private tagBarEl!: HTMLElement;
	private listEl!: HTMLElement;
	private scopeBtn!: HTMLElement;
	private renderScope: Component | null = null;
	private loading = false;
	private pending = false;
	private lastMode = "";
	private searchEl!: HTMLInputElement;
	private countEl!: HTMLElement;
	private frame = 0;
	private renderGen = 0;

	constructor(leaf: WorkspaceLeaf, plugin: ChukPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_CHUK;
	}
	getDisplayText() {
		return "Chuk";
	}
	getIcon() {
		return "sticky-note";
	}

	async onOpen() {
		const root = this.contentEl;
		root.empty();
		root.addClass("chuk-view");

		const top = root.createDiv({ cls: "chuk-top" });
		const row = top.createDiv({ cls: "chuk-toprow" });

		const search = row.createDiv({ cls: "chuk-search" });
		const sIcon = search.createSpan({ cls: "chuk-search-icon" });
		setIcon(sIcon, "search");
		const sInput = search.createEl("input", {
			type: "search",
			cls: "chuk-search-input",
			attr: { placeholder: "Search  #tag  source:  path:  is:open", "aria-label": "Search cards", spellcheck: "false" },
		});
		this.searchEl = sInput;
		this.countEl = search.createSpan({ cls: "chuk-count" });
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

		this.scopeBtn = row.createEl("button", { cls: "chuk-scope-btn" });
		setIcon(this.scopeBtn, "file-text");
		this.scopeBtn.addEventListener("click", () => {
			void this.plugin.setCurrentNoteOnly(!this.plugin.settings.currentNoteOnly);
		});
		this.updateScopeBtn();

		this.tagBarEl = top.createDiv({ cls: "chuk-tagbar" });
		this.listEl = root.createDiv({ cls: "chuk-list" });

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
				const card = a.closest(".chuk-card") as HTMLElement | null;
				const src = card?.dataset.path ?? "";
				void this.app.workspace.openLinkText(href, src, e.ctrlKey || e.metaKey);
			},
			{ capture: true },
		);

		await this.reload();
		if (this.app.workspace.getActiveViewOfType(ChukView) === this) this.focusSearch();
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
		this.renderScope?.unload();
		this.renderScope = null;
	}

	private updateScopeBtn() {
		const on = this.plugin.settings.currentNoteOnly;
		this.scopeBtn.toggleClass("is-active", on);
		this.scopeBtn.setAttr("aria-pressed", String(on));
		this.scopeBtn.setAttr("aria-label", on ? "Showing current note only (click for all)" : "Show current note only");
	}

	async reload() {
		if (!this.listEl) return;
		if (this.loading) {
			this.pending = true;
			return;
		}
		this.loading = true;
		this.updateScopeBtn();
		const mode = this.plugin.settings.currentNoteOnly ? "note:" + this.plugin.activePath : "all";
		if (mode !== this.lastMode) this.shown = 0;
		this.lastMode = mode;
		if (!this.plugin.index.built && !this.plugin.settings.currentNoteOnly && !this.chuks.length) {
			this.listEl.empty();
			this.listEl.createDiv({ cls: "chuk-empty", text: "Gathering cards…" });
		}
		try {
			const { chuks, empty } = await this.plugin.feed();
			this.chuks = chuks;
			this.emptyText = empty;
		} catch (err) {
			console.error("Chuk: failed to load", err);
			new Notice("Chuk: failed to load cards (see console).");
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

	private renderTags() {
		const bar = this.tagBarEl;
		bar.empty();
		const counts = new Map<string, { tag: string; n: number }>();
		for (const c of this.chuks) {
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
			const clear = bar.createEl("button", { cls: "chuk-chip chuk-chip-clear", attr: { "aria-label": "Clear tag filter" } });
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
				cls: "chuk-chip" + (sel.has(tag.toLowerCase()) ? " is-active" : ""),
				text: "#" + tag,
			});
			chip.createSpan({ cls: "chuk-chip-count", text: String(n) });
			chip.addEventListener("click", () => this.toggleTag(tag));
		}
	}

	private renderList() {
		if (this.renderScope) this.removeChild(this.renderScope);
		this.renderScope = this.addChild(new Component());
		const scope = this.renderScope;
		const gen = ++this.renderGen;

		const list = this.listEl;
		list.empty();
		list.toggleClass("is-compact", this.plugin.settings.compact);
		const items = filterChuks(this.chuks, { query: this.query, tags: this.selected });
		const filtered = !!this.query.trim() || this.selected.length > 0;
		this.countEl?.setText(
			filtered ? `${items.length.toLocaleString()} / ${this.chuks.length.toLocaleString()}` : this.chuks.length.toLocaleString(),
		);
		if (!items.length) {
			list.createDiv({ cls: "chuk-empty", text: this.chuks.length ? "No cards match." : this.emptyText });
			return;
		}
		const page = this.plugin.settings.pageSize || 150;
		this.shown = Math.min(Math.max(this.shown, page), items.length);
		const showPaths = !this.plugin.settings.currentNoteOnly;
		const todo = items.slice(0, this.shown);

		// Paint the first screenful now, the rest over the next frames, so typing never waits.
		const FIRST = 24;
		const CHUNK = 40;
		const more = items.length > this.shown ? items.length - this.shown : 0;
		const addMore = () => {
			if (!more) return;
			const btn = list.createEl("button", { cls: "chuk-more", text: `Show more (${more.toLocaleString()})` });
			btn.addEventListener("click", () => {
				this.shown += page;
				this.renderList();
			});
		};
		for (const c of todo.slice(0, FIRST)) this.renderCard(list, c, scope, showPaths);
		let i = FIRST;
		const step = () => {
			if (gen !== this.renderGen) return;
			const end = Math.min(i + CHUNK, todo.length);
			for (; i < end; i++) this.renderCard(list, todo[i], scope, showPaths);
			if (i < todo.length) requestAnimationFrame(step);
			else addMore();
		};
		if (i < todo.length) requestAnimationFrame(step);
		else addMore();
	}

	private renderCard(list: HTMLElement, c: Chuk, scope: Component, showPath: boolean) {
		const card = list.createDiv({ cls: "chuk-card" });
		card.dataset.path = c.path;
		if (c.task) card.addClass("is-task");
		if (c.task?.checked) card.addClass("is-done");

		const row = card.createDiv({ cls: "chuk-row" });
		if (c.task) {
			const cb = row.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox chuk-check" });
			cb.checked = c.task.checked;
			cb.addEventListener("click", (e) => {
				e.stopPropagation();
				cb.disabled = true;
				void this.plugin.toggleTask(c);
			});
		}
		const main = row.createDiv({ cls: "chuk-main" });
		if (c.kind === "file") {
			card.addClass("is-file");
			if (c.title) main.createDiv({ cls: "chuk-title", text: c.title });
		}
		const body = main.createDiv({ cls: "chuk-body markdown-rendered" });
		const long = c.kind === "file" && c.text.length > PREVIEW_CHARS;
		const paint = (text: string) => {
			body.empty();
			void MarkdownRenderer.render(this.app, text, body, c.path, scope).then(() => {
				if (!this.plugin.settings.compact || body.hasClass("is-expanded")) return;
				requestAnimationFrame(() => body.toggleClass("is-clipped", body.scrollHeight > body.clientHeight + 1));
			});
		};
		paint(long ? preview(c.text) : c.text);
		if (long) {
			const btn = main.createEl("button", { cls: "chuk-expand", text: "more" });
			btn.addEventListener("click", (e) => {
				e.stopPropagation();
				const open = !body.hasClass("is-expanded");
				body.toggleClass("is-expanded", open);
				body.removeClass("is-clipped");
				btn.setText(open ? "less" : "more");
				paint(open ? c.text : preview(c.text));
			});
		}

		const meta = card.createDiv({ cls: "chuk-meta" });
		const tagsEl = meta.createDiv({ cls: "chuk-card-tags" });
		for (const t of c.tags) {
			const chip = tagsEl.createSpan({ cls: "chuk-tag", text: "#" + t });
			chip.addEventListener("click", (e) => {
				e.stopPropagation();
				this.toggleTag(t);
			});
		}
		const right = meta.createDiv({ cls: "chuk-when" });
		if (showPath && c.source) {
			const badge = right.createSpan({ cls: "chuk-source", text: c.source, attr: { title: c.path } });
			badge.addEventListener("click", (e) => {
				e.stopPropagation();
				this.setQuery(addToken(this.query, "source:" + quoteToken(c.source)));
			});
		}
		right.createSpan({
			cls: "chuk-date",
			text: shortDate(c.date),
			attr: {
				title:
					moment(c.date).format(c.dateSource === "marker" ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD") +
					(c.dateSource === "mtime" ? " (file modified)" : c.dateSource === "ctime" ? " (file created)" : ""),
			},
		});

		card.addEventListener("click", (e) => {
			const t = e.target as HTMLElement;
			if (t.closest("a, input, button, .chuk-tag, .chuk-source")) return;
			if (window.getSelection()?.toString()) return; // let people select text
			void this.plugin.openChuk(c, e.ctrlKey || e.metaKey);
		});
	}
}

class ChukSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ChukPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;

		new Setting(containerEl)
			.setName("Source")
			.setDesc("Which notes Chuk reads. How each note becomes cards is set under Card sources below. Chuk never adds notes or text.")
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
					t.setPlaceholder("Chuk.md").setValue(s.notePath).onChange(async (v) => {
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
		if (s.source !== "note") {
			new Setting(containerEl)
				.setName("Exclude folders")
				.setDesc("Comma-separated, e.g. Templates, Archive")
				.addText((t) =>
					t.setValue(s.exclude).onChange(async (v) => {
						s.exclude = v;
						await this.plugin.saveSettings();
					}),
				);
		}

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

	private renderRules(containerEl: HTMLElement) {
		const rules = this.plugin.settings.rules;
		new Setting(containerEl)
			.setName("Card sources")
			.setDesc(
				"How notes become cards, per folder. The most specific folder wins; an empty folder means the whole vault. " +
					"Bullets: each top-level bullet is a card. Paragraphs: each blank-line-separated block is a card. " +
					"Whole note: each note is one card (dated by frontmatter created/date, else when the file was created). " +
					"Notes no rule covers are left out. The label is the badge on each card; search it with source:label.",
			)
			.setHeading();
		const save = () => void this.plugin.saveSettings();
		rules.forEach((rule, i) => {
			const row = new Setting(containerEl).setClass("chuk-rule");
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
