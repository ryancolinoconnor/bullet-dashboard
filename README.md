# Chuk

Every bullet is a little thing. Inspired by Mindchuk: Chuk shows each top-level
bullet in your notes as a small card in a feed, newest first.

Chuk is read-only: it never creates notes or adds text. The only edit it makes is
ticking a task checkbox on the source line.

- **Source** (settings): the whole vault (default), a folder, or a single note. Exclude folders
  with a comma-separated list.
- **Card sources** (settings): rules of folder + mode. The most specific folder wins (an exact
  note path beats any folder); notes no rule covers are left out. Modes:
  - *Bullets* (default rule, whole vault): each top-level bullet is a card.
  - *Paragraphs*: each blank-line-separated block is a card (headings and `---` also split).
  - *Whole note*: each note is one card, dated by frontmatter `created` (or `date`), else the
    file's creation time. Shows the note title and the first ~300 characters with a "more"
    button. Frontmatter tags become chips.
  Each card has a badge: the rule's label, else the folder name (whole-note mode), else the note
  name. Click a badge, or type `source:label`, to filter to it; `-source:label` hides it.
  Example for voice memos: folder `Murlivo`, mode *Whole note*, label `Voice memo`.
- **Current note only**: the file button next to search (or the command) limits the feed to
  the note you have open, and follows you as you switch notes.
- **Cards**: one per top-level bullet (nested bullets stay with their parent), rendered markdown,
  tag chips, short date, task checkbox. Click a card to jump to that line.
- **Order**: one flat stream, newest first, never grouped by day. Date = a
  `<!-- chuk:YYYY-MM-DDTHH:mm -->` marker if present (hidden on the card), else the nearest date
  heading above, else an inline `📅 2026-12-16` / `2026-12-16`, else the file's modified time.
- **Search** (filters on every keystroke; case-insensitive; every term must match):
  words, `"exact phrase"`, `#tag` or `tag:x` (`#a` also matches `#a/b`), `path:folder`,
  `file:name`, `source:label`, `is:task` / `is:done` / `is:open`, and `-term` to exclude. Tag chips add to the
  filter. The box shows the match count; Esc clears it.
- **Open**: ribbon icon or "Open feed in sidebar", "Open feed in new tab" (cards flow into a
  grid there), and **Chuk: Search** (bind a hotkey) to jump straight into the search box.
- **Compact cards** (setting, on by default): long bullets are clipped to a few lines.
- **Performance**: one scan when the feed first opens (files with no list items per Obsidian's
  metadata cache are skipped), a per-file cache, then only changed files are re-parsed.

## Develop

    npm install
    npm run typecheck && npm test && npm run build

Install: copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/chuk/`.
