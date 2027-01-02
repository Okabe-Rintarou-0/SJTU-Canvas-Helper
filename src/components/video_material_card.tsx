import { Alert, Button, LinearProgress, Checkbox, FormControlLabel, Stack, Typography } from "@mui/material";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import SlideshowRoundedIcon from "@mui/icons-material/SlideshowRounded";
import SubtitlesRoundedIcon from "@mui/icons-material/SubtitlesRounded";
import type { ReactNode } from "react";
import type { useVideoTrackAvailability } from "../lib/use_video_track_availability";
import type { CanvasVideo } from "../lib/model";
import { recordingMaterialAvailability, videoMaterialMessages } from "../lib/video_library";

const materials = {
  video: { label: "视频", Icon: SmartDisplayRoundedIcon },
  ppt: { label: "PPT PDF", Icon: SlideshowRoundedIcon },
  subtitle: { label: "字幕", Icon: SubtitlesRoundedIcon },
};

export default function VideoMaterialCard({ kind, checked, onChange, summary, children }: {
  kind: keyof typeof materials;
  checked: boolean;
  onChange: (checked: boolean) => void;
  summary: string;
  children: ReactNode;
}) {
  const { label, Icon } = materials[kind];
  return <Stack role="group" aria-label={label} spacing={1} sx={{ borderBottom: 1, borderColor: "divider", py: 1, minWidth: 0 }}>
    <Stack direction="row" alignItems="center" columnGap={1.25} flexWrap="wrap">
      <FormControlLabel sx={{ ml: 0, mr: 0 }} control={<Checkbox size="small" checked={checked} onChange={(_, next) => onChange(next)} />}
        label={<Stack direction="row" alignItems="center" gap={0.75}>
          <Icon fontSize="small" color={checked ? "primary" : "action"} />
          <Typography variant="body2" fontWeight={700}>{label}</Typography>
        </Stack>} />
      <Typography variant="caption" color="text.secondary">{summary}</Typography>
    </Stack>
    {checked && children && <Stack gap={1} sx={{ pl: { xs: .5, sm: 1.25 }, ml: .5, borderLeft: 2,
      borderColor: "divider", "& .MuiFormControlLabel-root": { ml: 0, mr: 1 }, "& .MuiCheckbox-root": { p: .5 } }}>{children}</Stack>}
  </Stack>;
}

export function VideoMaterialReadiness({ kind, recordings }: { kind: "ppt" | "subtitle"; recordings: CanvasVideo[] }) {
  const states = recordings.map((video) => recordingMaterialAvailability(video, kind));
  return <>
    {states.includes("legacy") && <Alert severity="info">
      {recordings.length === 1 ? "该小节来自旧版课堂视频，" : "部分小节来自旧版课堂视频，"}不提供{kind === "ppt" ? " PPT" : "字幕"}。
    </Alert>}
    {states.includes("pending") && <Alert severity="info">
      {recordings.length === 1 ? "该小节的" : "部分小节的"}{kind === "ppt" ? videoMaterialMessages.pptPending : videoMaterialMessages.subtitlePending}。
    </Alert>}
  </>;
}

export function TrackCheck({ availability, retry }: ReturnType<typeof useVideoTrackAvailability>) {
  if (!availability || availability.loading) return <>
    <LinearProgress aria-label="正在读取可用机位" />
  </>;
  const { failed, checked, total, sampled, error } = availability;
  if (!total) return null;
  return <>
    {!!failed && <Alert severity="warning" action={<Button size="small" onClick={retry}>重试</Button>}>
      {checked} 小节中有 {failed} 节未能确认机位。{error?.includes("频繁") ? "平台限流，已暂停检查。" : error}
    </Alert>}
    {sampled && <Typography variant="caption" color="text.secondary">已抽查 {checked} / {total} 小节，机位因教室而异</Typography>}
  </>;
}
