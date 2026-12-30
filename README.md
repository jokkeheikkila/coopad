# coopad

A simple, private, real-time collaborative notepad with live Markdown preview and Mermaid diagrams. No accounts, no tracking, and no bloat.

Open the page to start a fresh note, then share the URL to write together instantly.

## Features

- **Private by design:** Your notes, piles, and boxes are encrypted right in your browser before they ever leave your device. The encryption key lives in the `#` part of the URL, which browsers never send to the server—so the server only stores unreadable encrypted data. Share either **Edit** or read-only **View** links, and optionally lock pads, piles, or boxes with a passphrase (PBKDF2-SHA-256 + nested AES-256-GCM). *(If you lose the full URL, data cannot be recovered.)*
- **Real-time collaboration:** Changes sync live across everyone viewing the same link, with automatic conflict merging and a gentle highlight showing text that others just added.
- **Live Markdown & Mermaid diagrams:** Toggle a synchronized side-by-side Markdown preview on desktop (`Alt+M`) or full-screen preview on mobile and tablets, build or render custom SVG flowcharts and sequence diagrams (`Alt+D`), and export notes as `.md` or rendered `.pdf`.
- **Piles (`/pile`):** Group new or existing pad links in a shared, end-to-end encrypted collapsible & resizable side drawer—complete with live sync, inline renaming, drag-to-reorder, passphrase locking, and full-screen mobile switching.
- **Boxes (`/box`):** Organize new or existing pile links in a shared, end-to-end encrypted container (Pad → Pile → Box) with a resizable split view, Active/Archived tabs, multi-select tag filtering, inline renaming, drag-to-reorder, read-only View sharing, and passphrase locking.
- **Distraction-free notepad:** Full-page editor with word wrap (on by default, toggleable), warm light and dark themes, column/area selection, and line move/duplicate shortcuts.
- **Tiny & self-hostable:** Built with Rust, SQLite, and plain HTML/CSS/JS (zero frontend dependencies). Runs in a ~2 MB Docker image using under 1 MB of RAM at idle.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+S` | Save pad as `.md` |
| `Alt+P` | Save pad as `.pdf` |
| `Alt+S` | Copy private share link |
| `Alt+N` | Open a new blank pad |
| `Alt+M` | Toggle Markdown preview |
| `Alt+D` | Insert or edit Mermaid diagram |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Shift+Alt+Arrows` / `Alt`+Drag | Column / area selection |
| `Ctrl+Shift+↑` / `↓` | Move current or selected line(s) |
| `Ctrl+Shift+D` | Duplicate line or selection |

## Running Locally

### With Docker

Open `http://localhost:3000` (browsers require `localhost` or HTTPS for built-in encryption):

```bash
docker compose up -d --build
```

### Without Docker (Rust)

```bash
DATA_DIR=./data cargo run
```

### Tests

```bash
cargo test
node tests/frontend_tests.mjs
```

## Optional Backups (Backblaze B2)

`coopad` includes an optional [Litestream](https://litestream.io/) setup for continuous SQLite backups to Backblaze B2:

1. Create a private Backblaze B2 bucket with its lifecycle rule set to *"Keep only the last version of the file"*.
2. Copy `.env.example` to `.env` and fill in your bucket and key details.
3. Start with backups enabled:
   ```bash
   docker compose --profile backup up -d
   ```
4. To restore onto a new server:
   ```bash
   docker compose run --rm litestream restore -if-replica-exists /data/coopad.db
   ```
5. To make a one-off local backup file at any time:
   ```bash
   docker exec coopad /coopad --backup /data/coopad.db /data/snapshot.db
   ```
6. To inspect aggregate database stats (pad, pile, and box counts, average/max size, activity, disk usage):
   ```bash
   docker exec coopad /coopad --stats
   ```
