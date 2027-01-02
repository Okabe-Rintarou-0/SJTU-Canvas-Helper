import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Annotation, Compartment, EditorState, Prec, Transaction } from "@codemirror/state";
import { referenceMentions, type AgentReference } from "../lib/agent_references";
import { Decoration, EditorView, keymap, placeholder } from "@codemirror/view";
import { Box } from "@mui/material";
import { useCallback, useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";
import { agentEditorMarkdown, editMarkdownOnKeyDown, inMarkdownCode } from "../lib/agent_editor_markdown";

export type AgentMessageInputHandle = { focus: () => void; selection: () => [number, number] | undefined; appendQuote: (text: string) => void };
type InputProps = {
  value: string;
  references?: readonly AgentReference[];
  historyKey: string;
  inputRef: RefObject<AgentMessageInputHandle>;
  sendWithModifier: boolean;
  onSend: () => void;
  onCommandKey?: (event: KeyboardEvent) => boolean;
  onChange: (value: string, referenceCursor?: number) => void;
  disabled: boolean;
  placeholder: string;
};

const externalDraft = Annotation.define<boolean>();
const markdownLanguage = markdown({ addKeymap: false, pasteURLAsLink: false });
const editorKeymap = keymap.of([...historyKeymap, ...defaultKeymap.filter(({ key }) => key !== "Enter")]);

function mentionOptions(refs: readonly AgentReference[] = []) {
  const marks = (state: EditorState) => Decoration.set(referenceMentions(state.doc.toString(), refs)
    .map(({ from, to, reference }) => Decoration.mark({
      class: "cm-agent-mention", attributes: { title: reference.label },
    }).range(from, to)));
  // Keep the serialized delimiters for unambiguous editing, hide them on the chip.
  const delimiters = (state: EditorState) => Decoration.set(referenceMentions(state.doc.toString(), refs)
    .flatMap(({ from, to, reference }) => {
      const prefix = reference.kind === "conversation" ? 2 : 1;
      return reference.mention?.[prefix] === "「" && reference.mention.endsWith("」")
        ? [Decoration.replace({}).range(from + prefix, from + prefix + 1), Decoration.replace({}).range(to - 1, to)] : [];
    }));
  return [EditorView.decorations.compute(["doc"], marks), EditorView.decorations.compute(["doc"], delimiters), EditorView.atomicRanges.of(view => marks(view.state))];
}

function inputOptions({ disabled, placeholder: hint }: Pick<InputProps, "disabled" | "placeholder">) {
  return [
    EditorState.readOnly.of(disabled),
    EditorView.editable.of(!disabled),
    EditorView.contentAttributes.of({
      "aria-label": "消息", "aria-disabled": String(disabled), "aria-placeholder": hint, spellcheck: "true",
    }),
    placeholder(hint),
  ];
}

// Map the caret through external edits such as removing the @/$ trigger after choosing a reference.
function syncDraft(view: EditorView, value: string) {
  const before = view.state.doc.toString();
  let from = 0;
  let oldEnd = before.length;
  let newEnd = value.length;
  while (from < oldEnd && from < newEnd && before[from] === value[from]) from++;
  while (oldEnd > from && newEnd > from && before[oldEnd - 1] === value[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  view.dispatch({
    changes: { from, to: oldEnd, insert: value.slice(from, newEnd) },
    ...((/[@$]/.test(before[from - 1]) && value[from] === "「" || /^[@$]「/.test(value.slice(from))) && view.state.selection.main.head === oldEnd
      ? { selection: { anchor: newEnd } } : {}),
    annotations: [externalDraft.of(true), Transaction.addToHistory.of(false)],
  });
}

export default function AgentMessageInput(props: InputProps) {
  const parent = useRef<HTMLDivElement>(null);
  const mentions = useRef(new Compartment());
  const editor = useRef<EditorView>();
  const latest = useRef(props);
  const draft = useRef(props.value);
  const historyKey = useRef(props.historyKey);
  const options = useRef(new Compartment());
  const appliedOptions = useRef({ disabled: props.disabled, placeholder: props.placeholder });
  const createState = useCallback(() => {
    const { value } = latest.current;
    const doc = value.replace(/\r\n?/g, "\n");
    draft.current = value;
    return EditorState.create({
      doc, selection: { anchor: doc.length },
      extensions: [
        mentions.current.of(mentionOptions(latest.current.references)),
        options.current.of(inputOptions(latest.current)),
        markdownLanguage, agentEditorMarkdown, EditorView.lineWrapping,
        history(), editorKeymap,
        Prec.high(EditorView.domEventHandlers({
          keydown: (event, view) => (!view.composing && !event.isComposing && event.keyCode !== 229 && latest.current.onCommandKey?.(event)) || editMarkdownOnKeyDown(event, view, latest.current.sendWithModifier, latest.current.onSend),
        })),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || update.transactions.some((tr) => tr.annotation(externalDraft))) return;
          const typed = update.transactions.some((tr) => tr.isUserEvent("input.type") || tr.isUserEvent("input.paste"));
          const cursor = update.state.selection.main.head;
          draft.current = update.state.doc.toString();
          latest.current.onChange(draft.current,
            typed && !update.view.composing && !inMarkdownCode(update.state, cursor) ? cursor : undefined);
        }),
      ],
    });
  }, []);

  useImperativeHandle(props.inputRef, () => ({
    focus: () => editor.current?.focus(),
    selection: () => {
      const range = editor.current?.state.selection.main;
      return range && [range.from, range.to];
    },
    appendQuote: (text) => {
      const view = editor.current;
      if (!view || view.state.readOnly) return;
      const quote = text.split(/\r\n?|\n/).map((line) => `> ${line}`).join("\n");
      const end = view.state.doc.length;
      const insert = `${end ? "\n\n" : ""}${quote}\n\n`;
      view.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length }, scrollIntoView: true });
      view.focus();
    },
  }), []);
  useLayoutEffect(() => {
    const view = new EditorView({ state: createState(), parent: parent.current! });
    editor.current = view;
    return () => { editor.current = undefined; view.destroy(); };
  }, [createState]);

  useLayoutEffect(() => {
    const previousRefs = latest.current.references;
    latest.current = props;
    const view = editor.current;
    if (!view) return;
    const { disabled, placeholder: hint, value } = props;
    if (historyKey.current !== props.historyKey) {
      historyKey.current = props.historyKey;
      appliedOptions.current = { disabled, placeholder: hint };
      view.setState(createState());
      return;
    }
    if (props.references !== previousRefs) {
      view.dispatch({ effects: mentions.current.reconfigure(mentionOptions(props.references)) });
    }
    if (appliedOptions.current.disabled !== disabled || appliedOptions.current.placeholder !== hint) {
      appliedOptions.current = { disabled, placeholder: hint };
      view.dispatch({ effects: options.current.reconfigure(inputOptions(props)) });
    }
    if (draft.current !== value) {
      draft.current = value;
      syncDraft(view, value.replace(/\r\n?/g, "\n"));
    }
  });

  return <Box ref={parent} sx={{
    p: 0.5, typography: "body2", minWidth: 0,
    "& .cm-editor.cm-focused": { outline: "none" },
    "& .cm-scroller": { font: "inherit", maxHeight: "9em", scrollbarGutter: "stable" },
    "& .cm-content": { p: 0, minHeight: "3em", caretColor: (theme) => theme.palette.text.primary },
    "& .cm-line": { px: 0 },
    "& .cm-agent-mention": { color: "primary.main", bgcolor: "action.selected", borderRadius: "4px", fontWeight: 600 },
    "& .cm-placeholder": { color: "text.disabled" },
    "& .cm-line.cm-md-list": {
      paddingInlineStart: "calc(var(--agent-list-indent) + var(--agent-marker-width))",
      textIndent: "calc(-1 * var(--agent-marker-width))",
    },
    "& .cm-md-list-marker": { display: "inline-block", width: "var(--agent-marker-width)", textIndent: 0, color: "text.secondary" },
    "& .cm-md-heading": { fontWeight: 700 },
    "& .cm-md-h1": { fontSize: "1.28em" }, "& .cm-md-h2": { fontSize: "1.16em" },
    "& .cm-md-h3": { fontSize: "1.08em" }, "& .cm-md-h5, & .cm-md-h6": { color: "text.secondary" },
    "& .cm-md-inline-code, & .cm-md-code": { fontFamily: "Consolas, Monaco, monospace", bgcolor: "action.hover" },
    "& .cm-md-inline-code": { borderRadius: "3px", px: 0.25 },
    "& .cm-line.cm-md-code": { px: 0.5, borderInlineStart: "2px solid", borderColor: "divider" },
    "& .cm-md-fence": { color: "text.secondary" },
  }} />;
}
