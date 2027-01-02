import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, Slider, Stack, Tooltip, Typography } from "@mui/material";
import { ArrowLeftRight, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { defaultComposition, type VideoComposition } from "../lib/model";

const corners = { topLeft: "左上", topRight: "右上", bottomLeft: "左下", bottomRight: "右下" } as const;

function CameraArt({ screen }: { screen: boolean }) {
  return <svg width="100%" height="100%" viewBox="0 0 320 180" preserveAspectRatio="none" aria-hidden>
    {screen ? <>
      <rect width="320" height="180" fill="#e6edf6" />
      <rect x="21" y="18" width="278" height="144" rx="5" fill="#fff" />
      <path d="M43 44H162" stroke="#283e57" strokeWidth="9"/>
      <path d="M43 69H174M43 83H154M43 97H166M43 111H135" stroke="#c0ccdb" strokeWidth="5"/>
      <path d="M201 126v-25m21 25V78m21 48V90m21 36V61" stroke="#309d93" strokeWidth="12"/>
      <path d="M43 137h47" stroke="#309d93" strokeWidth="5"/>
    </> : <>
      <rect width="320" height="180" fill="#213e40" />
      <path d="M15 14H305V146H15Z" fill="#2b5052" stroke="#658481" strokeWidth="3"/>
      <path d="M43 40H122M43 55H105M43 70H118M198 95l20-34 24 16 30-42" stroke="#bad6c8" strokeWidth="3" fill="none"/>
      <path d="M0 157H320" stroke="#152b31" strokeWidth="46"/>
      <path d="M115 180V130Q115 103 160 103T205 130V180" fill="#97b8df"/>
      <circle cx="160" cy="78" r="21" fill="#f4d7bc"/>
      <path d="M138 79Q134 46 165 54Q186 55 181 82L169 68Z" fill="#162733"/>
    </>}
  </svg>;
}

export function CompositionEditor({ value, onChange, reset = defaultComposition }: {
  value: VideoComposition; onChange: (layout: VideoComposition) => void; reset?: VideoComposition;
}) {
  const patch = (change: Partial<VideoComposition>) => onChange({ ...value, ...change });
  return <Stack gap={1.25} sx={{ minWidth: 0 }}>
    <Box role="img" aria-label={"合成示意图 · " + (value.screenMain ? "屏幕" : "教师") + "为主画面 · 小窗在" + corners[value.corner]}
      sx={{ position: "relative", aspectRatio: "16/9", width: "100%", maxWidth: 420, alignSelf: "center", overflow: "hidden", borderRadius: 1.5, lineHeight: 0 }}>
      <CameraArt screen={value.screenMain} />
      <Box sx={{ position: "absolute", width: value.size + "%", opacity: value.opacity / 100, aspectRatio: "16/9",
        [value.corner.startsWith("top") ? "top" : "bottom"]: 0, [value.corner.endsWith("Left") ? "left" : "right"]: 0 }}>
        <CameraArt screen={!value.screenMain} />
      </Box>
    </Box>
    <Stack direction="row" alignItems="center" gap={.5} flexWrap="wrap">
      <Typography variant="body2" fontWeight={600}>{value.screenMain ? "屏幕为主" : "教师为主"}</Typography>
      <Button size="small" startIcon={<ArrowLeftRight size={15}/>} onClick={() => patch({ screenMain: !value.screenMain })}>互换</Button>
      <Box flex={1} />
      <Tooltip title="恢复默认布局"><IconButton size="small" aria-label="恢复默认布局" onClick={() => onChange(reset)}><RotateCcw size={15}/></IconButton></Tooltip>
    </Stack>
    <Stack direction="row" alignItems="center" gap={1}>
      <Typography variant="body2" sx={{ minWidth: 60 }}>小窗位置</Typography>
      <Box sx={{ display: "flex", flex: 1, bgcolor: "action.hover", borderRadius: 1, p: .25 }}>
        {(Object.keys(corners) as (keyof typeof corners)[]).map(corner =>
          <Button key={corner} size="small" aria-pressed={value.corner === corner}
            color={value.corner === corner ? "primary" : "inherit"} onClick={() => patch({ corner })}
            sx={{ minWidth: 0, flex: 1, px: .25, ...(value.corner === corner && { bgcolor: "background.paper", boxShadow: 1 }) }}>{corners[corner]}</Button>)}
      </Box>
    </Stack>
    {(["size", "opacity"] as const).map(key => {
      const label = key === "size" ? "小窗宽度" : "不透明度";
      return <Stack key={key} direction="row" alignItems="center" gap={1.5}>
        <Typography variant="body2" sx={{ minWidth: 60 }}>{label}</Typography>
        <Slider size="small" aria-label={label} min={10} max={key === "size" ? 50 : 100} value={value[key]}
          getAriaValueText={n => n + "%"} onChange={(_, n) => patch({ [key]: n })} />
        <Typography variant="caption" textAlign="right" sx={{ minWidth: 36, fontVariantNumeric: "tabular-nums" }}>{value[key]}%</Typography>
      </Stack>;
    })}
  </Stack>;
}

export function CompositionTrack({ value, onChange, defaults, available }: {
  value?: VideoComposition; onChange: (layout?: VideoComposition) => void;
  defaults?: VideoComposition; available?: boolean;
}) {
  const [draft, setDraft] = useState<VideoComposition>();
  const start = value ?? defaults ?? defaultComposition;
  return <>
    <Stack direction="row" alignItems="center" gap={.25}>
      <FormControlLabel sx={{ mr: "0 !important", ml: 0 }} label="合成机位"
        control={<Checkbox size="small" disabled={available !== true} checked={!!value}
          onChange={(_, checked) => onChange(checked ? start : undefined)} />} />
      {value ? <Button size="small" aria-label="调整布局" onClick={() => setDraft(value)}
        startIcon={<SlidersHorizontal size={14}/>}>
        {value.screenMain ? "屏幕" : "教师"}为主 · {corners[value.corner]} · {value.size}%
      </Button> : <Tooltip title="调整本次合成布局">
        <span><IconButton size="small" aria-label="调整合成布局" disabled={available !== true}
          onClick={() => setDraft(start)}><SlidersHorizontal size={15}/></IconButton></span>
      </Tooltip>}
    </Stack>
    <Dialog open={!!draft} onClose={() => setDraft(undefined)} fullWidth maxWidth="xs">
      <DialogTitle sx={{ py: 1.5 }}>本次合成布局</DialogTitle>
      <DialogContent dividers>
        {draft && <CompositionEditor value={draft} onChange={setDraft} reset={defaults}/>}
        <Typography variant="caption" color="text.secondary" component="p" mt={1}>每小节合成一个 MP4，使用教师音轨。缺少机位 1 或 2 时跳过。</Typography>
      </DialogContent>
      <DialogActions sx={{ px: 2.5, py: 1.25 }}>
        <Button onClick={() => setDraft(undefined)}>取消</Button>
        <Button variant="contained" onClick={() => { onChange(draft); setDraft(undefined); }}>{value ? "本次使用" : "使用并勾选"}</Button>
      </DialogActions>
    </Dialog>
  </>;
}
