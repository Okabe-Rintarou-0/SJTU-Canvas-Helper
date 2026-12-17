import { Alert, Checkbox, FormControlLabel, Stack, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import SlideshowRoundedIcon from "@mui/icons-material/SlideshowRounded";
import SubtitlesRoundedIcon from "@mui/icons-material/SubtitlesRounded";
import type { ReactNode } from "react";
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
  return <Stack role="group" aria-label={label} spacing={1} sx={(theme) => ({
    border: 1, borderRadius: "10px", p: 1.25, minWidth: 0,
    borderColor: checked ? alpha(theme.palette.primary.main, 0.4) : "divider",
    bgcolor: checked ? alpha(theme.palette.primary.main, 0.04) : "background.paper",
  })}>
    <Stack direction="row" alignItems="center" columnGap={1.25} flexWrap="wrap">
      <FormControlLabel sx={{ ml: 0, mr: 0 }} control={<Checkbox size="small" checked={checked} onChange={(_, next) => onChange(next)} />}
        label={<Stack direction="row" alignItems="center" gap={0.75}>
          <Icon fontSize="small" color={checked ? "primary" : "action"} />
          <Typography variant="body2" fontWeight={700}>{label}</Typography>
        </Stack>} />
      <Typography variant="caption" color="text.secondary">{summary}</Typography>
    </Stack>
    {checked && children}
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
