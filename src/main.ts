import {
	App,
	Component,
	debounce,
	ItemView,
	MarkdownRenderer,
	MarkdownView,
	Modal,
	moment,
	normalizePath,
	Notice,
	Plugin,
	PluginSettingTab,
	setIcon,
	Setting,
	TAbstractFile,
	TFile,
	TFolder,
	WorkspaceLeaf,
} from "obsidian";
import { Chuk, filterChuks, marker, parseChuks, prependChuk, sortChuks, toggleTaskLine } from "./parser";

export const VIEW_TYPE_CHUK = "chuk-feed";

type SourceMode = "note" | "folder" | "vault";

interface ChukSettings {
	source: SourceMode;
	notePath: string;
	folderPath: string;
	exclude: string;
	pageSize: number;
}

const DEFAULT_SETTINGS: ChukSettings = {
	source: "note",
	notePath: "Chuk.md",
	folderPath: "",
	exclude: "",
	pageSize: 150,
};

export default class ChukPlugin extends Plugin {
	settings: ChukSettings = DEFAULT_SETTINGS;
	private cache = new Map<string, { mtime: number; chuks: Chuk[] }>();

	async onload() {
		await this.loadSettings();
		this.registerView(VIEW_TYPE_CHUK, (leaf) => new ChukView(leaf, this));

		this.addRibbonIcon("sticky-note", "Open Chuk feed", () => this.activateView());
		this.addCommand({ id: "open-feed", name: "Open Chuk feed", callback: () => this.activateView() });
		this.addCommand({ id: "chuk-it", name: "Chuk it", callback: () => new ChukModal(this.app, this).open() });
		this.addSettingTab(new ChukSettingTab(this.app, this));

		const refresh = debounce(() => this.refreshViews(), 400, true);
		const onChange = (file: TAbstractFile, oldPath?: string) => {
			if (oldPath) this.cache.delete(oldPath);
			if (file instanceof TFile) {
				if (!this.inSource(file) && !(oldPath && this.cache.has(oldPath))) {
					if (this.cache.has(file.path)) this.cache.delete(file.path);
					else return;
				}
				refresh();
			}
		};
		this.registerEvent(this.app.vault.on("modify", (f) => onChange(f)));
		this.registerEvent(this.app.vault.on("create", (f) => onChange(f)));
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				if (this.cache.delete(f.path)) refresh();
			}),
		);
		this.registerEvent(this.app.vault.on("rename", (f, old) => onChange(f, old)));
	}

	onunload() {
		this.cache.clear();
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	private refreshAfterSettings = debounce(() => {
		this.cache.clear();
		this.refreshViews();
	}, 800, true);

	async saveSettings() {
		await this.saveData(this.settings);
		this.refreshAfterSettings();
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
		if (this.excluded(file.path)) return false;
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

	async ensureNote(): Promise<TFile> {
		const path = this.notePath();
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) return existing;
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir && !(this.app.vault.getAbstractFileByPath(dir) instanceof TFolder)) {
			await this.app.vault.createFolder(dir);
		}
		return this.app.vault.create(path, "# Chuk\n\n");
	}

	async loadChuks(): Promise<Chuk[]> {
		const files = this.sourceFiles();
		const all: Chuk[] = [];
		const live = new Set<string>();
		for (const file of files) {
			live.add(file.path);
			// In folder/vault mode, skip files Obsidian knows have no list items.
			if (this.settings.source !== "note") {
				const meta = this.app.metadataCache.getFileCache(file);
				if (meta && !meta.listItems?.length) continue;
			}
			const hit = this.cache.get(file.path);
			if (hit && hit.mtime === file.stat.mtime) {
				all.push(...hit.chuks);
				continue;
			}
			const content = await this.app.vault.cachedRead(file);
			const chuks = parseChuks(content, file.path, file.stat.mtime);
			this.cache.set(file.path, { mtime: file.stat.mtime, chuks });
			all.push(...chuks);
		}
		for (const k of [...this.cache.keys()]) if (!live.has(k)) this.cache.delete(k);
		return sortChuks(all);
	}

	async addChuk(text: string): Promise<boolean> {
		if (!text.trim()) return false;
		const file = await this.ensureNote();
		const stamp = marker(new Date());
		await this.app.vault.process(file, (data) => prependChuk(data, text, stamp));
		return true;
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
		if (!ok) new Notice("Chuk: couldn't find that task line any more. Refreshing.");
		this.refreshViews();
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
			if (v instanceof ChukView) v.reload();
		}
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_CHUK)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: VIEW_TYPE_CHUK, active: true });
		}
		workspace.revealLeaf(leaf);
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

class ChukView extends ItemView {
	private plugin: ChukPlugin;
	private chuks: Chuk[] = [];
	private query = "";
	private selected: string[] = [];
	private shown = 0;
	private tagBarEl!: HTMLElement;
	private listEl!: HTMLElement;
	private renderScope: Component | null = null;
	private loading = false;
	private pending = false;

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

		const add = top.createDiv({ cls: "chuk-add" });
		const addInput = add.createEl("textarea", {
			cls: "chuk-add-input",
			attr: { placeholder: "Chuk a thought…", rows: "1", "aria-label": "Add a chuk" },
		});
		const addBtn = add.createEl("button", { cls: "chuk-icon-btn", attr: { "aria-label": "Add" } });
		setIcon(addBtn, "plus");
		const submit = async () => {
			const text = addInput.value;
			if (!text.trim()) return;
			addInput.value = "";
			autosize(addInput);
			await this.plugin.addChuk(text);
		};
		addInput.addEventListener("input", () => autosize(addInput));
		addInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				void submit();
			}
		});
		addBtn.addEventListener("click", () => void submit());

		const search = top.createDiv({ cls: "chuk-search" });
		const sIcon = search.createSpan({ cls: "chuk-search-icon" });
		setIcon(sIcon, "search");
		const sInput = search.createEl("input", {
			type: "search",
			cls: "chuk-search-input",
			attr: { placeholder: "Search", "aria-label": "Search chuks" },
		});
		const onSearch = debounce(() => {
			this.query = sInput.value;
			this.shown = 0;
			this.renderList();
		}, 150, true);
		sInput.addEventListener("input", onSearch);

		this.tagBarEl = top.createDiv({ cls: "chuk-tagbar" });
		this.listEl = root.createDiv({ cls: "chuk-list" });

		// Internal links inside rendered cards.
		this.registerDomEvent(this.listEl, "click", (e) => {
			const a = (e.target as HTMLElement).closest("a.internal-link") as HTMLAnchorElement | null;
			if (!a) return;
			e.preventDefault();
			e.stopPropagation();
			const href = a.getAttribute("data-href") ?? a.getAttribute("href") ?? "";
			const card = a.closest(".chuk-card") as HTMLElement | null;
			const src = card?.dataset.path ?? "";
			void this.app.workspace.openLinkText(href, src, e.ctrlKey || e.metaKey);
		}, { capture: true });

		if (this.plugin.settings.source === "note") {
			try {
				await this.plugin.ensureNote();
			} catch (err) {
				console.error("Chuk: could not create note", err);
			}
		}
		await this.reload();
	}

	async onClose() {
		this.renderScope?.unload();
		this.renderScope = null;
	}

	async reload() {
		if (!this.listEl) return;
		if (this.loading) {
			this.pending = true;
			return;
		}
		this.loading = true;
		try {
			this.chuks = await this.plugin.loadChuks();
		} catch (err) {
			console.error("Chuk: failed to load", err);
			new Notice("Chuk: failed to load bullets (see console).");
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
		for (const { tag, n } of tags) {
			const chip = bar.createEl("button", {
				cls: "chuk-chip" + (sel.has(tag.toLowerCase()) ? " is-active" : ""),
				text: "#" + tag,
			});
			chip.createSpan({ cls: "chuk-chip-count", text: String(n) });
			chip.addEventListener("click", () => this.toggleTag(tag));
		}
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
	}

	private renderList() {
		if (this.renderScope) this.removeChild(this.renderScope);
		this.renderScope = this.addChild(new Component());
		const scope = this.renderScope;

		const list = this.listEl;
		list.empty();
		const items = filterChuks(this.chuks, { query: this.query, tags: this.selected });
		if (!items.length) {
			list.createDiv({
				cls: "chuk-empty",
				text: this.chuks.length ? "No chuks match." : "No chuks yet. Type a thought above and press Enter.",
			});
			return;
		}
		const page = this.plugin.settings.pageSize || 150;
		const limit = Math.max(this.shown, page);
		this.shown = Math.min(limit, items.length);
		const showPaths = this.plugin.settings.source !== "note";
		for (const c of items.slice(0, this.shown)) this.renderCard(list, c, scope, showPaths);
		if (items.length > this.shown) {
			const more = list.createEl("button", {
				cls: "chuk-more",
				text: `Show more (${items.length - this.shown})`,
			});
			more.addEventListener("click", () => {
				this.shown += page;
				this.renderList();
			});
		}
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
		const body = row.createDiv({ cls: "chuk-body markdown-rendered" });
		void MarkdownRenderer.render(this.app, c.text, body, c.path, scope);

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
		if (showPath) {
			right.createSpan({ cls: "chuk-file", text: c.path.replace(/\.md$/, "").split("/").pop() ?? "" });
		}
		right.createSpan({
			cls: "chuk-date",
			text: shortDate(c.date),
			attr: {
				title:
					moment(c.date).format(c.dateSource === "marker" ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD") +
					(c.dateSource === "mtime" ? " (file modified)" : ""),
			},
		});

		card.addEventListener("click", (e) => {
			const t = e.target as HTMLElement;
			if (t.closest("a, input, button, .chuk-tag")) return;
			if (window.getSelection()?.toString()) return; // let people select text
			void this.plugin.openChuk(c, e.ctrlKey || e.metaKey);
		});
	}
}

function autosize(el: HTMLTextAreaElement) {
	el.style.height = "auto";
	el.style.height = Math.min(el.scrollHeight, 160) + "px";
}

class ChukModal extends Modal {
	constructor(app: App, private plugin: ChukPlugin) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		this.modalEl.addClass("chuk-modal");
		this.titleEl.setText("Chuk it");
		const input = contentEl.createEl("textarea", {
			cls: "chuk-modal-input",
			attr: { placeholder: "What's on your mind? (Enter to save, Shift+Enter for a new line)", rows: "3" },
		});
		const actions = contentEl.createDiv({ cls: "chuk-modal-actions" });
		const save = actions.createEl("button", { cls: "mod-cta", text: "Chuk it" });
		const go = async () => {
			if (!input.value.trim()) return;
			await this.plugin.addChuk(input.value);
			new Notice("Chuk'd");
			this.close();
		};
		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				void go();
			}
		});
		save.addEventListener("click", () => void go());
		window.setTimeout(() => input.focus(), 0);
	}

	onClose() {
		this.contentEl.empty();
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
			.setDesc("Where Chuk looks for bullets. Every top-level bullet becomes one card.")
			.addDropdown((d) =>
				d
					.addOption("note", "A single note")
					.addOption("folder", "A folder")
					.addOption("vault", "The whole vault")
					.setValue(s.source)
					.onChange(async (v) => {
						s.source = v as SourceMode;
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		new Setting(containerEl)
			.setName("Chuk note")
			.setDesc("Quick add puts new bullets at the top of this note's list. Also the source in single-note mode. Created if missing.")
			.addText((t) =>
				t.setPlaceholder("Chuk.md").setValue(s.notePath).onChange(async (v) => {
					s.notePath = v;
					await this.plugin.saveSettings();
				}),
			);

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

		new Setting(containerEl)
			.setName("Cards per page")
			.addText((t) =>
				t.setValue(String(s.pageSize)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (n > 0) {
						s.pageSize = n;
						await this.plugin.saveSettings();
					}
				}),
			);
	}
}
