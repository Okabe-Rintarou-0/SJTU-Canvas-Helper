import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import { Button, Tooltip } from "@mui/material";
import { useContext } from "react";
import { createPortal } from "react-dom";
import { MobileHeaderActionContext } from "./agent_dock_context";

export function AgentDockAction({ onOpen }: { onOpen: () => void }) {
  const mobileSlot = useContext(MobileHeaderActionContext);
  const button = <Tooltip title="打开 Agents 侧栏" placement={mobileSlot ? "bottom" : "left"}>
    <Button size="small" color="inherit" aria-label="打开 Agents 侧栏" aria-expanded={false} onClick={onOpen}
      sx={mobileSlot ? { gap: 0.5, minWidth: 0, whiteSpace: "nowrap" } : {
        position: "fixed", top: (theme) => `calc(${theme.spacing(5)} + 1px)`, right: 0, zIndex: (theme) => theme.zIndex.drawer - 1,
        display: "flex", flexDirection: "column", gap: 0.75, minWidth: 0, width: 32, py: 1.25, px: 0.5,
        border: 1, borderRight: 0, borderColor: "divider", borderRadius: "8px 0 0 8px",
        color: "text.secondary", bgcolor: "background.paper", boxShadow: 1,
        "&:hover": { color: "primary.main", bgcolor: "background.paper" },
        "& span": { writingMode: "vertical-rl", textOrientation: "mixed" },
      }}>
      <ViewSidebarOutlinedIcon sx={{ fontSize: 19 }} />
      <span>Agents</span>
    </Button>
  </Tooltip>;
  return createPortal(button, mobileSlot ?? document.body);
}
