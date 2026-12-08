import { Box, Checkbox, Chip, FormControlLabel, MenuItem, Select, Stack, Tooltip, Typography } from "@mui/material";
import { isActionableDiff, joinCloudPath, syncItemKey, type SyncPlanItem, type SyncResolution, type SyncTarget } from "../lib/file_sync";
import { formatSize } from "../lib/utils";

function ResolutionPicker({ target, label, value, change }: {
  target: SyncTarget;
  label: string;
  value: SyncResolution | "";
  change: (value: SyncResolution) => void;
}) {
  const options = {
    overwrite: "覆盖更新",
    keep: target === "cloud" ? "重命名保留副本" : "另存新版",
    skip: "跳过",
  };
  return (
    <Select size="small" variant="standard" disableUnderline displayEmpty inputProps={{ "aria-label": label }}
      value={value} onChange={(event) => change(event.target.value as SyncResolution)}
      renderValue={(choice) => choice ? options[choice] : label}
      sx={{ flexShrink: 0, fontSize: "0.8rem", color: "text.secondary", "& .MuiSelect-select": { py: 0.25 } }}>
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

export function SyncDiffActions({ target, items, defaultResolution, resolutionFor, setGroup, label, bulkLabel }: DiffControls & {
  label: string;
  bulkLabel: string;
}) {
  const eligible = items.filter(isActionableDiff);
  if (!eligible.length) return null;
  const count = eligible.filter((item) => resolutionFor(item) !== "skip").length;
  const updates = eligible.filter((item) => item.status !== "new");
  return (
    <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" gap={1} sx={{ mb: 0.5 }}>
      <FormControlLabel label={label} control={<Checkbox size="small"
        checked={count === eligible.length} indeterminate={count > 0 && count < eligible.length}
        onChange={(_, checked) => setGroup(eligible, checked ? defaultResolution : "skip")} />} />
      {!!updates.length && <ResolutionPicker target={target} label={bulkLabel} value="" change={(choice) => setGroup(updates, choice)} />}
    </Stack>
  );
}

export function SyncDiffRows({ target, items, defaultResolution, resolutionFor, setGroup }: DiffControls) {
  return (
    <Stack sx={{ maxHeight: 300, overflow: "auto" }}>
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
