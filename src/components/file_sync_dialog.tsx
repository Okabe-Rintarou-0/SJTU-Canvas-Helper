import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, Chip, Dialog,
  DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, MenuItem, Stack,
  Step, StepButton, StepLabel, Stepper, TextField, Typography,
} from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useMemo, useRef, useState } from "react";
import {
  diffGroups, initialSyncChoices, isActionableDiff, syncItemKey,
  type CloudConflictStrategy, type GlobalSyncPlan, type GlobalSyncSelection, type SyncPlan,
  type SyncPlanItem, type SyncResolution, type SyncTarget, type SyncTargets,
} from "../lib/file_sync";
import type { Course } from "../lib/model";
import { formatSize } from "../lib/utils";
import { SyncDiffActions, SyncDiffRows } from "./sync_diff_rows";

type SyncScope = "current" | "folder" | "initial" | "term" | "all" | "custom";
type CloudUpdateStrategy = Exclude<CloudConflictStrategy, "ask">;
type Choices = Record<string, SyncResolution>;

const cloudStrategies: Record<CloudUpdateStrategy, string> = {
  overwrite: "覆盖更新（保留云盘历史版本）",
  rename: "重命名保留副本",
};

function coursesInCurrentTerm(courses: Course[], now: number) {
  return courses.filter(({ term }) => {
    const start = Date.parse(term.start_at ?? "");
    const end = Date.parse(term.end_at ?? "");
    return (Number.isFinite(start) || Number.isFinite(end)) && !(now < start || now >= end);
  });
}

export default function FileSyncDialog({
  course, courses, validScope, currentFolder, initialFolder, targets, changeCloudStrategy, close, start,
}: {
  course?: Course;
  courses: Course[];
  validScope: boolean;
  currentFolder: string;
  initialFolder?: string;
  targets?: SyncTargets;
  changeCloudStrategy: (strategy: CloudUpdateStrategy) => Promise<void>;
  close: () => void;
  start: (scopes: GlobalSyncSelection[], account: string) => void;
}) {
  const currentTermCourses = useMemo(() => coursesInCurrentTerm(courses, Date.now()), [courses]);
  const [step, setStep] = useState(0);
  const [target, setTarget] = useState<SyncTarget>("local");
  const [scope, setScope] = useState<SyncScope>(() => {
    if (!validScope) return "term";
    if (!initialFolder) return "current";
    return initialFolder === currentFolder ? "folder" : "initial";
  });
  const [custom, setCustom] = useState(() => new Set(currentTermCourses.map(({ id }) => id)));
  const [includeMyFiles, setIncludeMyFiles] = useState(false);
  const [singleCloudStrategy, setSingleCloudStrategy] = useState<CloudUpdateStrategy>();
  const [multiCloudStrategy, setMultiCloudStrategy] = useState<CloudUpdateStrategy>("overwrite");
  const [convertPdf, setConvertPdf] = useState(false);
  const [result, setResult] = useState<GlobalSyncPlan>();
  const [choices, setChoices] = useState<Record<string, Choices>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scanVersion = useRef(0);

  const singleScope = scope === "current" || scope === "folder" || scope === "initial";
  const scopeLabel: Record<SyncScope, string> = {
    current: course ? "当前课程 · " + course.name : "全部我的文件",
    folder: "仅当前目录 · " + currentFolder,
    initial: "指定目录 · " + (initialFolder ?? ""),
    term: "本学期课程",
    all: "全部课程",
    custom: "自定义选择课程",
  };
  const targetLabel = target === "local" ? "本地目录" : "交大云盘";
  const savedCloudStrategy = targets?.settings.cloudConflictStrategy === "rename" ? "rename" : "overwrite";
  const cloudStrategy = singleScope ? singleCloudStrategy ?? savedCloudStrategy : multiCloudStrategy;
  const defaultResolution: SyncResolution = target === "cloud" && cloudStrategy === "rename" ? "keep" : "overwrite";
  const selectedCourses = scope === "term" ? currentTermCourses :
    scope === "all" ? courses : courses.filter((entry) => custom.has(entry.id));
  const includePersonalFiles = scope === "custom" && includeMyFiles;
  const scopeSummary = scope === "custom"
    ? scopeLabel.custom + "（" + selectedCourses.length + " 门" + (includePersonalFiles ? " · 包含我的文件" : "") + "）"
    : scope === "current" && course ? course.name : scopeLabel[scope];
  const canScan = singleScope ? Boolean(targets) : selectedCourses.length > 0 || includePersonalFiles;
  const targetPath = singleScope
    ? targets && (target === "local" ? targets.localDir : "交大云盘 / " + targets.cloudDir)
    : target === "local" ? "本地下载根目录 / 学期 / 课程名 / 课件" : "交大云盘 / Canvas / 学期 / 课程名";

  const resolutionFor = (scopeKey: string, item: SyncPlanItem) => choices[scopeKey]?.[syncItemKey(item)] ?? "skip";
  const selections: GlobalSyncSelection[] = [];
  let bytes = 0;
  let actionCount = 0;
  let deleteCount = 0;
  for (const entry of result?.scopes ?? []) {
    if (!entry.plan) continue;
    const items = entry.plan.items.filter(isActionableDiff).flatMap((item) => {
      const resolution = resolutionFor(entry.scopeKey, item);
      if (resolution === "skip") return [];
      bytes += item.file.size;
      return [{ item, resolution }];
    });
    const deletions = singleScope && target === "local"
      ? entry.plan.remoteRemoved.filter((item) => item.canDelete && removed.has(item.key))
      : [];
    if (!items.length && !deletions.length) continue;
    deleteCount += deletions.length;
    actionCount += items.length + deletions.length;
    selections.push({
      course: entry.course ?? undefined,
      selection: { target, targetDir: entry.plan.targetDir, items, removed: deletions },
    });
  }
  const singlePlan = singleScope ? result?.scopes[0]?.plan : undefined;

  async function scan() {
    const version = ++scanVersion.current;
    setStep(1);
    setBusy(true);
    setError("");
    const outputFormat = convertPdf ? "pdf" : "original";
    try {
      let next: GlobalSyncPlan;
      if (singleScope && targets) {
        const folderPrefix = scope === "folder" ? currentFolder : scope === "initial" ? initialFolder : "";
        const plan = await invoke<SyncPlan>("plan_files_sync", {
          request: { course, target, folderPrefix, outputFormat },
        });
        if (version !== scanVersion.current) return;
        if (target === "cloud" && singleCloudStrategy && singleCloudStrategy !== targets.settings.cloudConflictStrategy) {
          await changeCloudStrategy(singleCloudStrategy);
        }
        next = { account: targets.account, scopes: [{ scopeKey: "current", label: scopeLabel[scope], course, plan }] };
      } else {
        next = await invoke<GlobalSyncPlan>("plan_global_files_sync", {
          request: { courses: selectedCourses, includeMyFiles: includePersonalFiles, target, outputFormat },
        });
      }
      if (version !== scanVersion.current) return;
      setChoices(Object.fromEntries(next.scopes.flatMap(({ scopeKey, plan }) =>
        plan ? [[scopeKey, initialSyncChoices(plan.items, defaultResolution)]] : [])));
      setRemoved(new Set());
      setResult(next);
    } catch (reason) {
      if (version === scanVersion.current) setError(String(reason));
    } finally {
      if (version === scanVersion.current) setBusy(false);
    }
  }

  function backToConfig() {
    scanVersion.current++;
    setStep(0);
    setBusy(false);
    setError("");
    setResult(undefined);
  }

  function cancel() {
    scanVersion.current++;
    close();
  }

  function renderDiffRows(scopeKey: string, items: SyncPlanItem[], label: string) {
    const controls = {
      target, items, defaultResolution,
      resolutionFor: (item: SyncPlanItem) => resolutionFor(scopeKey, item),
      setGroup: (group: SyncPlanItem[], resolution: SyncResolution) => setChoices((previous) => ({
        ...previous,
        [scopeKey]: {
          ...previous[scopeKey],
          ...Object.fromEntries(group.map((item) => [
            syncItemKey(item), item.status === "new" && resolution !== "skip" ? "overwrite" : resolution,
          ])),
        },
      })),
    };
    return (
      <SyncDiffRows {...controls}>
        <SyncDiffActions {...controls} label={label} />
      </SyncDiffRows>
    );
  }

  return (
    <Dialog open onClose={cancel} fullWidth maxWidth="md" aria-labelledby="file-sync-title">
      <DialogTitle id="file-sync-title">同步 Canvas 文件</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Stepper activeStep={step} sx={{ mb: 0.5 }}>
            <Step>
              {step === 1
                ? <StepButton onClick={backToConfig}>配置同步选项</StepButton>
                : <StepLabel>配置同步选项</StepLabel>}
            </Step>
            <Step><StepLabel>检查差异并确认</StepLabel></Step>
          </Stepper>
          {step === 0 ? (
            <>
              <Stack direction={{ xs: "column", sm: "row" }} gap={1.5}>
                <TextField select fullWidth size="small" label="同步到" value={target}
                  onChange={(event) => setTarget(event.target.value as SyncTarget)}>
                  <MenuItem value="local">本地目录</MenuItem>
                  <MenuItem value="cloud">交大云盘</MenuItem>
                </TextField>
                <TextField select fullWidth size="small" label="同步范围" value={scope}
                  onChange={(event) => setScope(event.target.value as SyncScope)}>
                  {validScope && <MenuItem value="current">{scopeLabel.current}</MenuItem>}
                  {validScope && currentFolder && <MenuItem value="folder">{scopeLabel.folder}</MenuItem>}
                  {validScope && initialFolder && initialFolder !== currentFolder && <MenuItem value="initial">{scopeLabel.initial}</MenuItem>}
                  <MenuItem value="term">{scopeLabel.term}</MenuItem>
                  <MenuItem value="all">{scopeLabel.all}</MenuItem>
                  <MenuItem value="custom">{scopeLabel.custom}</MenuItem>
                </TextField>
              </Stack>
              {scope === "custom" && (
                <Stack>
                  <Stack role="group" aria-label="选择课程" sx={{ maxHeight: 220, overflow: "auto", px: 1 }}>
                    {courses.map((entry) => (
                      <FormControlLabel key={entry.id}
                        label={<>{entry.name} <Typography component="span" variant="caption" color="text.secondary">{entry.term.name}</Typography></>}
                        control={<Checkbox size="small" checked={custom.has(entry.id)} onChange={(_, checked) => setCustom((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(entry.id); else next.delete(entry.id);
                          return next;
                        })} />}
                      />
                    ))}
                  </Stack>
                  <FormControlLabel label="包含我的文件" control={<Checkbox size="small" checked={includeMyFiles}
                    onChange={(_, checked) => setIncludeMyFiles(checked)} />} />
                </Stack>
              )}
              <Box sx={{ p: 1.5, border: 1, borderColor: "divider", borderRadius: 1 }}>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{targetPath || "正在读取同步目录…"}</Typography>
                {singleScope && target === "local" && (
                  <Typography variant="caption" color="text.secondary">下载根目录可在「设置」中修改</Typography>
                )}
              </Box>
              {target === "cloud" && (
                <TextField select size="small" label="默认云盘更新方式" value={cloudStrategy} onChange={(event) => {
                  const strategy = event.target.value as CloudUpdateStrategy;
                  if (singleScope) setSingleCloudStrategy(strategy); else setMultiCloudStrategy(strategy);
                }}>
                  <MenuItem value="overwrite">{cloudStrategies.overwrite}</MenuItem>
                  <MenuItem value="rename">{cloudStrategies.rename}</MenuItem>
                </TextField>
              )}
              <FormControlLabel label="Office 文档自动转为 PDF" control={<Checkbox size="small" checked={convertPdf}
                onChange={(_, checked) => setConvertPdf(checked)} />} />
            </>
          ) : (
            <>
              <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}
                sx={{ px: 1.5, py: 0.75, bgcolor: "action.hover", borderRadius: 1 }}>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  目标：{targetLabel} · 范围：{scopeSummary} · 格式：{convertPdf ? "Office 转 PDF" : "原文件"}
                  {target === "cloud" && " · 更新方式：" + cloudStrategies[cloudStrategy]}
                </Typography>
                <Button size="small" sx={{ flexShrink: 0 }} onClick={backToConfig}>修改配置</Button>
              </Stack>
              {busy && (
                <Stack spacing={0.75} role="status">
                  <LinearProgress aria-label="正在比对文件差异" />
                  <Typography variant="caption" color="text.secondary">正在比对文件差异…</Typography>
                </Stack>
              )}
              {error && <Alert severity="error">{error}</Alert>}
              {singlePlan && (
                <>
                  <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                    {target === "cloud" && "交大云盘 / "}{singlePlan.targetDir || "根目录"}
                  </Typography>
                  <Stack direction="row" useFlexGap flexWrap="wrap" gap={0.75}>
                    {diffGroups.map(({ status, title }) => (
                      <Chip key={status} size="small" variant="outlined"
                        label={title + " " + singlePlan.items.filter((item) => item.status === status).length} />
                    ))}
                    {target === "local" && <Chip size="small" variant="outlined" label={"远端已移除 " + singlePlan.remoteRemoved.length} />}
                    <Chip size="small" label={"合计 " + formatSize(singlePlan.items.reduce((sum, item) => sum + item.file.size, 0))} />
                  </Stack>
                  {singlePlan.items.some((item) => item.legacyPath) && (
                    <Alert severity="info">部分文件仍在旧版下载目录。同步会在原位置更新这些文件，新文件保存到上方显示的目录。</Alert>
                  )}
                  <Box>
                    {diffGroups.map(({ status, title }) => {
                      const items = singlePlan.items.filter((item) => item.status === status);
                      if (!items.length) return null;
                      return (
                        <Accordion key={status} defaultExpanded={isActionableDiff(items[0])} disableGutters elevation={0}
                          sx={{ border: 1, borderColor: "divider", mb: 1 }}>
                          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                            <Typography fontWeight={600}>{title}（{items.length}）</Typography>
                          </AccordionSummary>
                          <AccordionDetails>{renderDiffRows("current", items, "全选" + title)}</AccordionDetails>
                        </Accordion>
                      );
                    })}
                    {target === "local" && singlePlan.remoteRemoved.length > 0 && (
                      <Accordion disableGutters elevation={0} sx={{ border: 1, borderColor: "divider" }}>
                        <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                          <Typography fontWeight={600}>远端已移除（{singlePlan.remoteRemoved.length}）</Typography>
                        </AccordionSummary>
                        <AccordionDetails>
                          <Alert severity="warning" sx={{ mb: 1 }}>勾选后会永久删除对应的本地文件。请先确认这些副本无需保留。</Alert>
                          {singlePlan.remoteRemoved.map((item) => (
                            <FormControlLabel key={item.key} sx={{ display: "flex" }}
                              label={(item.relativeFolder ? item.relativeFolder + "/" : "") + item.name + (item.canDelete ? "" : "（目录外，保留）")}
                              control={<Checkbox disabled={!item.canDelete} checked={removed.has(item.key)}
                                onChange={(_, checked) => setRemoved((previous) => {
                                  const next = new Set(previous);
                                  if (checked) next.add(item.key); else next.delete(item.key);
                                  return next;
                                })} />}
                            />
                          ))}
                        </AccordionDetails>
                      </Accordion>
                    )}
                    {singlePlan.items.length + singlePlan.remoteRemoved.length === 0 && (
                      <Typography color="text.secondary">此范围内没有文件</Typography>
                    )}
                  </Box>
                </>
              )}
              {!singleScope && result?.scopes.map(({ scopeKey, label, plan, error }) => {
                if (!plan) return <Alert key={scopeKey} severity="error">{label} · {error}</Alert>;
                const actionable = plan.items.filter(isActionableDiff);
                return (
                  <Accordion key={scopeKey} disableGutters elevation={0} sx={{ border: 1, borderColor: "divider" }}>
                    <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                      <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                        <Typography fontWeight={600}>{label}</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {diffGroups.slice(0, 3).map(({ status, title }) =>
                            title + " " + actionable.filter((item) => item.status === status).length).join(" · ")}
                          {" · " + formatSize(actionable.reduce((sum, item) => sum + item.file.size, 0))}
                        </Typography>
                      </Stack>
                    </AccordionSummary>
                    <AccordionDetails>
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1, overflowWrap: "anywhere" }}>
                        {target === "cloud" && "交大云盘 / "}{plan.targetDir || "根目录"}
                      </Typography>
                      {actionable.length ? renderDiffRows(scopeKey, actionable, "全选") :
                        <Typography variant="body2" color="text.secondary">此范围内没有待同步的文件</Typography>}
                    </AccordionDetails>
                  </Accordion>
                );
              })}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap" }}>
        {step === 1 && result && (
          <Typography variant="body2" sx={{ mr: "auto", ml: 1 }}>
            {actionCount} 项操作 · 传输 {formatSize(bytes)}{deleteCount > 0 && " · 删除 " + deleteCount + " 个本地文件"}
          </Typography>
        )}
        <Button onClick={cancel}>取消</Button>
        {step === 0 ? (
          <Button variant="contained" endIcon={<ArrowForwardRoundedIcon />} disabled={!canScan} onClick={() => void scan()}>
            下一步：检查差异
          </Button>
        ) : (
          <>
            <Button startIcon={<ArrowBackRoundedIcon />} onClick={backToConfig}>上一步</Button>
            <Button variant="contained" disabled={!result || !actionCount || busy}
              onClick={() => { if (result) start(selections, result.account); }}>
              {actionCount ? "开始同步（" + actionCount + "）" : "开始同步"}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
