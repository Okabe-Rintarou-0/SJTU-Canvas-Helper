import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Box, ButtonBase } from "@mui/material";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";

// Keep the native frame during startup, setup, and in standalone preview windows.
export default function WindowControls() {
  const [ready, setReady] = useState(false);
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!navigator.userAgent.includes("Windows") || !isTauri()) return;
    const win = getCurrentWindow();
    if (win.label !== "main") return;
    let active = true;
    const refresh = () => win.isMaximized().then(value => { if (active) setMaximized(value); });
    const stop = win.onResized(refresh);
    void win.setDecorations(false).then(() => {
      if (active) { setReady(true); void refresh(); }
    }).catch(() => setReady(false));
    return () => {
      active = false;
      void stop.then(unlisten => unlisten());
      void win.setDecorations(true);
    };
  }, []);
  if (!ready) return null;
  const win = getCurrentWindow();
  const actions = [
    { title: "最小化", Icon: Minus, action: () => win.minimize() },
    { title: maximized ? "还原窗口" : "最大化", Icon: maximized ? Copy : Square, action: () => win.toggleMaximize() },
    { title: "关闭窗口", Icon: X, action: () => win.close() },
  ];
  return <Box data-window-controls="" sx={{ display: "flex", position: "absolute", inset: "0 0 0 auto",
    bgcolor: "background.paper", zIndex: 1 }}>
    {actions.map(({ title, Icon, action }) => <ButtonBase key={title} aria-label={title} title={title} onClick={action}
      sx={{ width: "var(--caption-width)", borderRadius: 0, alignSelf: "stretch", color: "text.secondary",
        "&:hover, &:focus-visible": { bgcolor: "action.hover" },
        "&:last-child:hover, &:last-child:focus-visible": { bgcolor: "#c42b1c", color: "white" } }}>
      <Icon size={title === "关闭窗口" ? 16 : 13} strokeWidth={1.8} />
    </ButtonBase>)}
  </Box>;
}
