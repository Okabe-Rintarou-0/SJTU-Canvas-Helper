import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { Box, Button, Tooltip } from "@mui/material";
import { useContext } from "react";
import { createPortal } from "react-dom";
import { HeaderActionContext } from "./agent_dock_context";

export function AgentDockAction({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const slot = useContext(HeaderActionContext);
  if (!slot && open) return null;
  const label = open ? "关闭 Agents 侧栏" : "打开 Agents 侧栏";
  const Icon = open ? PanelRightClose : PanelRightOpen;
  const button = <Tooltip title={label}>
    <Button size="small" aria-label={label} aria-expanded={open} onClick={onToggle} variant={open ? "contained" : "text"}
      sx={{ gap: 0.75, minWidth: 32, px: 1, bgcolor: open ? undefined : "action.selected" }}>
      <Icon size={17} />
      <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>AI 侧栏</Box>
    </Button>
  </Tooltip>;
  return slot ? createPortal(button, slot) : button;
}
