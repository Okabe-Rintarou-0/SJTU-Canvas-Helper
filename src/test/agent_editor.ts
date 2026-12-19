import { EditorView } from "@codemirror/view";
import { act } from "@testing-library/react";

function getEditor(input: HTMLElement) {
  const element = input.closest<HTMLElement>(".cm-editor");
  const view = element && EditorView.findFromDOM(element);
  if (!view) throw new Error("Agents composer editor is missing");
  return view;
}

export function enterAgentDraft(input: HTMLElement, value: string) {
  const view = getEditor(input);
  act(() => view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: value },
    selection: { anchor: value.length },
    userEvent: "input.type",
  }));
}

export function selectAgentDraft(input: HTMLElement, offset: number) {
  const view = getEditor(input);
  act(() => view.dispatch({ selection: { anchor: offset } }));
}

export function agentDraft(input: HTMLElement) {
  return getEditor(input).state.doc.toString();
}
