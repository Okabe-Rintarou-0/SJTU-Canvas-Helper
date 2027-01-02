import { useCallback, useEffect, useRef, useState } from "react";

export type PageMotion = "reading" | "skimming" | "seeking";

// Compare in viewports per second so zoom and split panes behave alike.
// Separate entry/exit thresholds keep trackpad inertia from toggling the renderer.
export function usePageMotion() {
  const [motion, setMotion] = useState<PageMotion>("reading");
  const sample = useRef({ time: -Infinity, top: 0, mode: "reading" as PageMotion });
  const timer = useRef<number>();
  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    sample.current.time = -Infinity;
    sample.current.mode = "reading";
    setMotion("reading");
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const track = useCallback((top: number, height: number) => {
    const now = performance.now();
    const last = sample.current;
    if (top === last.top && Number.isFinite(last.time)) return last.mode;
    const elapsed = now - last.time;
    const speed = elapsed > 140 ? 0 : Math.abs(top - last.top) * 1000 / (Math.max(8, elapsed) * Math.max(1, height));
    const mode = speed > (last.mode === "seeking" ? 10 : 18) ? "seeking"
      : speed > (last.mode === "reading" ? 4 : 2) ? "skimming" : "reading";
    sample.current = { time: now, top, mode };
    if (mode !== last.mode) setMotion(mode);
    window.clearTimeout(timer.current);
    if (mode !== "reading") timer.current = window.setTimeout(stop, 90);
    return mode;
  }, [stop]);
  return { motion, track, stop };
}
