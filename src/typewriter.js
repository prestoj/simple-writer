// Gentle typewriter scrolling.
//
// The naive version (snap the caret to the exact vertical center on every edit)
// feels jarring: it moves even when you didn't need it to, and it teleports.
// Instead we keep a comfort *floor* — your writing line is simply never allowed
// to sink below `floor` of the window height. So:
//   • editing anywhere in the upper/middle of the screen moves nothing;
//   • only once your line drops past the floor do we scroll, and only enough to
//     lift it back to the floor (not all the way to center);
//   • the motion eases over a few frames so it's trackable;
//   • and the moment you scroll by hand, we get out of the way completely.
// The big bottom padding in the editor theme (45vh) is what gives the line room
// to stay at the floor even near the end of the document.
import { EditorView } from "@codemirror/view";

export function typewriterScroll({ floor = 0.62 } = {}) {
  let targetTop = null; // desired scrollTop while a glide is in progress
  let raf = 0;

  function stop() {
    targetTop = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  // Ease scrollTop toward targetTop, a quarter of the remaining distance per
  // frame: fast at first, decelerating in — smooth without feeling sluggish.
  function glide(view) {
    if (targetTop === null) return void (raf = 0);
    const scroller = view.scrollDOM;
    const diff = targetTop - scroller.scrollTop;
    if (Math.abs(diff) < 0.5) {
      scroller.scrollTop = targetTop;
      targetTop = null;
      raf = 0;
      return;
    }
    scroller.scrollTop += diff * 0.25;
    raf = requestAnimationFrame(() => glide(view));
  }

  return [
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return; // only react to writing, never to clicks/arrows
      const view = update.view;
      // Defer a frame so layout (and the caret's new position) is settled.
      requestAnimationFrame(() => {
        const head = view.state.selection.main.head;
        const coords = view.coordsAtPos(head);
        if (!coords) return;
        const scroller = view.scrollDOM;
        const rect = scroller.getBoundingClientRect();
        const caretY = coords.top - rect.top; // caret's distance from top of the viewport
        const floorPx = rect.height * floor;
        if (caretY <= floorPx) return; // still above the floor — leave the view alone

        const max = scroller.scrollHeight - scroller.clientHeight;
        targetTop = Math.min(max, scroller.scrollTop + (caretY - floorPx));
        if (!raf) raf = requestAnimationFrame(() => glide(view));
      });
    }),
    // The moment you scroll by hand, abandon any in-progress glide so the view
    // never fights you for control. Typing again re-arms it.
    EditorView.domEventHandlers({ wheel: stop }),
  ];
}
