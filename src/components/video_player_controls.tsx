import { useState, type MouseEvent, type ReactNode } from "react";
import { Box, Button, IconButton, Slider, Stack, Typography } from "@mui/material";
import { X } from "lucide-react";
import FullscreenRoundedIcon from "@mui/icons-material/FullscreenRounded";
import FullscreenExitRoundedIcon from "@mui/icons-material/FullscreenExitRounded";
import PauseRoundedIcon from "@mui/icons-material/PauseRounded";
import PictureInPictureAltRoundedIcon from "@mui/icons-material/PictureInPictureAltRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import SettingsRoundedIcon from "@mui/icons-material/SettingsRounded";
import SkipNextRoundedIcon from "@mui/icons-material/SkipNextRounded";
import VolumeOffRoundedIcon from "@mui/icons-material/VolumeOffRounded";
import VolumeUpRoundedIcon from "@mui/icons-material/VolumeUpRounded";
import { chapterAt, playbackTime } from "../lib/video_playback";
import type { VideoChapterSegment } from "../lib/video_library";

export type PlayerPanel = "speed" | "camera" | "subtitle" | "settings" | "chapters";

export function PlayerIcon({ label, children, onClick, pressed }: {
  label: string;
  children: ReactNode;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  pressed?: boolean;
}) {
  return <IconButton size="small" color="inherit" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}
    sx={{ p: 0.5, "& svg": { fontSize: 20 } }}>{children}</IconButton>;
}

export function PlayerPill({ children, action, onDismiss }: { children: ReactNode; action?: ReactNode; onDismiss?: () => void }) {
  return <Stack role="status" direction="row" gap={0.75} alignItems="center" sx={{
    bgcolor: "rgba(18, 20, 24, 0.88)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,.14)",
    color: "#f3f4f6", borderRadius: "12px", pl: 1.5, pr: onDismiss ? 0.75 : 1.5, py: 0.75, maxWidth: "100%", pointerEvents: "auto", flexWrap: "wrap",
    boxShadow: "0 4px 16px rgba(0,0,0,.35)",
  }}>
    <Typography variant="body2" sx={{ flex: "1 1 auto", minWidth: 0, fontSize: 13, lineHeight: 1.5, overflowWrap: "anywhere", fontWeight: 500 }}>{children}</Typography>{action}
    {onDismiss && <IconButton size="small" color="inherit" aria-label="关闭提示" onClick={onDismiss}><X size={16} /></IconButton>}
  </Stack>;
}

interface RecordingControls {
  time: number;
  duration: number;
  buffered: { start: number; end: number }[];
  start?: number;
  end?: number;
  chapters?: VideoChapterSegment[];
  next?: () => void;
  rate: number;
  camera: string;
  captions: boolean;
  seek: (time: number) => void;
  openPanel: (key: PlayerPanel, anchor: HTMLButtonElement) => void;
  panel?: PlayerPanel;
}

interface SharedControls {
  shown: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  pictureInPicture?: () => void;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  togglePlay: () => void;
  toggleMute: () => void;
  changeVolume: (volume: number) => void;
  wake: () => void;
}

type ControlsProps = SharedControls & (
  | (RecordingControls & { live?: undefined })
  | ({ live: { action: ReactNode; camera: ReactNode } } & { [K in keyof RecordingControls]?: never })
);

export default function VideoPlayerControls({
  shown, paused, muted, volume, live, time = 0, duration = 0, buffered = [], start, end, chapters = [], next, rate = 1, camera = "", captions, pictureInPicture,
  fullscreen, toggleFullscreen, togglePlay, toggleMute, changeVolume, seek, openPanel, panel, wake,
}: ControlsProps) {
  const progress = (value: number) => `${100 * Math.min(1, Math.max(0, value / (duration || 1)))}%`;
  const [hoverTime, setHoverTime] = useState<number>();
  const hoveredChapter = hoverTime === undefined ? undefined : chapterAt(chapters, hoverTime);
  const boundaries = [...new Set(chapters.flatMap(({ startSec, endSec }) => [startSec, endSec]))]
    .filter((value) => value > 0 && value < duration);
  const pill = (key: PlayerPanel, label: string, value: string) => <Button color="inherit" size="small" aria-label={label}
    aria-haspopup="dialog" aria-expanded={panel === key} onClick={(event) => openPanel?.(key, event.currentTarget)}
    sx={{
      minWidth: 0, px: 0.75, py: 0.15, minHeight: 24, whiteSpace: "nowrap", fontSize: "inherit", fontWeight: 500,
      borderRadius: "4px", bgcolor: panel === key ? "rgba(255,255,255,.24)" : "rgba(255,255,255,.1)",
      "&:hover": { bgcolor: "rgba(255,255,255,.2)" },
    }}>{value}</Button>;
  return <Box role="group" aria-label="视频播放控件" onFocus={wake} sx={{
    position: "absolute", inset: "auto 0 0", px: 1.25, pb: 0.75, color: "#fff",
    background: "linear-gradient(transparent, rgba(0,0,0,.88) 50%)", opacity: shown ? 1 : 0, transition: "opacity 180ms",
    pointerEvents: shown ? "auto" : "none", fontSize: 12,
    "&:has(:focus-visible)": { opacity: 1, pointerEvents: "auto" },
    "& .MuiButtonBase-root.Mui-focusVisible": { outlineColor: "white" },
    "@container (width < 480px)": {
      px: 0.75, fontSize: 11,
      "& .control-row": { flexWrap: "wrap", rowGap: 0, "& > :last-child": { marginLeft: "auto" } },
      "& .volume-slider": { width: 36 },
      "& .chapter-title": { display: "none" },
    },
  }}>
    {live ? <Box height={18} /> : <Box onPointerMove={(event) => {
      const { left, width } = event.currentTarget.getBoundingClientRect();
      if (duration && width) setHoverTime(duration * Math.min(1, Math.max(0, (event.clientX - left) / width)));
    }} onPointerLeave={() => setHoverTime(undefined)} sx={{ position: "relative", height: 20, display: "flex", alignItems: "center" }}>
      {buffered.map((range) => <Box key={range.start} aria-hidden sx={{
        position: "absolute", left: progress(range.start), width: progress(range.end - range.start),
        height: 3, bgcolor: "rgba(255,255,255,.35)", borderRadius: 3,
      }} />)}
      <Slider aria-label="播放进度" getAriaValueText={playbackTime} size="small" min={0} max={duration || 1} step={0.1}
        disabled={!duration} value={duration ? Math.min(time, duration) : 0} onChange={(_, value) => seek?.(value as number)}
        sx={{ color: "#fff", height: 3, py: 1, "& .MuiSlider-rail": { opacity: 0.2 }, "& .MuiSlider-thumb": { width: 10, height: 10 } }} />
      {boundaries.map((seconds) => <Box key={seconds} aria-hidden data-chapter-boundary={seconds} sx={{
        position: "absolute", left: progress(seconds), height: 5, width: "2px", bgcolor: "#9199a7",
        boxShadow: "0 0 0 1px rgba(0,0,0,.6)", pointerEvents: "none",
      }} />)}
      {shown && duration > 0 && hoverTime !== undefined && <Box role="tooltip" sx={{
        position: "absolute", bottom: "100%", left: `clamp(7ch, ${progress(hoverTime)}, 100% - 7ch)`,
        transform: "translateX(-50%)", bgcolor: "rgba(20,22,26,.96)", color: "#fff",
        border: "1px solid rgba(255,255,255,.18)", borderRadius: "6px", px: 1, py: 0.5,
        maxWidth: "16ch", overflowWrap: "anywhere", pointerEvents: "none", textAlign: "center",
      }}>
        <Box sx={{ fontVariantNumeric: "tabular-nums" }}>{playbackTime(hoverTime)}</Box>
        {hoveredChapter?.title}
      </Box>}
      {duration > 0 && start !== undefined && <Box title="课前非授课片段" sx={{ position: "absolute", bottom: 0, left: 0, height: 4, width: progress(start), bgcolor: "rgba(170,179,198,.6)", borderRadius: "2px" }} />}
      {end !== undefined && duration > end && <Box title="课后非授课片段" sx={{ position: "absolute", bottom: 0, right: 0, height: 4, width: progress(duration - end), bgcolor: "rgba(170,179,198,.6)", borderRadius: "2px" }} />}
    </Box>}
    <Stack className="control-row" direction="row" justifyContent="space-between" alignItems="center" gap={0.5}>
      <Stack direction="row" alignItems="center" gap={0.25} sx={{ minWidth: 0 }}>
        <PlayerIcon label={paused ? "播放" : "暂停"} onClick={togglePlay}>{paused ? <PlayArrowRoundedIcon /> : <PauseRoundedIcon />}</PlayerIcon>
        {next && <PlayerIcon label="播放下一节" onClick={next}><SkipNextRoundedIcon /></PlayerIcon>}
        <PlayerIcon label={muted ? "取消静音" : "静音"} pressed={muted} onClick={toggleMute}>{muted ? <VolumeOffRoundedIcon /> : <VolumeUpRoundedIcon />}</PlayerIcon>
        <Slider className="volume-slider" aria-label="音量" size="small" value={muted ? 0 : volume} min={0} max={1} step={0.05}
          onChange={(_, value) => changeVolume(value as number)} sx={{ width: 48, mx: 0.75, color: "inherit", "& .MuiSlider-thumb": { width: 9, height: 9 } }} />
        {live ? live.action : <Typography component="span" sx={{ whiteSpace: "nowrap", fontSize: "inherit", fontVariantNumeric: "tabular-nums" }}>
          {playbackTime(time)} / {duration ? playbackTime(duration) : "--:--"}
        </Typography>}
        {chapters.length > 0 && <Typography className="chapter-title" noWrap variant="caption" sx={{ opacity: 0.8, mx: 0.5 }}>
          {chapterAt(chapters, time)?.title}
        </Typography>}
      </Stack>
      <Stack direction="row" alignItems="center" gap={0.4} sx={{ flexShrink: 0 }}>
        {live ? live.camera : <>
        {chapters.length > 0 && pill("chapters", "分段", "分段")}
        {pill("speed", "倍速", `${Number.isInteger(rate) ? rate.toFixed(1) : rate}x`)}
        {pill("camera", "机位与播放源", camera)}
        {pill("subtitle", "字幕", captions ? "字幕" : "CC")}
        <PlayerIcon label="播放设置" pressed={panel === "settings"} onClick={(event) => openPanel?.("settings", event.currentTarget)}><SettingsRoundedIcon /></PlayerIcon>
        </> }
        {pictureInPicture && <PlayerIcon label="系统画中画" onClick={pictureInPicture}><PictureInPictureAltRoundedIcon /></PlayerIcon>}
        <PlayerIcon label={fullscreen ? "退出全屏" : "全屏"} pressed={fullscreen} onClick={toggleFullscreen}>{fullscreen ? <FullscreenExitRoundedIcon /> : <FullscreenRoundedIcon />}</PlayerIcon>
      </Stack>
    </Stack>
  </Box>;
}
