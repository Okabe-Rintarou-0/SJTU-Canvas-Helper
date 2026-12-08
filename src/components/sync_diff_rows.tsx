import type { ReactNode } from "react";
import { Box, Checkbox, Chip, FormControlLabel, MenuItem, Select, Stack, Tooltip, Typography } from "@mui/material";
import { isActionableDiff, joinCloudPath, syncItemKey, type SyncPlanItem, type SyncResolution, type SyncTarget } from "../lib/file_sync";
import { formatSize } from "../lib/utils";

function ResolutionPicker({ target, label, value, change, bulk = false }: {
  target: SyncTarget;
  label: string;
  value: SyncResolution | "";
  change: (value: SyncResolution) => void;
  bulk?: boolean;
}) {
  const options = {
    overwrite: "覆盖更新",
    keep: target === "cloud" ? "重命名保留副本" : "另存新版",
    skip: "跳过",
  };
  return (
    <Select size="small" variant="standard" disableUnderline displayEmpty inputProps={{ "aria-label": label }}
      value={value} onChange={(event) => change(event.target.value as SyncResolution)}
      renderValue={(choice) => choice ? (bulk ? "全部：" : "") + options[choice] : "全部设为…"}
      sx={{ flexShrink: 0, width: 168, minWidth: 168, fontSize: "0.8rem", color: "text.secondary", "& .MuiSelect-select": { py: 0.25, textAlign: "right" } }}>
      <MenuItem dense value="overwrite">{target === "cloud" ? "覆盖更新（保留云盘历史版本）" : options.overwrite}</MenuItem>
      <MenuItem dense value="keep">{options.keep}</MenuItem>
      <MenuItem dense value="skip">{options.skip}</MenuItem>
    </Select>
  );
}

interface DiffControls {
  target: SyncTarget;
  items: SyncPlanItem[];
  defaultResolution: SyncResolution;
  resolutionFor: (item: SyncPlanItem) => SyncResolution;
  setGroup: (items: SyncPlanItem[], choice: SyncResolution) => void;
}

export function SyncDiffActions({ target, items, defaultResolution, resolutionFor, setGroup, label }: DiffControls & {
  label: string;
}) {
  const eligible = items.filter(isActionableDiff);
  if (!eligible.length) return null;
  const count = eligible.filter((item) => resolutionFor(item) !== "skip").length;
  const updates = eligible.filter((item) => item.status !== "new");
  const firstResolution = updates.length ? resolutionFor(updates[0]) : "";
  const sharedResolution = updates.every((item) => resolutionFor(item) === firstResolution) ? firstResolution : "";
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}
      sx={{ px: 0.5, flexShrink: 0, position: "sticky", top: 0, zIndex: 1, bgcolor: "background.paper" }}>
      <FormControlLabel label={label} control={<Checkbox size="small"
        checked={count === eligible.length} indeterminate={count > 0 && count < eligible.length}
        onChange={(_, checked) => setGroup(eligible, checked ? defaultResolution : "skip")} />} />
      {!!updates.length && <ResolutionPicker target={target} bulk label="批量设置处理方式" value={sharedResolution} change={(choice) => setGroup(updates, choice)} />}
    </Stack>
  );
}

export function SyncDiffRows({ target, items, defaultResolution, resolutionFor, setGroup, children }: DiffControls & { children?: ReactNode }) {
  return (
    <Stack sx={{ maxHeight: 340, overflow: "auto" }}>
      {children}
      {items.map((item) => {
        const path = joinCloudPath(item.relativeFolder, item.outputName);
        const resolution = resolutionFor(item);
        return (
          <Stack key={syncItemKey(item)} direction="row" alignItems="center" gap={0.75}
            sx={{ height: 36, flexShrink: 0, px: 0.5, borderTop: 1, borderColor: "divider" }}>
            {isActionableDiff(item) && <Checkbox size="small" checked={resolution !== "skip"}
              inputProps={{ "aria-label": "选择 " + path }} sx={{ p: 0.5 }}
              onChange={(_, checked) => setGroup([item], checked ? defaultResolution : "skip")} />}
            <Tooltip describeChild title={<Box sx={{ overflowWrap: "anywhere" }}>
              <div>{path}</div>
              <div>{item.reason}</div>
              {item.legacyPath && <div>{item.legacyPath}</div>}
            </Box>}>
              <Typography variant="body2" noWrap tabIndex={0} sx={{ minWidth: 0, flex: 1 }}>{path}</Typography>
            </Tooltip>
            {item.legacyPath && <Chip size="small" variant="outlined" label="旧目录" sx={{ height: 18, fontSize: "0.68rem" }} />}
            <Typography variant="caption" color="text.secondary" textAlign="right" sx={{ whiteSpace: "nowrap", minWidth: "5ch" }}>
              {formatSize(item.file.size)}
            </Typography>
            {(item.status === "remote_updated" || item.status === "conflict") && <ResolutionPicker
              target={target} label={"处理 " + path} value={resolution} change={(choice) => setGroup([item], choice)} />}
          </Stack>
        );
      })}
    </Stack>
  );
}
