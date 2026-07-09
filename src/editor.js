import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { liveMarkdown } from "./live-markdown.js";
import { typewriterScroll } from "./typewriter.js";
import { Footnote } from "./footnote.js";

// Editor-scoped styling. Colors come from CSS variables so the whole thing
// follows the OS light/dark setting (see style.css).
const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--fg)",
    fontSize: "18px",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-body)",
    lineHeight: "1.75",
    overflowX: "hidden",
    fontOpticalSizing: "auto",
    textRendering: "optimizeLegibility",
  },
  ".cm-content": {
    maxWidth: "40rem",
    margin: "0 auto",
    padding: "44px 32px 45vh",
    caretColor: "var(--caret)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--caret)", borderLeftWidth: "2px" },
  // Selection uses the browser's native highlight so it hugs the text like a
  // normal document; drawSelection() would paint full-line blocks in its own
  // (un-themed) color, which clashed with the warm palette.
  "::selection": { backgroundColor: "var(--selection)" },
});

export function createEditor({ parent, doc = "", onChange, extra = [] }) {
  const state = EditorState.create({
    doc,
    extensions: [
      history(),
      EditorView.lineWrapping,
      markdown({
        base: markdownLanguage,
        codeLanguages: languages,
        addKeymap: true,
        extensions: [Footnote],
      }),
      liveMarkdown,
      typewriterScroll(),
      baseTheme,
      ...extra,
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChange?.(u.state);
      }),
    ],
  });
  return new EditorView({ state, parent });
}
