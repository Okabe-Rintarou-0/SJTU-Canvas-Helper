import { SplitContext, SplitDock } from "../lib/split_context";
import { PageSources } from "../lib/page_agent_context";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { useAccountTransitioning } from "../lib/account_transition";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { Box, Button, Tooltip } from "@mui/material";
import { useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { HeaderActionContext } from "./agent_dock_context";

export function AgentDockAction({ open, onToggle, split }: { split?: boolean; open: boolean; onToggle: () => void }) {
  const slot = useContext(HeaderActionContext);
  if (!slot && open) return null;
  const label = open ? "关闭 Agents 侧栏" : split ? "与 Agents 分屏" : "打开 Agents 侧栏";
  const Icon = open ? PanelRightClose : PanelRightOpen;
  const button = <Tooltip title={label}>
    <Button size="small" aria-label={label} aria-expanded={open} onClick={onToggle} variant={open ? "contained" : "text"}
      sx={{ gap: 0.75, minWidth: 32, px: 1, bgcolor: open ? undefined : "action.selected" }}>
      <Icon size={17} />
      <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>Agents</Box>
    </Button>
  </Tooltip>;
  return slot ? createPortal(button, slot) : button;
}

// Pages without a reader or drag targets only need the header action.
export function PageAgentAction() {
  const open = useContext(SplitContext).openCompanion;
  const visible = useContext(SplitDock)?.inAgent;
  const source = useContext(PageSources)?.self;
  const changing = useAccountTransitioning();
  const opening = useRef(0);
  useEffect(() => () => { opening.current++; }, []);
  if (!open || !source || visible || changing) return null;
  return <AgentDockAction split open={false} onToggle={async () => {
    const page = source.read();
    const request = ++opening.current;
    if (await canvasAgentSession.openPageContext(page ?? {}, false, () => opening.current === request)) open();
  }} />;
}
