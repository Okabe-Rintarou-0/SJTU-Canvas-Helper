import { Button, Stack } from "@mui/material";
import { PanelLeft, PanelTop } from "lucide-react";
import { useContext } from "react";
import { NavigationContext } from "../lib/workspace_preferences";

export default function NavigationPlacement() {
  const { side, onSide } = useContext(NavigationContext);
  return (
    <Stack role="group" aria-label="功能栏位置" direction="row" gap={.5} sx={{ p: .5, borderRadius: 2, bgcolor: "action.hover" }}>
      {[{ value: false, label: "顶部", icon: PanelTop }, { value: true, label: "左侧", icon: PanelLeft }].map(({ value, label, icon: Position }) =>
        <Button key={label} fullWidth color={side === value ? "primary" : "inherit"} aria-pressed={side === value}
          sx={{ bgcolor: side === value ? "background.paper" : undefined, borderRadius: 1.5 }}
          onClick={() => onSide(value)} startIcon={<Position size={17}/>}>{label}</Button>)}
    </Stack>
  );
}
