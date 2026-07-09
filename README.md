# Simple Writer

A minimal, distraction-free Markdown writing app for macOS, built with [Tauri 2](https://tauri.app) and [CodeMirror 6](https://codemirror.net).

The idea: nothing on screen but your words. No preview pane, no toolbar, no sidebar — the window chrome itself fades away while you type.

## Features

- **Live inline Markdown** — headings render big, bold renders bold, and the raw syntax (`#`, `**`, `` ` ``, `-`, `>`) is hidden everywhere except the line your cursor is on.
- **Footnote support** — `[^1]` references render as superscripts; definitions are parsed via a custom Lezer extension.
- **Gentle typewriter scrolling** — your writing line never sinks below a comfort floor near the bottom of the window. Scrolling eases into place instead of snapping, and gets out of the way the moment you scroll by hand.
- **Auto-hiding chrome** — the title bar and traffic lights fade the moment you type, and slide back when your pointer reaches the top of the window.
- **Autosave** — documents on disk save silently a beat after you stop typing. A failed write is the only thing that gets loud (a native error dialog).
- **Never lose work** — closing a window with unsaved changes prompts with the platform's native Save / Discard / Cancel dialog; saved documents just save and close.
- **Native everything** — real macOS menu bar (with a live word/character count in the Window menu), native open/save panels, Open Recent, file associations for `.md`/`.markdown`/`.txt`, and one document per window.
- **Smart naming** — an untitled document is titled by its first line, which also becomes the suggested filename on first save.

## Development

Requires [Node.js](https://nodejs.org) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) (Rust, Xcode command-line tools).

```sh
npm install
npm run tauri dev
```

## Building

```sh
npm run tauri build
```

The bundled app lands in `src-tauri/target/release/bundle/`.

## Layout

| Path | What it is |
|---|---|
| `src/main.js` | App wiring: files, windows, menus, autosave |
| `src/editor.js` | CodeMirror editor setup |
| `src/live-markdown.js` | Inline rendering + syntax hiding |
| `src/footnote.js` | Footnote parser extension |
| `src/typewriter.js` | Typewriter scrolling |
| `src-tauri/` | Rust shell (window chrome, native dialogs, OS file-open events) |
