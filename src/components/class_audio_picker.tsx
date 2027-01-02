import { useState } from "react";
import { Button, Chip, Menu, MenuItem, Stack, Typography } from "@mui/material";
import { AudioLines, ChevronDown, Image, Radio } from "lucide-react";
import type { AudioRoute, ClassClip } from "../lib/class_audio";

export default function ClassAudioPicker({ clip, native, models, change, remove, visual }: {
  visual?: boolean; remove: () => void; clip: ClassClip; native?: boolean; models: { name: string; endpoint: string }[]; change: (clip: ClassClip) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const max = clip.samples.length / 16000;
  const select = (route?: AudioRoute, declineAudio = false) => { change({ ...clip, route, declineAudio }); setAnchor(null); };
  const route = clip.route;
  const label = route?.kind === "school" ? "校内转写" : route?.kind === "astra" ? "Astra 听取" : route ? "发送原音" : !clip.snapshot ? "附加音频" : clip.declineAudio ? "不附音频" : "按需转写";
  return <Stack gap={.25} alignItems="flex-start">
    <Stack direction="row" alignItems="center" gap={.5} flexWrap="wrap" sx={{ maxWidth: "100%" }}>
    {clip.snapshot && <Chip size="small" variant="outlined" icon={<Radio size={15}/>} onDelete={remove}
      label={clip.snapshot.context.title + " 直播 " + new Date(clip.snapshot.context.capturedAt).toLocaleTimeString("zh-CN")}
      sx={{ maxWidth: "100%" }} />}
    {!max ? <Typography variant="caption" color="warning.main">未捕获声音，播放几秒后可重新提问</Typography> :
    <Button size="small" color={route ? "primary" : "inherit"} onClick={event => setAnchor(event.currentTarget)}
      aria-haspopup="menu" startIcon={<AudioLines size={15}/>} endIcon={<ChevronDown size={13}/>}>
      {label}{!clip.declineAudio && ` ${clip.seconds} 秒`}
    </Button>}
    {clip.snapshot && (clip.snapshot.frame && visual ?
      <Button size="small" aria-pressed={!!clip.includeFrame} startIcon={<Image size={15}/>}
        color={clip.includeFrame ? "primary" : "inherit"} onClick={() => change({ ...clip, includeFrame: !clip.includeFrame })}>
        {clip.includeFrame ? "已附画面" : "附上画面"}
      </Button> : <Typography variant="caption" color="text.secondary">{visual ? "未捕获画面" : "当前 Agent 不支持画面"}</Typography>)}
    </Stack>
    {route && <Typography variant="caption" color="text.secondary" sx={{ px: .75, overflowWrap: "anywhere" }}>
      {route.kind === "school" ? "发送时上传到 SJTU AI 并保留在转写记录中，Agent 收到文字。"
        : route.kind === "astra" ? `发送时由 ${route.profile}（${route.endpoint}）听取原音，Agent 收到解析结果。`
        : "发送时将原音直接交给当前 Agent。"}
    </Typography>}
    <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} disableScrollLock
      slotProps={{ paper: { sx: { maxWidth: 340, "& li": { fontSize: 13, whiteSpace: "normal" } } } }}>
      <Stack direction="row" sx={{ px: 1 }} gap={.5}>
        {[15, 30, max].filter((n,i,all) => n <= max && all.indexOf(n) === i).map(seconds =>
          <Button key={seconds} size="small" variant={clip.seconds === seconds ? "contained" : "text"}
            onClick={() => change({ ...clip, seconds })}>前 {seconds} 秒</Button>)}
      </Stack>
      {clip.snapshot && <MenuItem selected={!route && !clip.declineAudio} onClick={() => select()}>按需转写，上传前确认</MenuItem>}
      <MenuItem selected={!route && (!clip.snapshot || !!clip.declineAudio)} onClick={() => select(undefined, !!clip.snapshot)}>不附音频</MenuItem>
      {native && <MenuItem selected={route?.kind === "native"} onClick={() => select({ kind: "native" })}>原音交给当前 Agent</MenuItem>}
      {models.map(({ name, endpoint }) => <MenuItem key={name} selected={route?.kind === "astra" && route.profile === name}
        onClick={() => select({ kind: "astra", profile: name, endpoint })}>Astra 直接听取 · {name}</MenuItem>)}
      <MenuItem selected={route?.kind === "school"} onClick={() => select({ kind: "school" })}>校内转写 · SJTU AI</MenuItem>
      <Typography variant="caption" component="li" color="text.secondary" sx={{ px: 2, maxWidth: 285 }}>
        仅缓存在本机，最长 60 秒。{!native && !models.length && "当前 Agent 未声明音频能力，且未配置 Astra API。"}
      </Typography>
    </Menu>
  </Stack>;
}
