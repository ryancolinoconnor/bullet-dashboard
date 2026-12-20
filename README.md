# Bullet Dashboard

Every bullet is a little card. Bullet Dashboard shows each top-level bullet in your notes
(or each paragraph, or each whole note, per folder) as a small card in one fast,
searchable feed. Flip to **Tasks** to see just your tasks, and sort by **newest date** or
**last edited**.

![Cards in the normal grid, with group outlines drawn around each parent bullet's child cards](docs/group-outlines.png)

*Group outlines (0.8.2): each sub-bullet is its own card, and a parent bullet's cards get one connected outline, even when they wrap onto the next row.*

It only writes in two places: ticking a task checkbox on the source line, and the
**Add a thought** box, which appends what you type to today's daily note. It never changes or
deletes existing text.

> Renamed in 0.6.0. The plugin id changed to `bullet-dashboard`, so settings from the old
> plugin don't carry over: set your card sources again, then you can disable and delete the
> old plugin.

## Install

**With BRAT:** install [BRAT](https://github.com/TfTHacker/obsidian42-brat), then
*BRAT: Add a beta plugin for testing* and enter `ryancolinoconnor/bullet-dashboard`.

**By hand:** download `main.js`, `manifest.json` and `styles.css` from the
[latest release](https://github.com/ryancolinoconnor/bullet-dashboard/releases/latest) into
`<vault>/.obsidian/plugins/bullet-dashboard/`, then enable it in Settings > Community plugins.

## Features

- **Add a thought**: a second input under search. Type and press Enter: `- your text` is
  appended as a new bullet at the end of today's daily note, and the new card jumps to the top
  of the feed. The note's folder, date format and template come from the core **Daily notes**
  plugin settings (default format `YYYY-MM-DD` at the vault root). If today's note doesn't
  exist it is created, from the template if one is set (`{{title}}`, `{{date}}`, `{{time}}`,
  `{{date:FMT}}` are filled in). The write is an atomic append via `vault.process`, adding a
  newline first only if the note doesn't end with one. The box is cleared and keeps focus, so
  you can keep typing. Esc clears it.
- **Header**: search box, a current-note button, and one row of small toggles:
  - **All / Tasks**: Tasks shows only task bullets, with **Open / Done / Any** next to it.
  - **Newest / Edited**: sort by the card's date or by when you last edited it.
  - Tag chips (most used first) to filter by tag.
- **Cards**: rendered markdown, tag pills, a source badge, a short date and a task checkbox.
  Tasks get a green stripe, whole-note cards (e.g. voice memos) a purple one. Click a card to
  jump to that line.
- **Source** (settings): the whole vault (default), a folder, or a single note.
- **Excluded folders** (settings, empty by default): one folder per line, or pick one from the
  autocomplete box under it. Cards in those folders and all their subfolders never show in the
  feed, search results, tag chips or counts. Two kinds of entry:
  - a plain name with no `/` (e.g. `agent-kb`) hides every folder with exactly that name, at any
    depth: `agent-kb/…`, `Notes/agent-kb/…`, `A/B/agent-kb/…`;
  - an entry with a `/` (e.g. `Archive/Old`) is a path from the vault root and hides only that
    folder.

  Matching uses whole folder names (`agent-kb` never hides `agent-kb-old/…`, `voice` never hides
  `voice-notes/…`) and ignores case and leading/trailing slashes. To look inside
  one anyway, search `path:folder` (e.g. `path:voice`); a negated `-path:` doesn't reveal it.
  Changes apply instantly (no re-scan): excluded notes are still indexed, then filtered out
  before search. An old comma-separated exclude list is migrated into this setting.
- **Card sources** (settings): rules of folder + mode. The most specific folder wins (an exact
  note path beats any folder); notes no rule covers are left out. Modes:
  - *Bullets* (default rule, whole vault): each top-level bullet is a card.
  - *Paragraphs*: each blank-line-separated block is a card (headings and `---` also split).
  - *Whole note*: each note is one card, dated by frontmatter `created` (or `date`), else the
    file's creation time. Shows the note title and the first ~300 characters with a "more"
    button. Frontmatter tags become chips.
  Each card has a badge: the rule's label, else the folder name (whole-note mode), else the note
  name. Click a badge, or type `source:label`, to filter to it; `-source:label` hides it.
  Example for voice memos: folder `Voice memos`, mode *Whole note*, label `Voice memo`.
- **Voice memos** (e.g. Murlivo): a note with an audio link or embed (`[Audio](….ogg)`,
  `![[….m4a]]`) or an `audio:` frontmatter key is read as a voice memo in every mode. Its card is
  just the spoken text: the frontmatter, the auto title (the "# First words…" heading) and the
  audio line are left out, and the transcript's paragraphs stay in one card. It's dated by
  frontmatter `created`. A note holding several recordings gives one card per recording.
- **Current note only**: the file button next to search (or the command) limits the feed to
  the note you have open, and follows you as you switch notes.
- **Date** (Newest sort): a `<!-- bd:YYYY-MM-DDTHH:mm -->` marker if present (hidden on the
  card), else the nearest date heading above, else an inline `📅 2026-12-16` / `2026-12-16`,
  else the file's modified time. One flat stream, never grouped by day.
- **Last edited** (Edited sort): Obsidian only records when a *file* changed, so Bullet
  Dashboard stamps each card itself. While the plugin is running, any bullet whose text
  (or task checkbox) changes, or that is new, is stamped with the current time. Stamps are
  keyed by note + a hash of the bullet's content, so moving a bullet to another line keeps its
  stamp, and renaming a note carries its stamps along. Bullets that were never seen changing
  fall back to their note's modified time. Stamps are saved in the plugin's `data.json` a few
  seconds after you stop typing. Caveats: edits made while Obsidian was closed (or synced in
  from another device before startup) only get the note's modified time; two identical bullets
  in one note share a stamp.
- **Search** (filters on every keystroke; case-insensitive; every term must match):
  words, `"exact phrase"`, `#tag` or `tag:x` (`#a` also matches `#a/b`), `path:folder`,
  `file:name`, `source:label`, `is:task` / `is:done` / `is:open`, and `-term` to exclude. The
  box shows the match count; Esc clears it.
- **Commands**: *Open feed in sidebar*, *Open feed in new tab* (cards flow into a grid there),
  *Focus search* and *Focus add* (bind hotkeys), *Show tasks*, *Show all cards*, *Toggle sort (newest date / last
  edited)*, *Toggle current note only*.
- **Compact cards** (setting, on by default): long bullets are clipped and fade out at the bottom.
- **Card max lines** (setting, 3–30, default 10): how tall a compact card can get before it is
  clipped. Long file cards also preview more text when this is higher.
- **Resize a card**: hover a card and drag the small grip on its bottom edge to make that card
  taller or shorter (at least about 2 lines, no upper limit). Double-click the grip to go back
  to Card max lines. Works with mouse and touch (on touch screens the grip stays faintly
  visible). Sizes are remembered per card in the plugin's data, keyed by note and card content,
  so moving a bullet to another line keeps its size. Editing the bullet's text resets it.
- **Open on startup** (setting, off by default) with **Startup location** (Main tab or Right
  sidebar): opens the dashboard by itself when Obsidian starts. If Obsidian already restored a
  dashboard from your last session, that one is shown instead of opening a second copy. A main
  tab opens next to the note you had open and never replaces it.
- **Groups** (Group outlines setting, on by default): a top-level bullet with bullets indented
  one level under it is not a card itself. Each of those child bullets is its own full card (with
  its own nested bullets, task tick, tags, resize grip, edit time and click-to-open), and the
  parent is drawn as a thin outline around them, in a colour hashed from the note path and the
  parent bullet's line, with the parent's text as a small tag hanging from the outline's top-left
  (click it to open the parent, tick it if it's a task). The child cards sit in the normal grid,
  next to each other and flowing across rows like any other cards; the outline is drawn afterwards
  around wherever they landed, so a group never takes a row of its own. Child cards inherit the parent's tags, and a search that matches the
  parent's text shows the whole group. A group sorts where its best child sorts; inside it,
  children keep note order. Counts count cards. Turn the setting off to show the same child
  cards loose in the feed. Bullets with no children stay ordinary cards.
- **Performance**: one scan when the feed first opens (files with no list items per Obsidian's
  metadata cache are skipped), a per-file cache, then only changed files are re-parsed. Tested
  with 32,000 synthetic bullets.

## Develop

    npm install
    npm run typecheck && npm test && npm run build

Release: bump `manifest.json`, `package.json` and `versions.json`, build, then create a GitHub
release whose tag equals the manifest version (no `v`) with `main.js`, `manifest.json` and
`styles.css` attached. `.github/workflows/release.yml` also builds and attaches them on tag push.

## License

MIT
