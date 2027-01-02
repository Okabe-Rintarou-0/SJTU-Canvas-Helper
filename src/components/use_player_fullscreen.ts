import { useCallback, useEffect, useState, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

// A DOM fullscreen element occupies the WebView. Its host window must also
// fill the display. Serialize transitions across players and rapid Esc / F.
let transition = Promise.resolve();
let enteredByPlayer = false;

function syncWindow(onError: (message: string) => void) {
  if (!("__TAURI_INTERNALS__" in window) || !isTauri()) return;
  transition = transition.then(async () => {
    const win = getCurrentWindow();
    const active = () => document.fullscreenElement?.hasAttribute("data-player-stage");
    if (active()) {
      if (enteredByPlayer || await win.isFullscreen() || !active()) return;
      await win.setFullscreen(true);
      enteredByPlayer = true;
    } else if (enteredByPlayer) {
      await win.setFullscreen(false);
      enteredByPlayer = false;
    }
  }).catch(() => onError("无法切换窗口全屏"));
}

export function usePlayerFullscreen(stage: RefObject<HTMLDivElement>, visible: boolean, onError: (message: string) => void) {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    let ownsStage = false;
    const changed = () => {
      const active = !!stage.current && document.fullscreenElement === stage.current;
      if (active === ownsStage) return;
      ownsStage = active;
      setFullscreen(active);
      syncWindow(onError);
    };
    document.addEventListener("fullscreenchange", changed);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && stage.current && document.fullscreenElement === stage.current) {
        event.preventDefault();
        void document.exitFullscreen().catch(() => onError("无法退出全屏"));
      }
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("fullscreenchange", changed);
      if (ownsStage) syncWindow(onError);
    };
  }, [stage, onError]);

  useEffect(() => {
    if (!visible && fullscreen && document.fullscreenElement === stage.current) {
      void document.exitFullscreen().catch(() => onError("无法退出全屏"));
    }
  }, [visible, fullscreen, stage, onError]);

  const toggleFullscreen = useCallback(async () => {
    const element = stage.current;
    if (!element) return;
    try {
      if (document.fullscreenElement === element) await document.exitFullscreen();
      else await element.requestFullscreen();
    } catch { onError("无法切换全屏"); }
  }, [stage, onError]);

  return { fullscreen, toggleFullscreen };
}
