import { Box, Button, ButtonBase, Stack, Switch, TextField, Typography } from "@mui/material";
import { Check, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { DEFAULT_VIDEO_SUMMARY_PROMPT } from "../lib/video_summary_prompt";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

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

export function SummaryPromptSetting({ value, onChange }: {
  value?: string | null;
  onChange: (next: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) editor.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  const prompt = value ?? DEFAULT_VIDEO_SUMMARY_PROMPT;
  const isDefault = prompt === DEFAULT_VIDEO_SUMMARY_PROMPT;
  const enabled = !!prompt.trim();
  return <Box sx={{ borderTop: 1, borderColor: "divider" }}>
    <ButtonBase id="setting-summary" aria-expanded={expanded} aria-controls={expanded ? "summary-editor" : undefined}
      onClick={() => setExpanded(!expanded)} sx={{ width: "100%", textAlign: "left", py: 1.75, gap: 1.5,
        justifyContent: "space-between", "&:hover .setting-title": { color: "primary.main" } }}>
      <Box component="span">
        <Typography component="span" className="setting-title" display="block" fontSize={15} fontWeight={600}>
          课堂总结提示词
        </Typography>
        <Typography component="span" display="block" variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {enabled ? "从视频发起总结时，自动附加到对话草稿。" : "从视频发起总结时，不附加额外要求。"}
        </Typography>
      </Box>
      <Stack component="span" direction="row" alignItems="center" gap={0.75} color="text.secondary" sx={{ flexShrink: 0 }}>
        <Typography component="span" variant="body2">{isDefault ? "默认" : enabled ? "自定义" : "已关闭"}</Typography>
        {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </Stack>
    </ButtonBase>
    {expanded && <Box id="summary-editor" ref={editor} sx={{ scrollMarginBottom: 16 }}>
      <TextField fullWidth multiline minRows={3} maxRows={10} value={prompt}
        onChange={event => onChange(event.target.value)} placeholder="输入总结要求，留空则不附加提示词"
        inputProps={{ "aria-label": "课堂总结提示词" }}
        sx={{ "& .MuiOutlinedInput-root": { p: 1.75, bgcolor: "action.hover", fontSize: 14, lineHeight: 1.8 },
          "& fieldset": { borderColor: "transparent" } }} />
      <Stack direction="row" alignItems="center" justifyContent="flex-end" gap={1} sx={{ mt: 0.75 }}>
        {enabled && <Button size="small" color="inherit" onClick={() => onChange("")}>不附加提示词</Button>}
        {!isDefault && <Button size="small" startIcon={<RotateCcw size={14} />} onClick={() => onChange(null)}>恢复默认</Button>}
      </Stack>
    </Box>}
  </Box>;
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
