import { usePreference } from "../lib/workspace_preferences";

export function usePreviewWrap() {
  const [mode, setMode] = usePreference("canvas-preview-line-wrap", ["wrap", "scroll"] as const);
  const wrap = mode === "wrap";
  return { wrap, onToggle: () => setMode(wrap ? "scroll" : "wrap") };
}
