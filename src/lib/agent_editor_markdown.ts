import { hasModifier } from "./shortcuts";
import { insertNewlineKeepIndent } from "@codemirror/commands";
import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { countColumn, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";

type MarkdownNode = ReturnType<typeof syntaxTree>["topNode"];
const listKinds = new Set(["BulletList", "OrderedList"]);
const bullets = ["•", "◦", "▪"];
const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false });

function ancestor(node: MarkdownNode | null, name: string) {
  while (node && node.name !== name) node = node.parent;
  return node;
}

function nodeAt(state: EditorState, pos: number, name: string) {
  const tree = syntaxTree(state);
  return ancestor(tree.resolveInner(pos, -1), name) ?? ancestor(tree.resolveInner(pos, 1), name);
}

export function inMarkdownCode(state: EditorState, pos: number) {
  if (nodeAt(state, pos, "InlineCode") || nodeAt(state, pos, "FencedCode")) return true;

  // An unfinished inline span is plain text to the parser, but still needs literal @/$ while typing.
  const line = state.doc.lineAt(pos);
  const prefix = state.sliceDoc(line.from, pos);
  for (const match of prefix.matchAll(/(\\*)(`+)/g)) {
    const escaped = match[1].length % 2;
    const start = line.from + match.index + match[1].length + escaped;
    if (match[2].length > escaped && !nodeAt(state, start, "InlineCode")) return true;
  }
  return false;
}

function listMarker(state: EditorState, item: MarkdownNode | null) {
  const mark = item?.getChild("ListMark");
  if (!mark) return undefined;
  const line = state.doc.lineAt(mark.from);
  const before = state.sliceDoc(line.from, mark.from);
  const after = /^[ \t]+/.exec(state.sliceDoc(mark.to, line.to))?.[0];
  if (/\S/.test(before) || !after) return undefined;
  return { mark, line, before, after, text: state.sliceDoc(mark.from, mark.to) };
}

function previousListItem(item: MarkdownNode) {
  if (item.prevSibling?.name === "ListItem") return item.prevSibling;
  const previous = item.parent?.prevSibling;
  return previous && listKinds.has(previous.name) ? previous.lastChild : null;
}

function moveListItem(view: EditorView, item: MarkdownNode, outdent: boolean) {
  const { state } = view;
  const marker = listMarker(state, item);
  if (!marker) return false;
  const column = countColumn(marker.before, 4);
  const adjacent = listMarker(state, outdent ? ancestor(item.parent, "ListItem") : previousListItem(item));
  if (!outdent && !adjacent) return false;
  const indent = adjacent ? countColumn(adjacent.before, 4)
    + (outdent ? 0 : countColumn(adjacent.text + adjacent.after, 4)) : 0;
  if (outdent ? indent >= column : indent <= column) return false;

  const changes = [];
  for (let number = marker.line.number, last = state.doc.lineAt(item.to).number; number <= last; number++) {
    const line = state.doc.line(number);
    if (number > marker.line.number && !line.text.trim()) continue;
    const prefix = /^[ \t]*/.exec(line.text)![0];
    const size = Math.max(0, countColumn(prefix, 4) + indent - column);
    changes.push({ from: line.from, to: line.from + prefix.length, insert: " ".repeat(size) });
  }
  view.dispatch({ changes, scrollIntoView: true, userEvent: "input.indent" });
  return true;
}

export function editMarkdownOnKeyDown(event: KeyboardEvent, view: EditorView, sendWithModifier: boolean, send: () => void) {
  if (view.state.readOnly || view.composing || event.isComposing || event.keyCode === 229 || event.altKey) return false;
  if (!["Enter", "Tab", "Backspace"].includes(event.key)) return false;
  const modified = hasModifier(event);
  if (modified && event.key !== "Enter") return false;

  const { state } = view;
  const selection = state.selection.main;
  // The parser normally stays ahead of the viewport. Give it a small budget if the cursor just moved.
  ensureSyntaxTree(state, state.doc.lineAt(selection.to).to, 5);
  const fence = nodeAt(state, selection.from, "FencedCode");
  const item = fence ? null : nodeAt(state, selection.from, "ListItem");
  const marker = listMarker(state, item);
  const inItem = !!(item && marker && selection.to <= item.to);

  if (event.key === "Tab") return !!(item && inItem && moveListItem(view, item, event.shiftKey));
  if (event.key === "Backspace") {
    if (!marker || !selection.empty || selection.head !== marker.mark.to + marker.after.length) return false;
    if (item && ancestor(item.parent, "ListItem")) return moveListItem(view, item, true);
    view.dispatch({ changes: { from: marker.line.from, to: selection.head }, userEvent: "delete.backward" });
    return true;
  }
  if (event.shiftKey) return insertNewlineKeepIndent(view);

  if (inItem || fence) {
    if (modified) {
      if (!event.repeat) send();
      return true;
    }
    if (inItem && marker && selection.empty && marker.line.from === state.doc.lineAt(selection.head).from
      && !state.sliceDoc(marker.mark.to, marker.line.to).trim() && !ancestor(item?.parent ?? null, "ListItem")) {
      const hasPreviousLine = marker.line.number > 1 && !!state.doc.line(marker.line.number - 1).text.trim();
      view.dispatch({ changes: { from: marker.line.from, to: marker.line.to, insert: hasPreviousLine ? "\n" : "" },
        selection: { anchor: marker.line.from + Number(hasPreviousLine) }, scrollIntoView: true, userEvent: "input" });
      return true;
    }
    if (fence && selection.empty) {
      const [opening, closing] = fence.getChildren("CodeMark");
      const line = state.doc.lineAt(selection.head);
      if (opening && !closing && opening.from >= line.from && opening.to <= line.to && selection.head === line.to) {
        const indent = " ".repeat(opening.from - line.from);
        const insert = "\n" + indent + "\n" + indent + state.sliceDoc(opening.from, opening.to);
        view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + 1 + indent.length },
          scrollIntoView: true, userEvent: "input" });
        return true;
      }
    }
    return (inItem && continueList(view)) || insertNewlineKeepIndent(view);
  }

  if (modified === sendWithModifier) {
    if (!event.repeat) send();
    return true;
  }
  view.dispatch(state.replaceSelection("\n"), { scrollIntoView: true, userEvent: "input" });
  return true;
}

class MarkerWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: MarkerWidget) { return other.text === this.text; }
  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = "cm-md-list-marker";
    span.textContent = this.text;
    return span;
  }
}

const hidden = Decoration.replace({});
const inlineCode = Decoration.mark({ class: "cm-md-inline-code" });
const codeLine = Decoration.line({ class: "cm-md-code" });
const fenceLine = Decoration.line({ class: "cm-md-code cm-md-fence" });

function markdownDecorations(view: EditorView) {
  const { state, viewport } = view;
  const visible: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const replace = (range: Range<Decoration>) => { visible.push(range); atomic.push(range); };

  syntaxTree(state).iterate({
    from: viewport.from, to: viewport.to,
    enter: ({ name, from, to, node }) => {
      const line = state.doc.lineAt(from);
      if (name === "ListItem" && line.from >= viewport.from) {
        const marker = listMarker(state, node);
        if (!marker) return;
        let depth = 0;
        for (let parent = node.parent?.parent ?? null; parent; parent = parent.parent) {
          if (parent.name === "ListItem") depth++;
        }
        const text = node.parent?.name === "BulletList" ? bullets[depth % bullets.length] : marker.text;
        const width = Math.max(1.25, text.length * 0.65 + 0.4);
        visible.push(Decoration.line({ attributes: {
          class: "cm-md-list", style: "--agent-list-indent: " + depth * 1.25 + "em; --agent-marker-width: " + width + "em",
        } }).range(line.from));
        replace(Decoration.replace({ widget: new MarkerWidget(text) }).range(line.from, marker.mark.to + marker.after.length));
      } else if (name.startsWith("ATXHeading") && line.from >= viewport.from) {
        const [opening, closing] = node.getChildren("HeaderMark");
        if (!opening) return;
        const space = /^[ \t]+/.exec(state.sliceDoc(opening.to, line.to))?.[0];
        if (!space) return;
        const level = name.slice("ATXHeading".length);
        visible.push(Decoration.line({ class: "cm-md-heading cm-md-h" + level }).range(line.from));
        // A heading that contains only markers still needs an editable position after its opening.
        const end = Math.min(opening.to + space.length, closing?.from ?? line.to);
        replace(hidden.range(opening.from, end));
        if (closing) replace(hidden.range(closing.from, closing.to));
      } else if (name === "InlineCode") {
        const [opening, closing] = node.getChildren("CodeMark");
        if (opening && closing) {
          replace(hidden.range(opening.from, opening.to));
          visible.push(inlineCode.range(opening.to, closing.from));
          replace(hidden.range(closing.from, closing.to));
        }
        return false;
      } else if (name === "FencedCode") {
        const [opening, closing] = node.getChildren("CodeMark");
        const first = Math.max(line.number, state.doc.lineAt(viewport.from).number);
        const last = Math.min(state.doc.lineAt(to).number, state.doc.lineAt(viewport.to).number);
        const closingLine = closing && state.doc.lineAt(closing.from).number;
        for (let i = first; i <= last; i++) {
          visible.push((i === line.number || i === closingLine || !opening ? fenceLine : codeLine).range(state.doc.line(i).from));
        }
        return false;
      }
    },
  });
  return { visible: Decoration.set(visible, true), atomic: Decoration.set(atomic, true) };
}

export const agentEditorMarkdown = ViewPlugin.fromClass(class {
  decorations: ReturnType<typeof markdownDecorations>;
  constructor(view: EditorView) { this.decorations = markdownDecorations(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
      this.decorations = markdownDecorations(update.view);
    }
  }
}, {
  decorations: (plugin) => plugin.decorations.visible,
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations.atomic ?? Decoration.none),
});
