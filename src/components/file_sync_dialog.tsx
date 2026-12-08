
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions,
  DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, TextField, Typography,
} from "@mui/material";
import { useState } from "react";
import type { Course } from "../lib/model";
import type { PlanStatus, SyncPlan, SyncPlanItem, SyncResolution, SyncSelection, SyncTarget, SyncTargetSettings, SyncTargets } from "../lib/file_sync";
import { formatSize } from "../lib/utils";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";

const groups: { status: PlanStatus; title: string }[] = [
  { status: "new", title: "新增" }, { status: "remote_updated", title: "远端更新" },
  { status: "conflict", title: "冲突" }, { status: "up_to_date", title: "已最新" },
  { status: "unavailable", title: "不可下载" },
];
const actionable = (item: SyncPlanItem) => item.status === "new" || item.status === "remote_updated" || item.status === "conflict";
const itemKey = (item: SyncPlanItem) => item.file.id + ":" + item.file.uuid;

function ResolutionPicker({ target, label, value, change }: {
  target: SyncTarget;
  label: string;
  value: SyncResolution | "";
  change: (value: SyncResolution) => void;
}) {
  return (
    <TextField select size="small" label={label} value={value} onChange={(event) => change(event.target.value as SyncResolution)} sx={{ minWidth: 184 }}>
      {value === "" && <MenuItem value="" disabled>选择处理方式</MenuItem>}
      <MenuItem value="overwrite">{target === "cloud" ? "覆盖更新（保留云盘历史版本）" : "覆盖更新"}</MenuItem>
      <MenuItem value="keep">{target === "cloud" ? "重命名保留副本" : "保留本地并另存新版"}</MenuItem>
      <MenuItem value="skip">跳过</MenuItem>
    </TextField>
  );
}

export default function FileSyncDialog({ course, currentFolder, initialFolder, initialTarget, targets, changeTargets, close, start }: {
  course?: Course;
  currentFolder: string;
  initialFolder?: string;
  initialTarget: SyncTarget;
  targets: SyncTargets;
  changeTargets: (patch: Partial<SyncTargetSettings>) => Promise<unknown>;
  close: () => void;
  start: (selection: SyncSelection) => void;
}) {
  const [target, setTarget] = useState<SyncTarget>(initialTarget);
  const [folder, setFolder] = useState(initialFolder ?? "");
  const [pdf, setPdf] = useState(false);
  const [plan, setPlan] = useState<SyncPlan>();
  const [choices, setChoices] = useState<Record<string, SyncResolution>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [cloudPicker, setCloudPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const defaultResolution = target === "cloud" && targets.settings.cloudConflictStrategy === "rename" ? "keep" : "overwrite";
  const resolutionFor = (item: SyncPlanItem) => choices[itemKey(item)] ?? "skip";
  const selections = plan?.items.filter((item) => actionable(item) && resolutionFor(item) !== "skip")
    .map((item) => ({ item, resolution: resolutionFor(item) })) ?? [];
  const removedSelection = plan?.remoteRemoved.filter((item) => removed.has(item.key)) ?? [];
  const bytes = selections.reduce((size, { item }) => size + item.file.size, 0);
  const total = plan?.items.reduce((size, item) => size + item.file.size, 0) ?? 0;
  const actionCount = selections.length + removedSelection.length;

  async function preview() {
    setBusy(true);
    setError("");
    try {
      const next = await invoke<SyncPlan>("plan_files_sync", { request: {
        course, target, folderPrefix: folder, outputFormat: pdf ? "pdf" : "original",
      } });
      setChoices(Object.fromEntries(next.items.filter((item) => item.status === "new" || item.status === "remote_updated")
        .map((item) => [itemKey(item), item.status === "new" ? "overwrite" : defaultResolution])));
      setRemoved(new Set());
      setPlan(next);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function changeLocalDirectory() {
    const dir = await open({ directory: true, multiple: false, defaultPath: targets.localDir });
    if (typeof dir === "string") await changeTargets({ localDir: dir });
  }

  function updateTargets(action: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    void action().catch((reason) => setError(String(reason))).finally(() => setBusy(false));
  }

  function setGroup(items: SyncPlanItem[], choice: SyncResolution) {
    setChoices((previous) => ({ ...previous, ...Object.fromEntries(items.map((item) => [itemKey(item), choice])) }));
  }

  return (
    <>
      <Dialog open onClose={close} fullWidth maxWidth="md" aria-labelledby="file-sync-title">
        <DialogTitle id="file-sync-title">{plan ? "检查同步差异" : "同步 Canvas 文件"}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            {error && <Alert severity="error">{error}</Alert>}
            {!plan ? <>
              <Stack direction={{ xs: "column", sm: "row" }} gap={1.5}>
                <TextField select fullWidth size="small" label="同步到" value={target} disabled={busy} onChange={(event) => setTarget(event.target.value as SyncTarget)}>
                  <MenuItem value="local">本地目录</MenuItem>
                  <MenuItem value="cloud">交大云盘</MenuItem>
                </TextField>
                <TextField select fullWidth size="small" label="同步范围" value={folder} disabled={busy} onChange={(event) => setFolder(event.target.value)}>
                  <MenuItem value="">{course ? "整门课程" : "全部我的文件"}</MenuItem>
                  {currentFolder && <MenuItem value={currentFolder}>仅当前目录 · {currentFolder}</MenuItem>}
                  {initialFolder && initialFolder !== currentFolder && <MenuItem value={initialFolder}>{initialFolder}</MenuItem>}
                </TextField>
              </Stack>
              <Box sx={{ p: 1.5, border: 1, borderColor: "divider", borderRadius: 1 }}>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{target === "local" ? targets.localDir : targets.cloudDir || "云盘根目录"}</Typography>
                <Stack direction="row" spacing={1}>
                  <Button size="small" disabled={busy} onClick={() => target === "cloud" ? setCloudPicker(true) : updateTargets(changeLocalDirectory)}>
                    {target === "local" ? "更改目录" : "选择云盘目录"}
                  </Button>
                  <Button size="small" disabled={busy || (target === "local" ? targets.settings.localDir : targets.settings.cloudDir) == null}
                    onClick={() => updateTargets(() => changeTargets(target === "local" ? { localDir: null } : { cloudDir: null }))}>恢复默认</Button>
                </Stack>
              </Box>
              {target === "cloud" && <TextField select size="small" label="默认云盘更新方式"
                value={targets.settings.cloudConflictStrategy} disabled={busy}
                onChange={(event) => updateTargets(() => changeTargets({ cloudConflictStrategy: event.target.value === "rename" ? "rename" : "overwrite" }))}>
                <MenuItem value="overwrite">覆盖更新（保留云盘历史版本）</MenuItem>
                <MenuItem value="rename">重命名保留副本</MenuItem>
                {targets.settings.cloudConflictStrategy === "ask" && <MenuItem value="ask" disabled>检测到同名文件时停止</MenuItem>}
              </TextField>}
              <FormControlLabel label="Office 文档自动转为 PDF" control={<Checkbox checked={pdf} disabled={busy} onChange={(_, value) => setPdf(value)} />} />
            </> : <>
              <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{target === "cloud" ? "交大云盘 / " : ""}{plan.targetDir || "根目录"}</Typography>
              <Stack direction="row" useFlexGap flexWrap="wrap" gap={0.75}>
                {groups.map(({ status, title }) => <Chip key={status} size="small" variant="outlined" label={title + " " + plan.items.filter((item) => item.status === status).length} />)}
                <Chip size="small" variant="outlined" label={"远端已移除 " + plan.remoteRemoved.length} />
                <Chip size="small" label={"合计 " + formatSize(total)} />
              </Stack>
              {!!plan.items.find((item) => item.legacyPath) && (
                <Alert severity="info">部分文件仍在旧版下载目录。同步会在原位置更新这些文件，新文件保存到上方显示的目录。</Alert>
              )}
              <Box>
                {groups.map(({ status, title }) => {
                  const items = plan.items.filter((item) => item.status === status);
                  if (!items.length) return null;
                  const editable = actionable(items[0]);
                  const count = items.filter((item) => resolutionFor(item) !== "skip").length;
                  return (
                    <Accordion key={status} defaultExpanded={editable} disableGutters elevation={0} sx={{ border: 1, borderColor: "divider", mb: 1 }}>
                      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                        <Typography fontWeight={600}>{title}（{items.length}）</Typography>
                      </AccordionSummary>
                      <AccordionDetails>
                        {editable && <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" gap={1} sx={{ mb: 1 }}>
                          <FormControlLabel label={"全选" + title} control={<Checkbox checked={count === items.length} indeterminate={count > 0 && count < items.length}
                            onChange={(_, check) => setGroup(items, check ? defaultResolution : "skip")} />} />
                          {status !== "new" && <ResolutionPicker target={target} label={"批量处理" + title} value="" change={(choice) => setGroup(items, choice)} />}
                        </Stack>}
                        <Stack sx={{ maxHeight: 300, overflow: "auto" }}>
                          {items.map((item) => (
                            <Stack key={itemKey(item)} direction={{ xs: "column", sm: "row" }} alignItems={{ sm: "center" }}
                              gap={1} sx={{ py: 1, px: 0.5, borderTop: 1, borderColor: "divider" }}>
                              {editable && <Checkbox size="small" checked={resolutionFor(item) !== "skip"} inputProps={{ "aria-label": "选择 " + item.outputName }}
                                onChange={(_, check) => setGroup([item], check ? defaultResolution : "skip")} />}
                              <Box sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                                <Typography variant="body2">{item.outputName}</Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {[item.relativeFolder, formatSize(item.file.size), item.reason].filter(Boolean).join(" · ")}
                                </Typography>
                                {item.legacyPath && <Typography display="block" variant="caption" color="text.secondary">{item.legacyPath}</Typography>}
                              </Box>
                              {editable && status !== "new" && <ResolutionPicker target={target} label={"处理 " + item.outputName}
                                value={resolutionFor(item)} change={(choice) => setGroup([item], choice)} />}
                            </Stack>
                          ))}
                        </Stack>
                      </AccordionDetails>
                    </Accordion>
                  );
                })}
                {plan.remoteRemoved.length > 0 && (
                  <Accordion disableGutters elevation={0} sx={{ border: 1, borderColor: "divider" }}>
                    <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}><Typography fontWeight={600}>远端已移除（{plan.remoteRemoved.length}）</Typography></AccordionSummary>
                    <AccordionDetails>
                      <Alert severity="warning" sx={{ mb: 1 }}>勾选后会永久删除对应的本地文件。请先确认这些副本无需保留。</Alert>
                      {plan.remoteRemoved.map((item) => <FormControlLabel key={item.key} sx={{ display: "flex" }}
                        label={(item.relativeFolder ? item.relativeFolder + "/" : "") + item.name + (item.canDelete ? "" : "（目录外，保留）")}
                        control={<Checkbox disabled={!item.canDelete} checked={removed.has(item.key)} onChange={(_, checked) => {
                          setRemoved((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(item.key); else next.delete(item.key);
                            return next;
                          });
                        }} />} />)}
                    </AccordionDetails>
                  </Accordion>
                )}
                {plan.items.length + plan.remoteRemoved.length === 0 && <Typography color="text.secondary">此范围内没有文件</Typography>}
              </Box>
            </>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ flexWrap: "wrap" }}>
          {plan && <Typography variant="body2" sx={{ mr: "auto", ml: 1 }}>
            {actionCount} 项操作 · 传输 {formatSize(bytes)}{removedSelection.length ? " · 删除 " + removedSelection.length + " 个本地文件" : ""}
          </Typography>}
          <Button onClick={close}>取消</Button>
          {plan ? <>
            <Button onClick={() => setPlan(undefined)}>返回设置</Button>
            <Button variant="contained" disabled={!actionCount} onClick={() => start({ target, targetDir: plan.targetDir, items: selections, removed: removedSelection })}>开始同步</Button>
          </> : <Button variant="contained" disabled={busy} onClick={() => void preview()}>{busy ? "正在检查差异…" : "检查差异"}</Button>}
        </DialogActions>
      </Dialog>
      {cloudPicker && <JBoxDirPickerDialog initialPath={targets.settings.cloudDir ?? ""} close={() => setCloudPicker(false)}
        select={(cloudDir) => changeTargets({ cloudDir })} />}
    </>
  );
}
