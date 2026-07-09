import { keymap } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { createEditor } from "./editor.js";

// Tauri APIs are only present inside the app window (not a plain browser).
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let dialog = null;
let fs = null;
let appWindow = null;
let invoke = null;
if (inTauri) {
  dialog = await import("@tauri-apps/plugin-dialog");
  fs = await import("@tauri-apps/plugin-fs");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  appWindow = getCurrentWindow();
  ({ invoke } = await import("@tauri-apps/api/core"));
}

let currentPath = null;
let dirty = false;
let view;
let autosaveTimer = null;

function baseName(p) {
  return p ? p.split("/").pop() : "Untitled";
}

// The filename shows in two places: the OS window title (used by Mission Control,
// window menus, etc.) and the centered in-window label. Unsaved state rides as a
// "•" on that label; a genuine save *failure* — the one real risk to your work —
// is loud instead, a native error dialog (see saveFile).
const filenameBtn = document.getElementById("filename-btn");

// The first non-empty line of the document, trimmed. Shared by the title bar
// (which previews it while the file is unsaved) and the save panel's suggested
// filename, so what you see up top is what the file gets called.
function firstContentLine() {
  const doc = view.state.doc;
  for (let i = 1; i <= Math.min(doc.lines, 200); i++) {
    const text = doc.line(i).text.trim();
    if (text) return text;
  }
  return "";
}

// What to show in the title bar — always just a name, never a state. A saved
// file shows its filename; a never-saved one has no name yet, so we preview what
// it would be called (its first line), falling back to "New File" while blank.
function displayName() {
  if (currentPath) return baseName(currentPath);
  const line = firstContentLine().replace(/^#+\s*/, "").trim();
  if (!line) return "New File";
  return line.length > 45 ? line.slice(0, 45).trimEnd() + "…" : line;
}

function renderFilename() {
  filenameBtn.textContent = displayName();
}

async function refreshTitle() {
  const title = displayName();
  document.title = title;
  renderFilename();
  if (appWindow) await appWindow.setTitle(title);
}

function setDirty(value) {
  if (dirty !== value) {
    dirty = value;
    renderFilename(); // flip the unsaved "•" on the centered filename
  }
}

// ---- auto-hiding top chrome ----
// Writing should be nothing but text: the centered filename and the native
// traffic lights both fade away the moment you type, and slide back when the
// pointer reaches up into the title-bar strip. Hiding the real macOS buttons
// needs native help, hence the set_titlebar_visible command (see lib.rs).
const REVEAL_ZONE = 56; // px from the top that counts as "reaching for the bar"
let chromeHidden = false;
async function setChromeHidden(hidden) {
  if (chromeHidden === hidden) return; // only act on a real transition
  chromeHidden = hidden;
  if (!hidden) renderFilename(); // refresh the previewed first line before it fades in
  document.body.classList.toggle("chrome-hidden", hidden);
  if (invoke) {
    try {
      await invoke("set_titlebar_visible", { visible: !hidden });
    } catch (e) {
      console.error(e);
    }
  }
}
window.addEventListener("mousemove", (e) => {
  if (e.clientY <= REVEAL_ZONE) setChromeHidden(false);
});

// Clicking the filename goes straight to the native save panel, where you can
// name the file and pick where it lives — macOS's own document-save flow rather
// than a UI of our own.
filenameBtn.addEventListener("click", () => {
  saveFile(true).catch((err) => console.error(err));
});

// Once a document lives on disk, save it silently a beat after typing stops so
// the writer never has to think about losing work. Untitled buffers are left
// alone — autosaving them would mean popping a Save dialog unprompted.
function scheduleAutosave() {
  if (!fs || !currentPath) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    if (currentPath && dirty) saveFile(false).catch((e) => console.error(e));
  }, 1000);
}

// Ask what to do about a never-saved buffer with unsaved changes. Resolves to
// "save" | "discard" | "cancel". The prompt is the platform's own three-button
// alert raised from Rust (see prompt_unsaved_changes in lib.rs) — no in-app
// chrome to style. Cancel is the safe default: Esc, the close box, and any
// failure all map to it, so closing is never a silent commit either way. The
// one in-flight prompt is shared so repeat close clicks don't stack alerts.
let unsavedPrompt = null;
function askUnsavedChoice() {
  if (unsavedPrompt) return unsavedPrompt;
  unsavedPrompt = invoke("prompt_unsaved_changes")
    .catch(() => "cancel")
    .finally(() => {
      unsavedPrompt = null;
    });
  return unsavedPrompt;
}

// Gate any action that throws away the current buffer (New / Open / quit).
// Returns true if it's safe to proceed.
//
// A buffer that already lives on disk just saves silently — same as autosave,
// no prompt — and we proceed only if that write actually landed. An Untitled
// buffer has nowhere to save to without asking, so that's the one case we put
// up the native prompt: Save, Discard, or Cancel (back out and keep writing).
async function confirmReadyToDiscard() {
  if (!dirty) return true;
  if (currentPath) {
    await saveFile(false);
    return !dirty; // if the write failed, dirty is still set — hold the action
  }
  if (!fs) return true; // plain browser (dev) — can't persist, nothing to guard
  const choice = await askUnsavedChoice();
  if (choice === "cancel") return false;
  if (choice === "discard") return true;
  await saveFile(false); // Save… — opens the save-as picker
  return !dirty; // if the picker was canceled or the write failed, hold the action
}

function replaceDoc(text) {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

async function loadPath(path) {
  if (!fs) return;
  const text = await fs.readTextFile(path);
  currentPath = path;
  replaceDoc(text);
  setDirty(false);
  refreshTitle();
  await addRecent(path);
}

// A blank, never-saved buffer — the throwaway window you get on launch. Opening
// a file into one of these reuses it instead of leaving an empty window behind;
// anything with content or a path of its own gets a new window instead, so a
// file never quietly replaces work you can still see.
function isPristine() {
  return !currentPath && !dirty && view.state.doc.length === 0;
}

// Spawn a fresh document window. `search` is an optional query string the new
// window reads on startup (see the ?open handler) to load a file into itself.
async function openNewWindow(search = "") {
  if (!inTauri) return;
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const { LogicalPosition } = await import("@tauri-apps/api/dpi");
  const label = `win-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  // Offset the new window down-and-right of this one so both stay visible
  // instead of stacking exactly on top of each other (the default).
  let position;
  try {
    const factor = await appWindow.scaleFactor();
    const pos = (await appWindow.outerPosition()).toLogical(factor);
    position = new LogicalPosition(pos.x + 40, pos.y + 40);
  } catch {
    position = undefined;
  }

  new WebviewWindow(label, {
    url: "index.html" + search,
    title: "Untitled",
    width: 820,
    height: 720,
    minWidth: 480,
    minHeight: 320,
    ...(position ? { x: position.x, y: position.y } : {}),
    titleBarStyle: "overlay",
    hiddenTitle: true,
    focus: true,
  });
}

// Open a known path the least-surprising way: fill the current window if it's a
// pristine throwaway, otherwise hand the file to a new window of its own.
async function openOrReuse(path) {
  if (isPristine()) {
    try {
      await loadPath(path);
    } catch (e) {
      console.error(e);
      await removeRecent(path); // gone or unreadable — don't keep offering it
    }
    return;
  }
  await openNewWindow("?open=" + encodeURIComponent(path));
}

async function openFile() {
  if (!dialog || !fs) return;
  const selected = await dialog.open({
    multiple: false,
    filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
  });
  if (!selected) return;
  await openOrReuse(selected);
}

// On the first save there's no filename yet, so suggest one from the document's
// first non-empty line — the same text previewed in the title bar — with the
// markdown heading marks and any filename-illegal characters stripped off.
function suggestedFileName() {
  const name = firstContentLine()
    .replace(/^#+\s*/, "") // drop leading markdown heading hashes
    .replace(/[/\\:*?"<>|]/g, "") // strip characters that can't go in a filename
    .trim()
    .slice(0, 60)
    .trim();
  return `${name || "Untitled"}.md`;
}

async function saveFile(forceDialog = false) {
  if (!fs) return;
  let path = currentPath;
  if (!path || forceDialog) {
    if (!dialog) return;
    path = await dialog.save({
      defaultPath: currentPath ?? suggestedFileName(),
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
    });
    if (!path) return;
  }
  try {
    await fs.writeTextFile(path, view.state.doc.toString());
  } catch (e) {
    // A failed write is the one thing that breaks the "never lose work" promise,
    // so it has to be seen. Leave the buffer dirty (the next keystroke re-arms
    // autosave, so it retries on its own) and raise a loud native dialog.
    console.error(e);
    if (dialog) {
      await dialog.message("Your text is still here — try “Save As…” to a different location.", {
        title: "Couldn’t save the file",
        kind: "error",
      });
    }
    return;
  }
  currentPath = path;
  setDirty(false);
  refreshTitle();
  await addRecent(path);
}

// New means a new window now — a blank doc replacing whatever you were writing
// in place is exactly the surprise this app avoids. The current window, and its
// unsaved words, are left untouched. (In a plain browser there's no windowing,
// so fall back to clearing the buffer behind the usual discard guard.)
async function newFile() {
  if (inTauri) {
    await openNewWindow();
    return;
  }
  if (!(await confirmReadyToDiscard())) return;
  currentPath = null;
  replaceDoc("");
  setDirty(false);
  refreshTitle();
}

const run = (fn) => () => {
  Promise.resolve(fn()).catch((e) => console.error(e));
  return true;
};

// ---- live word / character count ----
// The count is tucked inside the Window menu rather than sitting out in the menu
// bar — present when you want it, invisible otherwise. The two items are kept
// current as you type so they're right whenever you open the menu; since they're
// out of sight until then, the refresh is lazily debounced to spare the IPC.
function countWords(text) {
  return (text.match(/\S+/g) || []).length;
}
function wordsLabel(n) {
  return `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;
}
function charsLabel(n) {
  return `${n.toLocaleString()} ${n === 1 ? "character" : "characters"}`;
}

let countTimer = null;
function scheduleCount() {
  clearTimeout(countTimer);
  countTimer = setTimeout(renderCount, 400);
}
function renderCount() {
  if (!countMenu) return; // menu not built yet (or plain browser) — nothing to update
  const text = view.state.doc.toString();
  Promise.all([
    countMenu.wordsItem.setText(wordsLabel(countWords(text))),
    countMenu.charsItem.setText(charsLabel(text.length)),
  ]).catch((e) => console.error(e));
}

// In the Tauri app the native menu owns these shortcuts (see buildMenu); binding
// them here too would double-fire. The keymap is the fallback for the plain
// browser (dev), where there's no menu bar.
const fileKeymap = Prec.highest(
  keymap.of([
    { key: "Mod-s", preventDefault: true, run: run(() => saveFile(false)) },
    { key: "Mod-Shift-s", preventDefault: true, run: run(() => saveFile(true)) },
    { key: "Mod-o", preventDefault: true, run: run(openFile) },
    { key: "Mod-n", preventDefault: true, run: run(newFile) },
  ])
);

view = createEditor({
  parent: document.getElementById("editor"),
  doc: "",
  onChange: () => {
    setDirty(true);
    setChromeHidden(true); // get the title bar out of the way while writing
    scheduleCount();
    scheduleAutosave();
  },
  extra: inTauri ? [] : [fileKeymap],
});

view.focus();
refreshTitle();

// Intercept the window close so a dirty buffer can be rescued before it's gone.
// Autosave means a saved-on-disk doc usually closes without a prompt at all.
if (appWindow) {
  appWindow.onCloseRequested(async (event) => {
    if (!dirty) return; // clean — let it close
    event.preventDefault();
    if (await confirmReadyToDiscard()) await appWindow.destroy();
  });
}

// ---- recent files ----
// Persisted in localStorage, which every window of the app shares, so the list
// survives restarts and reads the same in every window. Writes also fire a Tauri
// event so already-open windows refresh their menu live (storage events aren't
// reliable across separate webviews, so we don't lean on them).
const RECENTS_KEY = "recent-files";
const RECENTS_MAX = 10;

function loadRecents() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

async function writeRecents(list) {
  localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  await rebuildMenu();
  if (inTauri) {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("recents-changed");
  }
}

async function addRecent(path) {
  if (!path) return;
  const next = [path, ...loadRecents().filter((p) => p !== path)].slice(0, RECENTS_MAX);
  await writeRecents(next);
}

async function removeRecent(path) {
  await writeRecents(loadRecents().filter((p) => p !== path));
}

async function clearRecents() {
  await writeRecents([]);
}

// ---- native application menu ----
// Built per window with handlers bound to *this* window's document, then made
// the app menu whenever this window has focus — so File ▸ Save always acts on
// the window you're looking at. Rebuilt whenever the recents list changes so the
// Open Recent submenu stays current across every open window.
let currentMenu = null;
let windowFocused = true;
// Live references to the two count items inside the Window menu so renderCount
// can keep them current as you type. Rebuilt alongside the menu (see buildMenu).
let countMenu = null;
const act = (fn) => () => Promise.resolve(fn()).catch((e) => console.error(e));

async function buildOpenRecent(Submenu) {
  const recents = loadRecents();
  const items = recents.length
    ? recents.map((p) => ({ text: baseName(p), action: act(() => openOrReuse(p)) }))
    : [{ text: "No Recent Files", enabled: false }];
  return Submenu.new({
    text: "Open Recent",
    items: [
      ...items,
      { item: "Separator" },
      { text: "Clear Recent", enabled: recents.length > 0, action: act(clearRecents) },
    ],
  });
}

async function buildMenu() {
  const { Menu, Submenu, MenuItem } = await import("@tauri-apps/api/menu");

  // First submenu is the macOS app menu; the standard items keep About/Hide/Quit
  // working once we replace Tauri's default menu with our own.
  const appMenu = await Submenu.new({
    text: "Simple Writer",
    items: [
      { item: { About: { name: "Simple Writer" } } },
      { item: "Separator" },
      { item: "Services" },
      { item: "Separator" },
      { item: "Hide" },
      { item: "HideOthers" },
      { item: "ShowAll" },
      { item: "Separator" },
      { item: "Quit" },
    ],
  });

  const fileMenu = await Submenu.new({
    text: "File",
    items: [
      { text: "New Window", accelerator: "CmdOrCtrl+N", action: act(newFile) },
      { text: "Open…", accelerator: "CmdOrCtrl+O", action: act(openFile) },
      await buildOpenRecent(Submenu),
      { item: "Separator" },
      { item: "CloseWindow" },
      { item: "Separator" },
      { text: "Save", accelerator: "CmdOrCtrl+S", action: act(() => saveFile(false)) },
      { text: "Save As…", accelerator: "CmdOrCtrl+Shift+S", action: act(() => saveFile(true)) },
    ],
  });

  const editMenu = await Submenu.new({
    text: "Edit",
    items: [
      { item: "Undo" },
      { item: "Redo" },
      { item: "Separator" },
      { item: "Cut" },
      { item: "Copy" },
      { item: "Paste" },
      { item: "SelectAll" },
    ],
  });

  // The live word/character count rides at the top of the Window menu, kept up to
  // date by renderCount. Seed it from the current document so it reads correctly
  // the first time the menu is opened. Disabled because they're a readout, not
  // actions.
  const text = view.state.doc.toString();
  const wordsItem = await MenuItem.new({ text: wordsLabel(countWords(text)), enabled: false });
  const charsItem = await MenuItem.new({ text: charsLabel(text.length), enabled: false });
  countMenu = { wordsItem, charsItem };

  const windowMenu = await Submenu.new({
    text: "Window",
    items: [
      wordsItem,
      charsItem,
      { item: "Separator" },
      { item: "Minimize" },
      { item: "Maximize" },
      { item: "Separator" },
      { item: "BringAllToFront" },
    ],
  });

  return Menu.new({ items: [appMenu, fileMenu, editMenu, windowMenu] });
}

async function rebuildMenu() {
  if (!inTauri) return;
  currentMenu = await buildMenu();
  if (windowFocused) await currentMenu.setAsAppMenu();
}

// ---- startup: install the menu, sync recents, and open a passed-in file ----
if (inTauri) {
  const { listen } = await import("@tauri-apps/api/event");
  await listen("recents-changed", () => rebuildMenu());

  if (appWindow) {
    appWindow.onFocusChanged(({ payload: focused }) => {
      windowFocused = focused;
      if (focused && currentMenu) currentMenu.setAsAppMenu();
    });
  }

  await rebuildMenu();

  // A window spawned to hold a specific file (New Window passes no path; Open in
  // a non-pristine window passes one here) loads it on startup.
  const openParam = new URLSearchParams(location.search).get("open");
  if (openParam) {
    try {
      await loadPath(openParam);
    } catch (e) {
      console.error(e);
      await removeRecent(openParam);
    }
  }

  // Files handed to us by the OS — double-click, Spotlight, "Open With…" — are
  // queued natively (see PendingFiles in lib.rs) and routed through the same
  // openOrReuse path as the in-app Open command. We drain once on startup (to
  // catch a cold launch, where the file is queued before this code runs) and
  // again whenever the native side signals a fresh open on the running app.
  const { invoke } = await import("@tauri-apps/api/core");
  async function drainPendingFiles() {
    try {
      const paths = await invoke("take_pending_files");
      for (const p of paths) await openOrReuse(p);
    } catch (e) {
      console.error(e);
    }
  }
  await listen("open-file-pending", () => drainPendingFiles());
  // A window opened to hold a specific file already has its job; let the plain
  // launch window own the cold-start drain so a queued file doesn't double-open.
  if (!openParam) await drainPendingFiles();
}
