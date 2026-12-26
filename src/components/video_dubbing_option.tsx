import { Button, Checkbox, FormControlLabel, MenuItem, Stack, Typography } from "@mui/material";
import type { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import type { SubtitleEmbedMode } from "../lib/video_library";
import WorkspaceSelect from "./workspace_select";

export default function VideoProcessingOptions({ available, recheck, offerDubbing, dub, onDub, subtitleEmbed, onSubtitleEmbed }: ReturnType<typeof useVideoFfmpeg> & {
  offerDubbing: boolean;
  dub: boolean;
  onDub: (checked: boolean) => void;
  subtitleEmbed: SubtitleEmbedMode;
  onSubtitleEmbed: (mode: SubtitleEmbedMode) => void;
}) {
  return <Stack spacing={0.75} alignItems="flex-start">
    {offerDubbing && <FormControlLabel label="为无声 PPT 机位补录教师声音（需 ffmpeg）"
      control={<Checkbox size="small" disabled={available !== true} checked={available === true && dub}
        onChange={(_, checked) => onDub(checked)} />} />}
    <WorkspaceSelect size="small" label="字幕内嵌方式" value={available === true ? subtitleEmbed : "none"}
      onChange={(event) => onSubtitleEmbed(event.target.value as SubtitleEmbedMode)} sx={{ width: "100%", maxWidth: 370 }}>
      <MenuItem value="none">不内嵌字幕</MenuItem>
      <MenuItem value="soft" disabled={available !== true}>封装软字幕轨道（无损极速，播放器可开关）</MenuItem>
      <MenuItem value="hard" disabled={available !== true}>硬字幕烧录画面（重编码，耗时较长）</MenuItem>
    </WorkspaceSelect>
    {subtitleEmbed !== "none" && <Typography variant="caption" color="text.secondary">无字幕时仍导出视频，结果中会标明。</Typography>}
    {available === false && <Stack direction="row" alignItems="center" gap={0.5}>
      <Typography variant="caption" color="text.secondary">未检测到 ffmpeg，安装后可补声和内嵌字幕。</Typography>
      <Button size="small" onClick={recheck}>重新检测</Button>
    </Stack>}
    {available === undefined && <Typography variant="caption" color="text.secondary">正在检测 ffmpeg…</Typography>}
  </Stack>;
}
