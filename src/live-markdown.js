// The one trick this editor does: render Markdown inline, but only reveal the
// raw syntax (#, **, `, -, > …) on the line(s) the cursor is currently on.
//
// It works by walking the CodeMirror/Lezer syntax tree over the visible range
// and emitting two kinds of decorations:
//   • styling marks/lines  -> make headings big, bold text bold, etc.
//   • "replace" decorations -> hide the syntax characters on inactive lines.
import { Decoration, WidgetType, ViewPlugin } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

// Renders a real bullet in place of a hidden "-" / "*" / "+" list marker.
class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-bullet";
    span.textContent = "•";
    return span;
  }
}

// Renders a real checkbox in place of a hidden "[ ]" / "[x]" task marker.
// Clicking it toggles the marker in the document.
class CheckboxWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }
  eq(other) {
    return other.checked === this.checked;
  }
  toDOM(view) {
    const box = document.createElement("span");
    box.className = "cm-task" + (this.checked ? " cm-task-done" : "");
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", this.checked ? "true" : "false");
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // Resolve the marker's live position rather than trusting a captured
      // offset — decorations are rebuilt on every change, but a stale widget
      // could otherwise edit the wrong spot.
      const pos = view.posAtDOM(box);
      const raw = view.state.doc.sliceString(pos, pos + 3);
      const next = /\[[xX]\]/.test(raw) ? "[ ]" : "[x]";
      view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

const HIDE = Decoration.replace({});
const BULLET = Decoration.replace({ widget: new BulletWidget() });
const isChecked = (text) => /\[[xX]\]/.test(text);

// Lines touched by any selection range are "active" -> show their raw syntax.
function activeLineSet(state) {
  const set = new Set();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let n = first; n <= last; n++) set.add(n);
  }
  return set;
}

function computeDecorations(view) {
  const { state } = view;
  const active = activeLineSet(state);
  const isActive = (pos) => active.has(state.doc.lineAt(pos).number);
  // True if the cursor sits on any line within [from, to] — used so that being
  // anywhere inside a fenced code block reveals its ``` fences.
  const rangeActive = (from, to) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    for (let n = first; n <= last; n++) if (active.has(n)) return true;
    return false;
  };
  const decos = [];

  // Apply a line-level class to every line spanned by [from, to].
  const lineClass = (from, to, cls) => {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      decos.push(Decoration.line({ class: cls }).range(line.from));
      if (line.to + 1 > to) break;
      pos = line.to + 1;
    }
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;

        // ---- block-level styling (always on) ----
        if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
          const level = name.slice(-1);
          const line = state.doc.lineAt(node.from);
          decos.push(Decoration.line({ class: `cm-md-h cm-md-h${level}` }).range(line.from));
        } else if (name === "Blockquote") {
          lineClass(node.from, node.to, "cm-md-quote");
        } else if (name === "FencedCode" || name === "CodeBlock") {
          lineClass(node.from, node.to, "cm-md-codeline");
        } else if (name === "HorizontalRule") {
          const line = state.doc.lineAt(node.from);
          decos.push(Decoration.line({ class: "cm-md-hr" }).range(line.from));
        } else if (name === "Task") {
          if (isChecked(state.doc.sliceString(node.from, node.from + 3)))
            lineClass(node.from, node.to, "cm-md-task-done");
        } else if (name === "FootnoteDefinition") {
          lineClass(node.from, node.to, "cm-md-fn-def");
        }

        // ---- inline styling (always on) ----
        if (name === "StrongEmphasis")
          decos.push(Decoration.mark({ class: "cm-md-strong" }).range(node.from, node.to));
        else if (name === "Emphasis")
          decos.push(Decoration.mark({ class: "cm-md-em" }).range(node.from, node.to));
        else if (name === "Strikethrough")
          decos.push(Decoration.mark({ class: "cm-md-strike" }).range(node.from, node.to));
        else if (name === "InlineCode")
          decos.push(Decoration.mark({ class: "cm-md-code" }).range(node.from, node.to));
        else if (name === "Link" || name === "Image")
          decos.push(Decoration.mark({ class: "cm-md-link" }).range(node.from, node.to));
        else if (name === "FootnoteReference")
          decos.push(Decoration.mark({ class: "cm-md-fn" }).range(node.from, node.to));
        else if (name === "FootnoteLabel" && node.node.parent && node.node.parent.name === "FootnoteDefinition")
          decos.push(Decoration.mark({ class: "cm-md-fn-marker" }).range(node.from, node.to));

        // ---- fenced code fences: hide the ```lang / ``` unless the cursor is
        //      somewhere inside the block (block-level, not line-level) ----
        if (
          name === "CodeInfo" ||
          (name === "CodeMark" && node.node.parent && node.node.parent.name === "FencedCode")
        ) {
          const block = node.node.parent;
          if (!rangeActive(block.from, block.to)) decos.push(HIDE.range(node.from, node.to));
          return;
        }

        // ---- syntax hiding (skip the active line so it stays editable) ----
        if (isActive(node.from)) return;

        if (name === "HeaderMark" || name === "QuoteMark") {
          // also swallow the single space after the marker
          let end = node.to;
          if (state.doc.sliceString(end, end + 1) === " ") end += 1;
          if (end > node.from) decos.push(HIDE.range(node.from, end));
        } else if (name === "EmphasisMark" || name === "StrikethroughMark" || name === "LinkMark") {
          decos.push(HIDE.range(node.from, node.to));
        } else if (name === "HorizontalRule") {
          decos.push(HIDE.range(node.from, node.to));
        } else if (name === "ListMark") {
          const item = node.node.parent;
          const list = item && item.parent;
          // Task items hide the "-" entirely; the checkbox stands in for it.
          if (item && item.getChild("Task")) decos.push(HIDE.range(node.from, node.to));
          else if (list && list.name === "BulletList") decos.push(BULLET.range(node.from, node.to));
          // ordered lists keep their numbers
        } else if (name === "TaskMarker") {
          decos.push(
            Decoration.replace({
              widget: new CheckboxWidget(isChecked(state.doc.sliceString(node.from, node.to))),
            }).range(node.from, node.to)
          );
        } else if (name === "FootnoteMark") {
          decos.push(HIDE.range(node.from, node.to));
        } else if (name === "CodeMark") {
          // hide inline backticks, but keep fenced ``` lines visible
          if (node.node.parent && node.node.parent.name === "InlineCode")
            decos.push(HIDE.range(node.from, node.to));
        } else if (name === "URL") {
          const parent = node.node.parent;
          if (parent && (parent.name === "Link" || parent.name === "Image"))
            decos.push(HIDE.range(node.from, node.to));
        }
      },
    });
  }

  return Decoration.set(decos, true);
}

export const liveMarkdown = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = computeDecorations(view);
    }
    update(update) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = computeDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);
