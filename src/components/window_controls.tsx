import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Box, ButtonBase } from "@mui/material";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";

export default function WindowControls({ standalone = false }: { standalone?: boolean }) {
  const [win] = useState(() => {
    if (!navigator.userAgent.includes("Windows") || !("__TAURI_INTERNALS__" in window) || !isTauri()) return;
    const main = getCurrentWindow();
    return main.label === "main" ? main : undefined;
  });
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!win) return;
    let active = true;
    const refresh = () => win.isMaximized().then(value => { if (active) setMaximized(value); });
    const stop = win.onResized(refresh);
    void refresh();
    return () => {
      active = false;
      void stop.then(unlisten => unlisten());
    };
  }, [win]);
  if (!win) return null;
  const actions = [
    { title: "最小化", Icon: Minus, action: () => win.minimize() },
    { title: maximized ? "还原窗口" : "最大化", Icon: maximized ? Copy : Square, action: () => win.toggleMaximize() },
    { title: "关闭窗口", Icon: X, action: () => win.close() },
  ];
  const controls = <Box data-window-controls="" sx={{ display: "flex", position: "absolute", inset: "0 0 0 auto",
    bgcolor: "background.paper", zIndex: 1 }}>
    {actions.map(({ title, Icon, action }) => <ButtonBase key={title} aria-label={title} title={title} onClick={action}
      sx={{ width: "var(--caption-width, 44px)", borderRadius: 0, alignSelf: "stretch", color: "text.secondary",
        "&:hover, &:focus-visible": { bgcolor: "action.hover" },
        "&:last-child:hover, &:last-child:focus-visible": { bgcolor: "#c42b1c", color: "white" } }}>
      <Icon size={title === "关闭窗口" ? 16 : 13} strokeWidth={1.8} />
    </ButtonBase>)}
  </Box>;
  return standalone ? <Box data-tauri-drag-region="" sx={{ position: "fixed", inset: "0 0 auto", height: 38,
    bgcolor: "background.paper", zIndex: "appBar" }}>{controls}</Box> : controls;
}
