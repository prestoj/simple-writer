// A small @lezer/markdown extension that teaches the parser about footnotes,
// which aren't part of CommonMark or GFM. Two constructs:
//   • inline reference:  some claim.[^1]
//   • block definition:  [^1]: the supporting text
//
// We only emit syntax nodes here; all the live-rendering (superscript refs,
// hidden markers, dimmed definitions) lives in live-markdown.js, same as the
// built-in Markdown nodes.
//
// Node shape:
//   FootnoteReference  -> FootnoteMark "[^", FootnoteLabel "1", FootnoteMark "]"
//   FootnoteDefinition -> FootnoteMark "[^", FootnoteLabel "1", FootnoteMark "]:",
//                         <inline content>

const OPEN = 91; // [
const CARET = 94; // ^
const CLOSE = 93; // ]

// Footnote labels: at least one char, no whitespace, no brackets.
const labelChar = (code) =>
  code !== CLOSE && code !== OPEN && code > 32 && code !== 127;

export const Footnote = {
  defineNodes: [
    "FootnoteReference",
    { name: "FootnoteDefinition", block: true },
    "FootnoteMark",
    "FootnoteLabel",
  ],

  parseInline: [
    {
      name: "FootnoteReference",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== OPEN || cx.char(pos + 1) !== CARET) return -1;
        let label = pos + 2;
        let end = label;
        while (end < cx.end && labelChar(cx.char(end))) end++;
        // need a non-empty label terminated by a closing bracket
        if (end === label || cx.char(end) !== CLOSE) return -1;
        const close = end + 1;
        return cx.addElement(
          cx.elt("FootnoteReference", pos, close, [
            cx.elt("FootnoteMark", pos, label),
            cx.elt("FootnoteLabel", label, end),
            cx.elt("FootnoteMark", end, close),
          ])
        );
      },
    },
  ],

  parseBlock: [
    {
      name: "FootnoteDefinition",
      before: "LinkReference",
      parse(cx, line) {
        const m = /^\[\^([^\]\s]+)\]:/.exec(line.text.slice(line.pos));
        if (!m) return false;
        const from = cx.lineStart + line.pos;
        const labelEnd = from + 2 + m[1].length;
        const markEnd = from + m[0].length; // through "]:"
        const lineEnd = cx.lineStart + line.text.length;

        const contentText = line.text.slice(line.pos + m[0].length);
        const inline = cx.parser.parseInline(contentText, markEnd);

        cx.addElement(
          cx.elt("FootnoteDefinition", from, lineEnd, [
            cx.elt("FootnoteMark", from, from + 2),
            cx.elt("FootnoteLabel", from + 2, labelEnd),
            cx.elt("FootnoteMark", labelEnd, markEnd),
            ...inline,
          ])
        );
        cx.nextLine();
        return true;
      },
    },
  ],
};
