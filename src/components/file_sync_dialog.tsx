import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import CloudRoundedIcon from "@mui/icons-material/CloudRounded";
import CloudSyncRoundedIcon from "@mui/icons-material/CloudSyncRounded";
import CloudUploadRoundedIcon from "@mui/icons-material/CloudUploadRounded";
import ComputerRoundedIcon from "@mui/icons-material/ComputerRounded";
import DescriptionRoundedIcon from "@mui/icons-material/DescriptionRounded";
import ErrorRoundedIcon from "@mui/icons-material/ErrorRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import PictureAsPdfRoundedIcon from "@mui/icons-material/PictureAsPdfRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import SchoolRoundedIcon from "@mui/icons-material/SchoolRounded";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, ButtonBase, Checkbox, Chip,
  CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  LinearProgress, MenuItem, Stack, Step, StepButton, StepLabel, Stepper, TextField, Tooltip, Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import {
  diffGroups, formatTermName, initialSyncChoices, isActionableDiff, safeFileSegment, syncItemKey,
  type CloudConflictStrategy, type GlobalSyncPlan, type GlobalSyncSelection, type SyncPlan,
  type SyncPlanItem, type SyncPlanSelection, type SyncResolution, type SyncTarget, type SyncTargets,
} from "../lib/file_sync";
import type { Course } from "../lib/model";
import { useTasks } from "../lib/task_hooks";
import { taskManager, type Task } from "../lib/task_manager";
import { formatSize } from "../lib/utils";
import { SyncDiffActions, SyncDiffRows } from "./sync_diff_rows";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";

type SyncScope = "selected" | "current" | "folder" | "initial" | "term" | "all" | "custom";
type CloudUpdateStrategy = Exclude<CloudConflictStrategy, "ask">;
type Choices = Record<string, SyncResolution>;

const cloudStrategies: Record<CloudUpdateStrategy, string> = {
  overwrite: "覆盖更新（保留云盘历史版本）",
  rename: "重命名保留副本",
};

const targetOptions = [
  { value: "local", Icon: ComputerRoundedIcon, title: "同步到本地目录", description: "下载并按课程归档到本机硬盘，离线随时查阅" },
  { value: "cloud", Icon: CloudUploadRoundedIcon, title: "同步到交大云盘", description: "上传至 pan.sjtu.edu.cn，支持多端访问与历史版本" },
] as const;

const taskPriority = { failed: 0, running: 1, queued: 2, succeeded: 3 };
const taskStatusIcons = {
  failed: <ErrorRoundedIcon color="error" fontSize="small" />,
  queued: <ScheduleRoundedIcon color="action" fontSize="small" />,
  succeeded: <CheckCircleRoundedIcon color="success" fontSize="small" />,
};
const placeholderSx = { bgcolor: "action.hover", color: "text.secondary", borderRadius: 0.5, px: 0.5, whiteSpace: "nowrap" };

function splitPreviewPath(target: SyncTarget, path: string) {
  if (target === "cloud") {
    return { prefix: "", segments: ["交大云盘", ...path.split("/").filter(Boolean)], separator: " / " };
  }

  const segments = path.split(/[/\\]+/).filter(Boolean);
  const separator = path.includes("\\") || /^[a-z]:/i.test(path) ? " \\ " : " / ";
  if (path.startsWith("\\\\")) {
    const share = segments.splice(0, 2).join("\\");
    return { prefix: "", segments: ["\\\\" + share, ...segments], separator };
  }

  const prefix = /^[/\\]/.test(path) ? path[0] : "";
  return { prefix, segments, separator };
}

function PathPreview({ target, path, suffix = [] }: {
  target: SyncTarget;
  path: string;
  suffix?: (string | { placeholder: string })[];
}) {
  const { prefix, segments, separator } = splitPreviewPath(target, path || "根目录");
  const parts = [...segments, ...suffix];
  const driveRoot = parts.length === 1 && /^[a-z]:[/\\]+$/i.test(path);
  return (
    <>
      {prefix}
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <Box component="span" sx={{ color: "text.secondary" }}>{separator}</Box>}
          {typeof part === "string" ? part : <Box component="span" sx={placeholderSx}>{part.placeholder}</Box>}
        </Fragment>
      ))}
      {driveRoot && "\\"}
    </>
  );
}

function taskProgress(task: Task) {
  return typeof task.progress === "number" && Number.isFinite(task.progress)
    ? Math.min(100, Math.max(0, task.progress))
    : undefined;
}

function SyncTaskRow({ task, showContext }: { task: Task; showContext: boolean }) {
  const progress = taskProgress(task);
  return (
    <Stack component="li" direction="row" alignItems="center" spacing={1}
      sx={{ minHeight: 36, px: 1, borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 } }}>
      <Box sx={{ width: 20, flexShrink: 0, display: "grid", placeItems: "center" }}>
        {task.status === "running" ? <CircularProgress size={14} aria-hidden="true" /> : taskStatusIcons[task.status]}
      </Box>
      <Stack direction="row" alignItems="baseline" spacing={0.75} sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" noWrap title={task.name} sx={{ minWidth: 0 }}>{task.name}</Typography>
        {showContext && task.context && (
          <Typography variant="caption" color="text.secondary" noWrap title={task.context} sx={{ minWidth: 0, maxWidth: "45%" }}>
            {task.context}
          </Typography>
        )}
      </Stack>
      {task.status === "failed" ? (
        <Stack direction="row" alignItems="center" spacing={0.5} sx={{ flexShrink: 0 }}>
          <Tooltip title={task.error ?? "执行失败"} describeChild>
            <Typography variant="caption" color="error" tabIndex={0}>失败</Typography>
          </Tooltip>
          <Button size="small" aria-label={"重试 " + task.name} onClick={() => taskManager.retry(task.id)}
            sx={{ minWidth: 0 }}>重试</Button>
        </Stack>
      ) : (
        <Typography variant="caption" color="text.secondary" noWrap sx={{ flexShrink: 0 }}>
          {task.stage}{task.status === "running" && progress !== undefined && " " + Math.round(progress) + "%"}
        </Typography>
      )}
    </Stack>
  );
}

function coursesInCurrentTerm(courses: Course[], now: number) {
  return courses.filter(({ term }) => {
    const start = Date.parse(term.start_at ?? "");
    const end = Date.parse(term.end_at ?? "");
    return (Number.isFinite(start) || Number.isFinite(end)) && !(now < start || now >= end);
  });
}

export default function FileSyncDialog({
  course, courses, validScope, currentFolder, initialFolder, selection, targets, savePath, changeCloudStrategy, close, start, openLocalDir, openCloudDir,
}: {
  course?: Course;
  courses: Course[];
  validScope: boolean;
  currentFolder: string;
  initialFolder?: string;
  selection?: SyncPlanSelection;
  targets?: SyncTargets;
  savePath?: string;
  changeCloudStrategy: (strategy: CloudUpdateStrategy) => Promise<void>;
  close: () => void;
  start: (scopes: GlobalSyncSelection[], account: string) => string[];
  openLocalDir?: (root: string, folder: string) => void;
  openCloudDir?: (root: string, folder: string) => void;
}) {
  const currentTermCourses = useMemo(() => coursesInCurrentTerm(courses, Date.now()), [courses]);
  const [step, setStep] = useState(0);
  const [target, setTarget] = useState<SyncTarget>("local");
  const [scope, setScope] = useState<SyncScope>(() => {
    if (selection) return "selected";
    if (!validScope) return "term";
    if (!initialFolder) return "current";
    return initialFolder === currentFolder ? "folder" : "initial";
  });
  const [custom, setCustom] = useState(() => new Set(currentTermCourses.map(({ id }) => id)));
  const [includeMyFiles, setIncludeMyFiles] = useState(false);
  const [singleCloudStrategy, setSingleCloudStrategy] = useState<CloudUpdateStrategy>();
  const [multiCloudStrategy, setMultiCloudStrategy] = useState<CloudUpdateStrategy>("overwrite");
  const [targetOverrides, setTargetOverrides] = useState<Partial<Record<SyncTarget, string>>>({});
  const [pickingCloudDir, setPickingCloudDir] = useState(false);
  const [convertPdf, setConvertPdf] = useState(false);
  const [result, setResult] = useState<GlobalSyncPlan>();
  const [choices, setChoices] = useState<Record<string, Choices>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [runTaskIds, setRunTaskIds] = useState<string[]>([]);
  const tasks = useTasks();
  const radioId = useId();
  const radioRefs = useRef<Partial<Record<SyncTarget, HTMLButtonElement | null>>>({});
  const scanVersion = useRef(0);

  const singleScope = scope === "selected" || scope === "current" || scope === "folder" || scope === "initial";
  const selectionLabel = selection ? `已选 ${selection.files.length} 个文件 / ${selection.folders.length} 个文件夹` : "";
  const scopeLabel: Record<SyncScope, string> = {
    selected: selectionLabel,
    current: course ? "当前课程 · " + course.name : "全部我的文件",
    folder: "仅当前目录 · " + currentFolder,
    initial: "指定目录 · " + (initialFolder ?? ""),
    term: "本学期课程",
    all: "全部课程",
    custom: "自定义选择课程",
  };
  const targetLabel = target === "local" ? "本地目录" : "交大云盘";
  const targetOverride = targetOverrides[target];
  const displayedTarget = targetOverride ?? (target === "local" ? targets?.localDir : targets?.cloudDir);
  const savedCloudStrategy = targets?.settings.cloudConflictStrategy === "rename" ? "rename" : "overwrite";
  const cloudStrategy = singleScope ? singleCloudStrategy ?? savedCloudStrategy : multiCloudStrategy;
  const defaultResolution: SyncResolution = target === "cloud" && cloudStrategy === "rename" ? "keep" : "overwrite";
  const selectedCourses = scope === "term" ? currentTermCourses :
    scope === "all" ? courses : courses.filter((entry) => custom.has(entry.id));
  const includePersonalFiles = scope === "custom" && includeMyFiles;
  const scopeSummary = singleScope
    ? scope === "current" && course ? course.name : scopeLabel[scope]
    : (scope === "custom" ? "自定义" : scopeLabel[scope]) + " · " + selectedCourses.length + " 门" +
      (includePersonalFiles ? " · 包含我的文件" : "");
  const canScan = singleScope ? Boolean(targets) : selectedCourses.length > 0 || includePersonalFiles;
  const folderPrefix = scope === "folder" ? currentFolder : scope === "initial" ? initialFolder ?? "" : "";
  const termNames = new Set(selectedCourses.map(({ term }) => formatTermName(term.name)));
  const sharedTerm = (scope === "term" || scope === "custom") && termNames.size === 1 ? [...termNames][0] : undefined;
  const multiRoot = target === "local" ? savePath?.trim() || "本地下载根目录" : "Canvas";

  const runTasks = useMemo(() => {
    const ids = new Set(runTaskIds);
    return tasks.filter(({ id }) => ids.has(id)).sort((a, b) => taskPriority[a.status] - taskPriority[b.status]);
  }, [tasks, runTaskIds]);
  const queuedTasks = runTasks.filter(({ status }) => status === "queued");
  const runningTasks = runTasks.filter(({ status }) => status === "running");
  const failedTasks = runTasks.filter(({ status }) => status === "failed");
  const succeededCount = runTasks.filter(({ status }) => status === "succeeded").length;
  const completed = succeededCount + failedTasks.length;
  const removedCount = runTaskIds.length - runTasks.length;
  const active = runningTasks.length + queuedTasks.length > 0;
  const percent = runTasks.length
    ? (completed * 100 + runningTasks.reduce((sum, task) => sum + (taskProgress(task) ?? 0), 0)) / runTasks.length
    : 100;

  const resolutionFor = (scopeKey: string, item: SyncPlanItem) => choices[scopeKey]?.[syncItemKey(item)] ?? "skip";
  const selections: GlobalSyncSelection[] = [];
  let bytes = 0;
  let actionCount = 0;
  let deleteCount = 0;
  for (const entry of (step === 1 ? result?.scopes : undefined) ?? []) {
    if (!entry.plan) continue;
    const items = entry.plan.items.filter(isActionableDiff).flatMap((item) => {
      const resolution = resolutionFor(entry.scopeKey, item);
      if (resolution === "skip") return [];
      bytes += item.file.size;
      return [{ item, resolution }];
    });
    const deletions = !selection && singleScope && target === "local"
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
  const openTargetDir = target === "local" ? openLocalDir : openCloudDir;

  async function scan() {
    const version = ++scanVersion.current;
    setStep(1);
    setBusy(true);
    setError("");
    const outputFormat = convertPdf ? "pdf" : "original";
    try {
      let next: GlobalSyncPlan;
      if (singleScope && targets) {
        const plan = await invoke<SyncPlan>("plan_files_sync", {
          request: { course, target, folderPrefix, outputFormat, ...(selection && { selection, targetDir: targetOverride }) },
        });
        if (version !== scanVersion.current) return;
        if (!selection && target === "cloud" && singleCloudStrategy && singleCloudStrategy !== targets.settings.cloudConflictStrategy) {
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

  async function pickLocalDirectory() {
    setError("");
    try {
      const dir = await open({ directory: true, multiple: false, defaultPath: displayedTarget });
      if (typeof dir === "string") setTargetOverrides((previous) => ({ ...previous, local: dir }));
    } catch (reason) {
      setError(String(reason));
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
    <>
    <Dialog open onClose={cancel} fullWidth maxWidth="md" aria-labelledby="file-sync-title">
      <DialogTitle id="file-sync-title">{selection ? "同步所选" : "同步 Canvas 文件"}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Stepper activeStep={step} sx={{ mb: 0.5 }}>
            <Step>
              {step === 1
                ? <StepButton onClick={backToConfig}>配置同步选项</StepButton>
                : <StepLabel>配置同步选项</StepLabel>}
            </Step>
            <Step><StepLabel>检查差异并确认</StepLabel></Step>
            <Step><StepLabel>执行同步</StepLabel></Step>
          </Stepper>
          {step === 0 ? (
            <>
              <Stack role="radiogroup" aria-label="同步目标" direction={{ xs: "column", sm: "row" }} gap={1.5}>
                {targetOptions.map(({ value, Icon, title, description }) => {
                  const selected = target === value;
                  const descriptionId = radioId + "-" + value;
                  return (
                    <ButtonBase key={value} component="button" role="radio" aria-label={title}
                      aria-describedby={descriptionId} aria-checked={selected} tabIndex={selected ? 0 : -1}
                      ref={(element) => { radioRefs.current[value] = element; }}
                      onClick={() => setTarget(value)}
                      onKeyDown={(event) => {
                        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                        event.preventDefault();
                        const next = value === "local" ? "cloud" : "local";
                        setTarget(next);
                        radioRefs.current[next]?.focus();
                      }}
                      sx={(theme) => ({
                        flex: 1, minWidth: 0, p: 1.75, gap: 1.25, alignItems: "flex-start", justifyContent: "flex-start",
                        textAlign: "left", border: 1, borderRadius: 2, borderColor: selected ? "primary.main" : "divider",
                        bgcolor: selected ? alpha(theme.palette.primary.main, 0.08) : "background.paper",
                        "&:hover": { borderColor: "primary.main" },
                        "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
                      })}>
                      <Icon color={selected ? "primary" : "action"} />
                      <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
                        <Typography component="span" variant="body2" fontWeight={700} display="block">{title}</Typography>
                        <Typography component="span" id={descriptionId} variant="caption" color="text.secondary" display="block">
                          {description}
                        </Typography>
                      </Box>
                      {selected && <CheckCircleRoundedIcon color="primary" fontSize="small" />}
                    </ButtonBase>
                  );
                })}
              </Stack>
              {selection ? <Typography variant="body2">{selectionLabel}</Typography> : (
              <TextField select fullWidth size="small" label="同步范围" value={scope}
                onChange={(event) => setScope(event.target.value as SyncScope)}>
                {validScope && <MenuItem value="current">{scopeLabel.current}</MenuItem>}
                {validScope && currentFolder && <MenuItem value="folder">{scopeLabel.folder}</MenuItem>}
                {validScope && initialFolder && initialFolder !== currentFolder && <MenuItem value="initial">{scopeLabel.initial}</MenuItem>}
                <MenuItem value="term">{scopeLabel.term}</MenuItem>
                <MenuItem value="all">{scopeLabel.all}</MenuItem>
                <MenuItem value="custom">{scopeLabel.custom}</MenuItem>
              </TextField>)}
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
              <Box role="group" aria-label="同步目录预览" sx={{ p: 1.5, border: 1, borderColor: "divider", borderRadius: 1 }}>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  {singleScope ? (
                    displayedTarget !== undefined ? <PathPreview target={target} path={displayedTarget} />
                      : "正在读取同步目录…"
                  ) : (
                    <PathPreview target={target} path={multiRoot}
                      suffix={selectedCourses.length === 0 && includePersonalFiles ? ["我的Canvas文件"] : [
                        sharedTerm ? safeFileSegment(sharedTerm) : { placeholder: "<学期>" },
                        { placeholder: "<课程名>" },
                        ...(target === "local" ? ["课件"] : []),
                      ]} />
                  )}
                </Typography>
                {selection && targets ? (
                  <Stack direction="row" alignItems="center" sx={{ mt: 0.5 }} gap={0.75}>
                    <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
                      {targetOverride === undefined ? "默认同步目录" : "临时目录 · 仅用于本次同步"} · 保留课程子目录结构
                    </Typography>
                    <Button size="small" onClick={() => target === "local" ? void pickLocalDirectory() : setPickingCloudDir(true)}>
                      更改本次目录
                    </Button>
                    {targetOverride !== undefined && <Button size="small" onClick={() => {
                      setTargetOverrides((previous) => ({ ...previous, [target]: undefined }));
                    }}>恢复默认</Button>}
                  </Stack>
                ) : singleScope && target === "local" && (
                  <Typography variant="caption" color="text.secondary">下载根目录可在「设置」中修改</Typography>
                )}
              </Box>
              {target === "cloud" && (
                <TextField select size="small" label={selection ? "本次云盘更新方式" : "默认云盘更新方式"} value={cloudStrategy} onChange={(event) => {
                  const strategy = event.target.value as CloudUpdateStrategy;
                  if (singleScope) setSingleCloudStrategy(strategy); else setMultiCloudStrategy(strategy);
                }}>
                  <MenuItem value="overwrite">{cloudStrategies.overwrite}</MenuItem>
                  <MenuItem value="rename">{cloudStrategies.rename}</MenuItem>
                </TextField>
              )}
              {error && <Alert severity="error">{error}</Alert>}
              <FormControlLabel label={selection ? "Office 文档自动转为 PDF，其余文件保留原格式" : "Office 文档自动转为 PDF"} control={<Checkbox size="small" checked={convertPdf}
                onChange={(_, checked) => setConvertPdf(checked)} />} />
            </>
          ) : step === 1 ? (
            <>
              <Stack role="group" aria-label="同步配置" direction="row" flexWrap="wrap" useFlexGap gap={0.75}>
                <Chip size="small" variant="outlined" icon={target === "local" ? <ComputerRoundedIcon /> : <CloudRoundedIcon />}
                  label={targetLabel} />
                <Chip size="small" variant="outlined" icon={singleScope ? <FolderOpenRoundedIcon /> : <SchoolRoundedIcon />}
                  label={scopeSummary} />
                <Chip size="small" variant="outlined" color={convertPdf ? "primary" : "default"}
                  icon={convertPdf ? <PictureAsPdfRoundedIcon /> : <DescriptionRoundedIcon />}
                  label={convertPdf ? "Office 转 PDF" : "保持原文件"} />
                {target === "cloud" && <Chip size="small" variant="outlined" icon={<CloudSyncRoundedIcon />}
                  label={cloudStrategy === "overwrite" ? "覆盖更新" : cloudStrategies.rename} />}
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
                    <PathPreview target={target} path={singlePlan.targetDir} />
                  </Typography>
                  <Stack direction="row" useFlexGap flexWrap="wrap" gap={0.75}>
                    {diffGroups.map(({ status, title }) => (
                      <Chip key={status} size="small" variant="outlined"
                        label={title + " " + singlePlan.items.filter((item) => item.status === status).length} />
                    ))}
                    {!selection && target === "local" && <Chip size="small" variant="outlined" label={"远端已移除 " + singlePlan.remoteRemoved.length} />}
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
                    {!selection && target === "local" && singlePlan.remoteRemoved.length > 0 && (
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
                        <PathPreview target={target} path={plan.targetDir} />
                      </Typography>
                      {actionable.length ? renderDiffRows(scopeKey, actionable, "全选") :
                        <Typography variant="body2" color="text.secondary">此范围内没有待同步的文件</Typography>}
                    </AccordionDetails>
                  </Accordion>
                );
              })}
            </>
          ) : (
            <>
              {active ? (
                <Alert severity="info">同步正在后台执行，你可以随时安全关闭此窗口或切换到其他页面，后续可在页面底部的「文件任务」中查看进度。</Alert>
              ) : failedTasks.length > 0 ? (
                <Alert severity="warning">同步已结束：成功 {succeededCount} 项，失败 {failedTasks.length} 项。</Alert>
              ) : (
                <Alert severity="success">同步已完成（共完成 {succeededCount} 项）。</Alert>
              )}
              <Stack spacing={0.75}>
                <Stack direction="row" alignItems="baseline" flexWrap="wrap" useFlexGap gap={1}>
                  <Typography variant="body2" fontWeight={600}>已完成 {completed} / {runTasks.length}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    运行中 {runningTasks.length} · 排队 {queuedTasks.length} · 失败 {failedTasks.length}
                    {removedCount > 0 && " · 已移除 " + removedCount}
                  </Typography>
                  <Typography variant="body2" fontWeight={600} sx={{ ml: "auto", fontVariantNumeric: "tabular-nums" }}>
                    {Math.round(percent)}%
                  </Typography>
                </Stack>
                <LinearProgress aria-label="同步总进度" variant="determinate" value={percent} />
              </Stack>
              {runTasks.length > 0 && (
                <Box component="ul" aria-label="本次同步任务"
                  sx={{ listStyle: "none", m: 0, p: 0, maxHeight: 280, overflow: "auto", border: 1, borderColor: "divider", borderRadius: 1 }}>
                  {runTasks.map((task) => <SyncTaskRow key={task.id} task={task} showContext={!singleScope} />)}
                </Box>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap" }}>
        {step === 0 && (
          <>
            <Button onClick={cancel}>取消</Button>
            <Button variant="contained" endIcon={<ArrowForwardRoundedIcon />} disabled={!canScan} onClick={() => void scan()}>
              下一步：检查差异
            </Button>
          </>
        )}
        {step === 1 && (
          <>
            {result && (
              <Typography variant="body2" sx={{ mr: "auto", ml: 1 }}>
                {actionCount} 项操作 · 传输 {formatSize(bytes)}{deleteCount > 0 && " · 删除 " + deleteCount + " 个本地文件"}
              </Typography>
            )}
            <Button onClick={cancel}>取消</Button>
            <Button startIcon={<ArrowBackRoundedIcon />} onClick={backToConfig}>上一步</Button>
            <Button variant="contained" disabled={!result || !actionCount || busy} onClick={() => {
              if (!result) return;
              setRunTaskIds([...new Set(start(selections, result.account))]);
              setStep(2);
            }}>
              {actionCount ? "开始同步（" + actionCount + "）" : "开始同步"}
            </Button>
          </>
        )}
        {step === 2 && (active ? (
          <>
            {queuedTasks.length > 0 && (
              <Button size="small" sx={{ mr: "auto" }} onClick={() => queuedTasks.forEach(({ id }) => taskManager.cancel(id))}>
                取消排队中任务
              </Button>
            )}
            <Button variant="contained" onClick={cancel}>后台运行并关闭</Button>
          </>
        ) : (
          <>
            {singlePlan && openTargetDir && (
              <Button size="small" sx={{ mr: "auto" }} onClick={() => openTargetDir(singlePlan.targetDir, folderPrefix)}>
                {target === "local" ? "打开本地目录" : "打开交大云盘"}
              </Button>
            )}
            {failedTasks.length > 0 && (
              <Button onClick={() => failedTasks.forEach(({ id }) => taskManager.retry(id))}>重试失败项</Button>
            )}
            <Button variant="contained" onClick={cancel}>完成</Button>
          </>
        ))}
      </DialogActions>
    </Dialog>
    {pickingCloudDir && <JBoxDirPickerDialog initialPath={displayedTarget}
      close={() => setPickingCloudDir(false)} select={(path) => {
        setTargetOverrides((previous) => ({ ...previous, cloud: path }));
      }} />}
    </>
  );
}
