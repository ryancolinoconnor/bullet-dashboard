# Chuk

Every bullet is a little thing. Inspired by Mindchuk: Chuk shows each top-level
bullet in your notes as a small card in a feed, newest first.

- **Source** (settings): one note (default `Chuk.md`, created if missing), a folder, or the whole vault.
- **Cards**: rendered markdown, tag chips, short date, task checkbox (edits the source line).
  Click a card to jump to that line. Nested bullets stay with their parent.
- **Date**: the quick-add marker `<!-- chuk:YYYY-MM-DDTHH:mm -->` (hidden on the card), else the nearest date heading above the bullet (`## 2026-12-16`, `## Dec 16, 2026`, …),
  else an inline `📅 2026-12-16` / `2026-12-16`, else the file's modified time.
- **Filter**: search box plus tag chips (multi-select, AND; `#a` also matches `#a/b`).
- **Quick add**: the box at the top of the feed or the command **Chuk it**. Inserts
  `- text <!-- chuk:YYYY-MM-DDTHH:mm -->` as the first list item of the Chuk note: one flat
  list, newest first, no date headings. The feed is a single stream, never grouped by day.

## Develop

    npm install
    npm run typecheck && npm test && npm run build

Install: copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/chuk/`.
