import { Fragment } from "react";
import { Box, MenuItem, Typography } from "@mui/material";
import { videoSyncConflicts, type VideoSyncSettings, type VideoSyncTarget } from "../lib/video_sync";
import WorkspaceSelect from "./workspace_select";

export function PathSegments({ target, path }: { target: VideoSyncTarget; path: string }) {
  const segments = path.split(/[/\\]+/).filter(Boolean);
  if (target === "cloud") segments.unshift("交大云盘");
  const windows = target === "local" && /^[a-z]:|^\\\\/i.test(path);
  const prefix = target === "cloud" ? "" : /^\\\\/.test(path) ? "\\\\" : path.startsWith("/") ? "/" : "";
  if (segments.length > 3) segments.splice(1, segments.length - 3, "…");
  return <Typography variant="body2" title={path} sx={{ overflowWrap: "anywhere" }}>
    {prefix}{segments.map((segment, index) => <Fragment key={index}>
      {index > 0 && <Box component="span" sx={{ color: "text.secondary", px: 0.5 }}>{windows ? "\\" : "/"}</Box>}
      {segment}
    </Fragment>)}
    {windows && segments.length === 1 && "\\"}
    {!segments.length && !prefix && "请选择本地目录"}
  </Typography>;
}

export function VideoSyncConflictSelect({ value, onChange, disabled }: {
  value: VideoSyncSettings["conflict"];
  onChange: (value: VideoSyncSettings["conflict"]) => void;
  disabled?: boolean;
}) {
  return <WorkspaceSelect size="small" label="遇到同名文件" value={value ?? "rename"} disabled={disabled}
    onChange={(event) => onChange(event.target.value as VideoSyncSettings["conflict"])}>
    {Object.entries(videoSyncConflicts).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
  </WorkspaceSelect>;
}
