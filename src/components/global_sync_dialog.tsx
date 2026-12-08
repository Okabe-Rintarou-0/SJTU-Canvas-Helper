import { useMemo, useState } from "react";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Button, Checkbox, Dialog,
  DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, TextField, Typography,
} from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import {
  initialSyncChoices, isActionableDiff, syncItemKey,
  type GlobalSyncPlan, type GlobalSyncSelection, type SyncPlan, type SyncPlanItem, type SyncResolution, type SyncTarget,
} from "../lib/file_sync";
import type { FileOutputFormat } from "../lib/file_conversion";
import type { Course } from "../lib/model";
import { formatSize } from "../lib/utils";
import { SyncDiffActions, SyncDiffRows } from "./sync_diff_rows";

type ScopePreset = "term" | "all" | "custom";
type PdfMode = "saved" | FileOutputFormat;
type Choices = Record<string, SyncResolution>;

function defaultResolution(plan: SyncPlan, target: SyncTarget): SyncResolution {
  return target === "cloud" && plan.cloudConflictStrategy === "rename" ? "keep" : "overwrite";
}

function coursesInCurrentTerm(courses: Course[], now: number) {
  return courses.filter(({ term }) => {
    const start = Date.parse(term.start_at ?? "");
    const end = Date.parse(term.end_at ?? "");
    return (Number.isFinite(start) || Number.isFinite(end)) &&
      !(now < start || now >= end);
  });
}

export default function GlobalSyncDialog({ courses, close, start }: {
  courses: Course[];
  close: () => void;
  start: (scopes: GlobalSyncSelection[], account: string) => void;
}) {
  const currentTermCourses = useMemo(() => coursesInCurrentTerm(courses, Date.now()), [courses]);
  const [target, setTarget] = useState<SyncTarget>("local");
  const [preset, setPreset] = useState<ScopePreset>("term");
  const [custom, setCustom] = useState(() => new Set(currentTermCourses.map((course) => course.id)));
  const [includeMyFiles, setIncludeMyFiles] = useState(false);
  const [pdfMode, setPdfMode] = useState<PdfMode>("saved");
  const [result, setResult] = useState<GlobalSyncPlan>();
  const [choices, setChoices] = useState<Record<string, Choices>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedCourses = preset === "term" ? currentTermCourses :
    preset === "all" ? courses : courses.filter((course) => custom.has(course.id));

  const selections: GlobalSyncSelection[] = [];
  let totalCount = 0;
  let totalSize = 0;
  for (const scope of result?.scopes ?? []) {
    if (!scope.plan) continue;
    const scopeChoices = choices[scope.scopeKey];
    const items = scope.plan.items.filter(isActionableDiff).flatMap((item) => {
      const resolution = scopeChoices?.[syncItemKey(item)];
      if (!resolution || resolution === "skip") return [];
      totalCount++;
      totalSize += item.file.size;
      return [{ item, resolution }];
    });
    if (items.length) selections.push({
      course: scope.course ?? undefined,
      selection: { target, targetDir: scope.plan.targetDir, items, removed: [] },
    });
  }

  async function preview() {
    setBusy(true);
    setError("");
    try {
      const next = await invoke<GlobalSyncPlan>("plan_global_files_sync", { request: {
        courses: selectedCourses, includeMyFiles, target, outputFormat: pdfMode === "saved" ? null : pdfMode,
      } });
      setChoices(Object.fromEntries(next.scopes.flatMap(({ scopeKey, plan }) =>
        plan ? [[scopeKey, initialSyncChoices(plan.items, defaultResolution(plan, target))]] : [])));
      setResult(next);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  function setGroup(scopeKey: string, items: SyncPlanItem[], resolution: SyncResolution) {
    setChoices((previous) => ({
      ...previous,
      [scopeKey]: { ...previous[scopeKey], ...Object.fromEntries(items.map((item) => [syncItemKey(item), resolution])) },
    }));
  }

  return (
    <Dialog open onClose={close} fullWidth maxWidth="md" aria-labelledby="global-sync-title">
      <DialogTitle id="global-sync-title">{result ? "检查全局同步差异" : "全局同步"}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {!result ? (
          <Stack gap={1.5}>
            <Stack direction={{ xs: "column", sm: "row" }} gap={1.5}>
              <TextField select fullWidth size="small" label="同步到" value={target} disabled={busy}
                onChange={(event) => setTarget(event.target.value as SyncTarget)}>
                <MenuItem value="local">本地目录</MenuItem>
                <MenuItem value="cloud">交大云盘</MenuItem>
              </TextField>
              <TextField select fullWidth size="small" label="同步范围" value={preset} disabled={busy}
                onChange={(event) => setPreset(event.target.value as ScopePreset)}>
                <MenuItem value="term">本学期课程</MenuItem>
                <MenuItem value="all">全部课程</MenuItem>
                <MenuItem value="custom">自定义选择</MenuItem>
              </TextField>
            </Stack>
            {preset === "custom" && (
              <Stack sx={{ maxHeight: 240, overflow: "auto", px: 1 }}>
                {courses.map((course) => <FormControlLabel key={course.id}
                  label={<>{course.name} <Typography component="span" variant="caption" color="text.secondary">{course.term.name}</Typography></>}
                  control={<Checkbox size="small" checked={custom.has(course.id)} disabled={busy}
                    onChange={(_, checked) => setCustom((previous) => {
                      const next = new Set(previous);
                      if (checked) next.add(course.id); else next.delete(course.id);
                      return next;
                    })} />} />)}
              </Stack>
            )}
            <FormControlLabel label="包含我的文件" control={<Checkbox size="small" checked={includeMyFiles}
              disabled={busy} onChange={(_, checked) => setIncludeMyFiles(checked)} />} />
            <TextField select fullWidth size="small" label="Office 文档自动转为 PDF" value={pdfMode} disabled={busy}
              onChange={(event) => setPdfMode(event.target.value as PdfMode)}>
              <MenuItem value="saved">沿用各课程设置</MenuItem>
              <MenuItem value="original">全部保持原文件</MenuItem>
              <MenuItem value="pdf">全部转为 PDF</MenuItem>
            </TextField>
          </Stack>
        ) : (
          <Stack gap={1}>
            {result.scopes.map(({ scopeKey, label, plan, error }) => {
              if (!plan) return <Alert key={scopeKey} severity="error">{label} · {error}</Alert>;
              const items = plan.items;
              const newCount = items.filter((item) => item.status === "new").length;
              const updateCount = items.filter((item) => item.status === "remote_updated").length;
              const conflictCount = items.filter((item) => item.status === "conflict").length;
              const size = items.filter(isActionableDiff).reduce((sum, item) => sum + item.file.size, 0);
              const controls = {
                target, items, defaultResolution: defaultResolution(plan, target),
                resolutionFor: (item: SyncPlanItem) => choices[scopeKey]?.[syncItemKey(item)] ?? "skip",
                setGroup: (rows: SyncPlanItem[], resolution: SyncResolution) => setGroup(scopeKey, rows, resolution),
              };
              return (
                <Accordion key={scopeKey} disableGutters elevation={0} slotProps={{ transition: { unmountOnExit: true } }}
                  sx={{ border: 1, borderColor: "divider" }}>
                  <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                    <Typography variant="body2" fontWeight={600}>
                      {label} · 新增 {newCount} · 更新 {updateCount} · 冲突 {conflictCount} · {formatSize(size)}
                    </Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                    <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                      {target === "cloud" ? "交大云盘 / " : ""}{plan.targetDir || "根目录"}
                    </Typography>
                    <SyncDiffActions {...controls} label={"全选 " + label} bulkLabel="批量处理更新和冲突" />
                    <SyncDiffRows {...controls} />
                    {!items.length && <Typography variant="body2" color="text.secondary">此范围内没有文件</Typography>}
                  </AccordionDetails>
                </Accordion>
              );
            })}
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap" }}>
        {result && <Typography variant="body2" sx={{ mr: "auto", ml: 1 }}>
          {totalCount} 项操作 · 传输 {formatSize(totalSize)}
        </Typography>}
        <Button onClick={close}>取消</Button>
        {result ? <>
          <Button onClick={() => setResult(undefined)}>返回设置</Button>
          <Button variant="contained" disabled={!totalCount} onClick={() => start(selections, result.account)}>开始全局同步</Button>
        </> : <Button variant="contained" disabled={busy || (!selectedCourses.length && !includeMyFiles)}
          onClick={() => void preview()}>{busy ? "正在检查差异…" : "检查差异"}</Button>}
      </DialogActions>
    </Dialog>
  );
}
