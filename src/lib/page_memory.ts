import { createContext, useContext, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { WorkspaceActivity } from "./workspace_activity";
import { PaneCourse } from "./split_context";

// A pane owns its browsing state. Nothing here is written to disk or shared with another account.
export const PageMemory = createContext<Map<string, unknown> | null>(null);

export function usePageState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const memory = useContext(PageMemory);
  const read = () => memory?.has(key) ? memory.get(key) as T :
    typeof initial === "function" ? (initial as () => T)() : initial;
  const [slot, setSlot] = useState({ memory, key });
  const [value, setValue] = useState<T>(read);
  if (slot.key !== key || slot.memory !== memory) {
    setSlot({ memory, key });
    setValue(() => read());
  }
  useLayoutEffect(() => { memory?.set(key, value); }, [key, memory, value]);
  return [value, setValue];
}

export function usePageScroll(path: string, view: string | undefined, explicit: boolean) {
  const memory = useContext(PageMemory);
  const course = useContext(PaneCourse);
  const page = useRef<HTMLDivElement>(null);
  const active = useContext(WorkspaceActivity);
  const key = "scroll:" + path + ":" + (view ?? course?.selectedCourseId ?? "");
  useLayoutEffect(() => {
    if (!memory || !active) return;
    const pane = page.current?.closest<HTMLElement>("[data-pane-scroll]");
    const target = pane ?? window;
    const top = () => pane ? pane.scrollTop : window.scrollY;
    const pending = explicit ? 0 : Number(memory.get(key) ?? 0);
    const restore = () => {
      if (top() !== pending) {
        if (pane) pane.scrollTop = pending;
        else window.scrollTo({ top: pending, behavior: "instant" });
      }
      return Math.abs(top() - pending) < 1;
    };
    let observer: ResizeObserver | undefined;
    const stop = () => { observer?.disconnect(); observer = undefined; };
    // Wait for async lists, but never fight a new user gesture.
    if (!restore() && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => { if (restore()) stop(); });
      observer.observe(pane?.querySelector("[data-pane-page]:not([hidden] *)") ?? document.body);
    }
    const save = () => {
      if (!observer && !pane?.querySelector("[data-reader-host]:not(:empty)")) memory.set(key, top());
    };
    const timer = observer ? window.setTimeout(stop, 6000) : undefined;
    target.addEventListener("scroll", save);
    for (const event of ["wheel", "pointerdown", "keydown"]) target.addEventListener(event, stop, true);
    return () => {
      window.clearTimeout(timer);
      stop();
      target.removeEventListener("scroll", save);
      for (const event of ["wheel", "pointerdown", "keydown"]) target.removeEventListener(event, stop, true);
    };
  }, [memory, key, active, explicit]);
  return page;
}
