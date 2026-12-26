import { Autocomplete, Box, Button, InputAdornment, Stack, Tab, Tabs, TextField, Typography, useMediaQuery } from "@mui/material";
import { Bot, Check, Circle, Database, Palette, Save, Search, SlidersHorizontal, UserRound, Wrench } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PropsWithChildren } from "react";

const sections = [
  { id: "account", label: "账号与连接", Icon: UserRound },
  { id: "appearance", label: "界面偏好", Icon: Palette },
  { id: "storage", label: "存储与数据", Icon: Database },
  { id: "ai", label: "AI 与模型", Icon: Bot },
  { id: "advanced", label: "高级与实验", Icon: SlidersHorizontal },
  { id: "tools", label: "工具与诊断", Icon: Wrench },
] as const;

export type SettingsSection = typeof sections[number]["id"];

// Index only stable titles. User-entered configuration values are never searched.
const topics: [SettingsSection, string, string?][] = [
  ["account", "选择 / 新建账号"], ["account", "Canvas Token 和账号类型", "token"],
  ["account", "额外扫码登录 · 交大云盘 / jAccount", "login"],
  ["appearance", "界面主题和主色调"], ["appearance", "文件预览方式", "file_preview_mode"],
  ["appearance", "优先显示课堂时间轴", "video_workspace_v2"],
  ["storage", "下载保存目录", "save_path"], ["storage", "已下载文件与应用数据", "storage-data"],
  ["ai", "外部 Agent · Codex / Claude / OpenCode / Grok"], ["ai", "Agents 发送快捷键", "send"],
  ["ai", "自动生成会话标题", "agent_auto_title"], ["ai", "API Key 管理 · 服务商 / Base URL / Model", "keys"],
  ["ai", "Temperature · 温度", "llm_temperature"], ["ai", "课堂总结提示词", "summary"],
  ["advanced", "播放代理端口", "proxy_port"], ["advanced", "明文类型白名单", "serve_as_plaintext"],
  ["advanced", "Debug 模式", "debug_mode"], ["advanced", "MCP Server 与端口", "mcp_enabled"],
  ["advanced", "日程管理 · 课表和考试", "experimental_campus_schedule"],
  ["advanced", "生成课堂主题", "experimental_video_topics"],
  ["advanced", "任务中心和任务列表", "experimental_task_center_only"],
  ["advanced", "导出 PPT 去除无用页面 · OCR", "experimental_ppt_cleanup"],
  ["tools", "调试更新日志动画 · 新版预览", "changelog"],
  ["tools", "配置目录 · 日志与反馈 · 配置向导"], ["tools", "原始配置预览", "config"],
];

export function SettingsPanel({ id, active, children }: PropsWithChildren<{ id: SettingsSection; active: SettingsSection }>) {
  return <Box role="tabpanel" id={"settings-panel-" + id} aria-labelledby={"settings-tab-" + id}
    hidden={active !== id} tabIndex={0} sx={{
      display: active === id ? "block" : "none", minWidth: 0, scrollMarginTop: 160, outlineOffset: 6,
      "& > .MuiCard-root": { border: 0, borderRadius: 0, boxShadow: "none", bgcolor: "transparent", overflow: "visible" },
      "& > .MuiCard-root > .MuiCardContent-root": { p: 0 },
      "& > .MuiCard-root + .MuiCard-root": { mt: 4, pt: 3.5, borderTop: 1, borderColor: "divider" },
      "& .MuiTypography-h5": { fontSize: 21, fontWeight: 680, mb: 0.5 },
      "& .MuiFormHelperText-root": { mx: 0, mt: 0.75, lineHeight: 1.6 },
      "& .MuiButton-outlined:not(.Mui-disabled)": { borderColor: "divider" },
      "& .MuiButton-outlined:hover": { borderColor: "currentColor" },
      "& .MuiSwitch-root": {
        width: 44, height: 26, p: 0, flexShrink: 0, overflow: "visible",
        "& .MuiSwitch-switchBase": { p: "3px", color: "#fff",
          "&.Mui-checked": { transform: "translateX(18px)", color: "#fff" },
          "&.Mui-checked + .MuiSwitch-track": { bgcolor: "primary.main", opacity: 1 },
          "&.Mui-disabled + .MuiSwitch-track": { opacity: 0.4 },
          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "text.primary", outlineOffset: 2 },
        },
        "& .MuiSwitch-thumb": { width: 20, height: 20, boxShadow: "0 1px 3px #0003" },
        "& .MuiSwitch-track": { opacity: 1, borderRadius: "16px", bgcolor: "action.disabled" },
      },
    }}>
    {children}
  </Box>;
}

export default function SettingsShell({ active, onSectionChange, dirty, onSave, children }: PropsWithChildren<{
  active: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  dirty: boolean;
  onSave: () => void;
}>) {
  const wide = useMediaQuery("(min-width: 1050px)");
  const top = useRef<HTMLDivElement>(null);
  const previous = useRef(active);
  const [jump, setJump] = useState<typeof topics[number]>();
  useLayoutEffect(() => {
    if (previous.current !== active || jump) {
      top.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
      previous.current = active;
    }
    if (!jump || active !== jump[0]) return;
    const panel = document.getElementById("settings-panel-" + active);
    const field = jump[2] && (document.getElementById("setting-" + jump[2]) ??
      panel?.querySelector<HTMLElement>('[name="' + jump[2] + '"]'));
    const target = field || panel;
    if (target) {
      const focus = target.matches("input, textarea, button") ? target :
        target.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, [role="combobox"], button') ?? target;
      focus.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: field ? "center" : "start", behavior: "instant" });
    }
    setJump(undefined);
  }, [active, jump]);

  return <Box sx={{ minWidth: 0, maxWidth: 1120, mx: "auto", pb: 4 }}>
    <Stack component="header" direction="row" alignItems="center" gap={1.5} flexWrap="wrap" sx={{
      position: "sticky", top: 0, zIndex: 4, bgcolor: "background.paper", py: 2,
      mt: -1.5, mb: 3.5, borderBottom: 1, borderColor: "divider",
    }}>
      <Typography variant="h4" component="h1" fontWeight={700} sx={{ mr: "auto" }}>系统设置</Typography>
      <Autocomplete options={topics} value={null} autoHighlight blurOnSelect forcePopupIcon={false}
        sx={{ width: { xs: "100%", sm: 255, md: 300 }, order: { xs: 1, sm: 0 } }}
        getOptionLabel={option => option[1]} noOptionsText="没有匹配的设置"
        onChange={(_, option) => { if (option) { setJump(option); onSectionChange(option[0]); } }}
        renderInput={params => <TextField {...params} size="small" placeholder="搜索设置…"
          inputProps={{ ...params.inputProps, "aria-label": "搜索设置" }}
          InputProps={{ ...params.InputProps, startAdornment: <InputAdornment position="start"><Search size={17} /></InputAdornment> }} />} />
      <Stack component="span" direction="row" alignItems="center" role="status" gap={0.6}
        sx={{ fontSize: 13, color: dirty ? "warning.main" : "text.secondary" }}>
        {dirty ? <Circle fill="currentColor" size={8} /> : <Check size={15} />}
        {dirty ? "修改尚未保存" : "所有设置已同步"}
      </Stack>
      <Button variant={dirty ? "contained" : "outlined"} startIcon={<Save size={16} />} onClick={onSave}>保存全部设置</Button>
    </Stack>
    <Box ref={top} sx={{ scrollMarginTop: 160, height: 1 }} />
    <Box sx={{ display: "grid", gridTemplateColumns: wide ? "194px minmax(0,1fr)" : "minmax(0,1fr)",
      alignItems: "start", gap: wide ? 6 : 3 }}>
      <Box component="nav" aria-label="设置分类" sx={wide ? { position: "sticky", top: "103px" } : {}}>
        <Tabs value={active} onChange={(_, value: SettingsSection) => onSectionChange(value)}
          orientation={wide ? "vertical" : "horizontal"} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
          aria-label="设置分类" sx={{
            "& .MuiTabs-indicator": { display: "none" },
            "& .MuiTabs-list": { gap: 0.5 },
            "& .MuiTab-root": { minHeight: 44, justifyContent: "flex-start", borderRadius: 1.5, px: 1.5, py: 1,
              fontSize: 14, fontWeight: 500, gap: 1.25, textTransform: "none" },
            "& .MuiTab-root:hover": { bgcolor: "action.hover" },
            "& .MuiTab-root.Mui-selected": { bgcolor: "action.selected", color: "primary.main", fontWeight: 650 },
          }}>
          {sections.map(({ id, label, Icon }) => <Tab key={id} value={id} label={label} icon={<Icon size={18} />}
            iconPosition="start" id={"settings-tab-" + id} aria-controls={"settings-panel-" + id} />)}
        </Tabs>
      </Box>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </Box>
  </Box>;
}
