const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

type Modifiers = Pick<KeyboardEvent, "ctrlKey" | "metaKey">;
type Key = Modifiers & Pick<KeyboardEvent, "altKey" | "shiftKey" | "key">;

export function hasModifier(event: Modifiers) {
  return event.ctrlKey || event.metaKey;
}

function modified(key: string, symbol = key) {
  return {
    label: apple ? "⌘" + symbol : "Ctrl+" + symbol,
    aria: (apple ? "Meta+" : "Control+") + key,
  };
}

export const shortcuts = {
  turns: apple ? "⌥⌘↑ / ↓" : "Ctrl+Alt+↑ / ↓",
  turnAria: apple ? "Alt+Meta+ArrowUp Alt+Meta+ArrowDown" : "Control+Alt+ArrowUp Control+Alt+ArrowDown",
  pages: modified("k", "K"),
  find: modified("f", "F"),
  download: modified("s", "S"),
  "zoom-in": modified("=", "+"),
  "zoom-out": modified("-", "−"),
  reset: modified("0"),
  enter: apple ? "Return" : "Enter",
  modifiedEnter: modified("Enter", apple ? "Return" : "Enter").label,
  click: apple ? "⌘+单击" : "Ctrl+单击",
  back: apple ? modified("[") : { label: "Alt+←", aria: "Alt+ArrowLeft" },
  forward: apple ? modified("]") : { label: "Alt+→", aria: "Alt+ArrowRight" },
};

export function historyDirection(event: Key) {
  if (event.shiftKey || event.ctrlKey) return 0;
  if (apple && event.metaKey && !event.altKey) {
    return event.key === "[" ? -1 : event.key === "]" ? 1 : 0;
  }
  if (event.altKey && !event.metaKey) {
    return event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
  }
  return 0;
}
