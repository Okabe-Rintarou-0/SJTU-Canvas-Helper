import { Box, ButtonBase, Stack, Switch, Typography } from "@mui/material";
import { Check } from "lucide-react";
import type { ReactNode, Ref } from "react";

export function SettingToggle({ name, label, checked, onChange, children, inputRef }: {
  name: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return <Stack id={"setting-" + name} component="label" direction="row" alignItems="center" gap={4}
    sx={{ justifyContent: "space-between", cursor: "pointer", py: 1.75, borderTop: 1, borderColor: "divider",
      "&:hover .setting-title": { color: "primary.main" } }}>
    <Box>
      <Typography className="setting-title" fontSize={15} fontWeight={600}>{label}</Typography>
      <Typography id={"hint-" + name} variant="body2" color="text.secondary" sx={{ mt: 0.5, maxWidth: "68ch", lineHeight: 1.65 }}>
        {children}
      </Typography>
    </Box>
    <Switch checked={checked} inputRef={inputRef} onChange={(_, next) => onChange(next)}
      slotProps={{ input: { "aria-label": label, "aria-describedby": "hint-" + name, role: "switch" } }} />
  </Stack>;
}

export function ThemeChoice({ value, color, select }: {
  value: string;
  color: string;
  select: (mode: "light" | "dark") => void;
}) {
  return <Stack gap={1}>
    <Typography variant="subtitle2">界面主题</Typography>
    <Stack direction="row" gap={2}>
      {(["light", "dark"] as const).map(mode => {
        const dark = mode === "dark";
        const active = value === mode;
        return <ButtonBase key={mode} onClick={() => select(mode)} aria-pressed={active}
          sx={{ flex: 1, maxWidth: 225, flexDirection: "column", gap: 1, alignItems: "stretch",
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 4 } }}>
          <Box aria-hidden="true" sx={{ border: 2, borderColor: active ? "primary.main" : "divider", p: 0.5, borderRadius: "12px" }}>
            <Box sx={{ bgcolor: dark ? "#1a1e24" : "#f3f5f8", color: dark ? "#47515e" : "#d4dbe4",
              borderRadius: "7px", overflow: "hidden", px: 1.75, py: 1.5 }}>
              <Stack direction="row" gap={1} alignItems="center" mb={1.5}>
                <Box sx={{ width: 14, height: 14, bgcolor: color, borderRadius: "4px" }} />
                {[30,20,25].map(width => <Box key={width} sx={{ width, height: 5, borderRadius: "4px", bgcolor: "currentColor" }} />)}
              </Stack>
              <Stack gap={0.75} sx={{ bgcolor: dark ? "#282e36" : "#fff", borderRadius: "5px", p: 1.25 }}>
                {["50%", "96%", "72%"].map(width => <Box key={width} sx={{ width, height: 5, borderRadius: "4px", bgcolor: "currentColor" }} />)}
              </Stack>
            </Box>
          </Box>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ fontSize: 14, color: active ? "primary.main" : "text.secondary" }}>
            {dark ? "深色主题" : "明亮主题"}{active && <Check size={16} />}
          </Stack>
        </ButtonBase>;
      })}
    </Stack>
  </Stack>;
}
