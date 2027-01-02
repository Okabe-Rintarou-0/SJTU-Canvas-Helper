import { FileText, X } from "lucide-react";
import { UploadIcon } from "../lib/action_icons";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tooltip,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { path } from "@tauri-apps/api";
import { invoke } from "@tauri-apps/api/core";
import { DialogFilter, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";

import { currentDataAccount } from "../lib/app_data";
import type { Entry } from "../lib/workspace_files";
import { Autocomplete } from "@mui/material";
import { useAppMessage } from "../lib/message";

import { configStore } from "../lib/store";
import { isAccountTransitioning } from "../lib/account_transition";

// A request can outlive its dialog. Only block another attempt for that same target.
const pendingSubmissions = new Set<string>();

interface SubmitParam {
  filePaths: string[];
  comment?: string;
}

function FilesSelector({
  value,
  onChange,
  allowed_extensions,
  disabled,
}: {
  disabled: boolean;
  allowed_extensions: string[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    void Promise.all(value.map(async file => [file, await path.basename(file).catch(() => file)] as const))
      .then(entries => { if (active) setNames(Object.fromEntries(entries)); });
    return () => { active = false; };
  }, [value]);

  const handleSelectFiles = async () => {
    const filters: DialogFilter[] = allowed_extensions.length
      ? [
          {
            name: `所有文件(${allowed_extensions.join(",")})`,
            extensions: allowed_extensions,
          },
          ...allowed_extensions.map((extension) => ({
            name: extension,
            extensions: [extension],
          })),
        ]
      : [{ name: "所有文件(*)", extensions: ["*"] }];

    const selected = await open({ multiple: true, filters });
    if (selected != null) onChange([...new Set([...value, ...(Array.isArray(selected) ? selected : [selected])])]);
  };

  return <Stack gap={0.5}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
      <Typography variant="subtitle2">附件</Typography>
      <Button size="small" disabled={disabled} startIcon={<UploadIcon size={16} />} onClick={handleSelectFiles}>
        选择上传文件
      </Button>
    </Stack>
    {!!allowed_extensions.length && <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
      支持 {allowed_extensions.join("、")}
    </Typography>}
    {value.map(file => <Stack key={file} direction="row" alignItems="center" gap={1}
      sx={{ minWidth: 0, py: 0.5, borderBottom: 1, borderColor: "divider" }}>
      <FileText size={16} style={{ flexShrink: 0 }} />
      <Typography variant="body2" title={file} sx={{ flex: 1, overflowWrap: "anywhere" }}>{names[file] ?? file}</Typography>
      <Tooltip title="移除附件"><span>
        <IconButton size="small" disabled={disabled} aria-label={"移除 " + (names[file] ?? file)}
          onClick={() => onChange(value.filter(item => item !== file))}><X size={16} /></IconButton>
      </span></Tooltip>
    </Stack>)}
  </Stack>;
}

export function SubmitModal({
  open: visible,
  onCancel,
  onSubmit,
  allowed_extensions,
  courseId,
  assignmentId,
  assignmentName,
}: {
  assignmentName: string;
  open: boolean;
  allowed_extensions: string[];
  courseId: number;
  assignmentId: number;
  onCancel?: () => void;
  onSubmit?: () => void;
}) {
  const [messageApi] = useAppMessage();
  const [formData, setFormData] = useState<SubmitParam>({ filePaths: [], comment: "" });
  const [identity] = useState(() => {
    const config = configStore.getState().config.data;
    return { token: config?.token, site: config?.account_type ?? "Default" };
  });
  const credentialsMatch = () => {
    const config = configStore.getState().config.data;
    return !isAccountTransitioning() && identity.token === config?.token &&
      identity.site === (config?.account_type ?? "Default");
  };
  const [account, setAccount] = useState<string>();
  const [project, setProject] = useState<{ account: string; files: Entry[] }>();
  const [selected, setSelected] = useState<Entry[]>([]);
  useEffect(() => {
    setAccount(undefined);
    setProject(undefined);
    setSelected([]);
    if (!visible || !courseId) return;
    let ignore = false;
    void currentDataAccount().then(async account => {
      if (ignore) return;
      setAccount(account);
      const files = await invoke<Entry[]>("conversation_files", {
        action: "list", workspace: { account, workspaceCourseId: courseId, conversationId: "submission" },
      });
      if (!ignore) setProject({ account, files: files.filter(item => !item.directory) });
    }).catch(() => { /* Local file selection remains available without a workspace. */ });
    return () => { ignore = true; };
  }, [visible, courseId, assignmentId]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) {
      setFormData({ filePaths: [], comment: "" });
      setSubmitting(false);
    }
  }, [visible]);

  const handleSubmit = async () => {
    if (!formData.filePaths.length && !selected.length) {
      messageApi.warning("请至少上传一个文件");
      return;
    }

    if (!account || !credentialsMatch()) {
      messageApi.warning("无法确认当前账号，请重新打开作业。");
      return;
    }
    const { site } = identity;
    const key = JSON.stringify([account, site, courseId, assignmentId]);
    if (pendingSubmissions.has(key)) {
      messageApi.warning("这份作业仍在提交中，请等待结果。");
      return;
    }
    const sameAccount = async () => {
      const active = await currentDataAccount().catch(() => undefined);
      return credentialsMatch() && account === active;
    };
    pendingSubmissions.add(key);
    try {
      setSubmitting(true);
      messageApi.open({ key, type: "loading", duration: 0, content: "正在提交作业…" });
      await invoke("submit_assignment", {
        account, accountType: site,
        courseId,
        assignmentId,
        filePaths: formData.filePaths,
        ...(project && selected.length && { projectFiles: {
          account: project.account, files: selected.map(({ name, revision }) => ({ name, revision })),
        } }),
        comment: formData.comment || undefined,
      });
      if (!await sameAccount()) return;
      messageApi.success(assignmentName + " 提交成功");
      onSubmit?.();
    } catch (e) {
      if (await sameAccount()) messageApi.error(assignmentName + " 提交遇到问题：" + String(e));
    } finally {
      pendingSubmissions.delete(key);
      messageApi.destroy(key);
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={visible} onClose={onCancel} fullWidth maxWidth="sm" aria-labelledby="submit-title">
      <DialogTitle id="submit-title">
        提交作业
        <Typography component="span" display="block" variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
          {assignmentName}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2.25}>
          <Stack spacing={1}>
            <FilesSelector
              disabled={submitting}
              allowed_extensions={allowed_extensions}
              value={formData.filePaths}
              onChange={(filePaths) => setFormData((prev) => ({ ...prev, filePaths }))}
            />
            {!!project?.files.length && <Autocomplete multiple size="small" disableCloseOnSelect
              options={project.files} getOptionLabel={file => file.name} disabled={submitting}
              getOptionDisabled={file => !!allowed_extensions.length &&
                !allowed_extensions.some(ext => file.name.toLowerCase().endsWith("." + ext.replace(/^\\./, "").toLowerCase()))}
              value={selected} onChange={(_, files) => setSelected(files)}
              renderInput={params => <TextField {...params} label="从本课程的 Agent 工作区选择"
                helperText={selected.length ? "确认文件内容后再提交。文件有更新时需重新选择。" : undefined} />} />}
          </Stack>
          <TextField
            disabled={submitting}
            label="评论"
            placeholder="选填"
            size="small"
            multiline
            minRows={2} maxRows={6}
            value={formData.comment ?? ""}
            onChange={(event) =>
              setFormData((prev) => ({ ...prev, comment: event.target.value }))
            }
          />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={onCancel}>{submitting ? "关闭，继续提交" : "取消"}</Button>
        <Button variant="contained" onClick={() => void handleSubmit()} disabled={submitting || (!formData.filePaths.length && !selected.length)}>
          提交
        </Button>
      </DialogActions>
    </Dialog>
  );
}
