import { hasModifier, shortcuts } from "../lib/shortcuts";
import StorageRoundedIcon from "@mui/icons-material/StorageRounded";
import CloudDoneOutlinedIcon from "@mui/icons-material/CloudDoneOutlined";
import { IconButton, Stack, Tooltip } from "@mui/material";
import { assetLabel, openVideoCloudFile, openVideoSyncDestination, sourceLabels, type SyncedAsset, type VideoSyncTarget } from "../lib/video_sync";

export default function VideoSyncBadges({ assets, play, onError }: {
  assets?: SyncedAsset[];
  play: (source: VideoSyncTarget) => void;
  onError: (error: unknown) => void;
}) {
  if (!assets?.length) return null;
  return <Stack direction="row" component="span" alignItems="center">
    {(["local", "cloud"] as const).map((target) => {
      const files = assets.filter((file) => file.target === target);
      const video = files.find((file) => file.asset.kind === "video" || file.asset.kind === "composite");
      const file = video ?? files[0];
      if (!file) return null;
      const label = sourceLabels[target] + "已同步";
      const tooltip = label + " · " + [...new Set(files.map(({ asset }) => assetLabel(asset)))].join("、")
        + (video ? " · 点击播放，" + shortcuts.click + "打开目录" : target === "cloud" ? " · 点击打开云盘文件，" + shortcuts.click + "打开目录" : " · 点击打开所在目录");
      return <Tooltip key={target} title={tooltip}>
        <IconButton size="small" aria-label={label} sx={{ p: 0.4, color: "text.secondary" }} onClick={(event) => {
          event.stopPropagation();
          if (video && !hasModifier(event)) play(target);
          else void (target === "cloud" && !hasModifier(event) ? openVideoCloudFile(file.path) : openVideoSyncDestination(target, file.path, true)).catch(onError);
        }}>
          {target === "local" ? <StorageRoundedIcon sx={{ fontSize: 15 }} /> : <CloudDoneOutlinedIcon sx={{ fontSize: 15 }} />}
        </IconButton>
      </Tooltip>;
    })}
  </Stack>;
}

