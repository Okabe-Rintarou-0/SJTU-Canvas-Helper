import { DownloadIcon, RefreshIcon } from "../lib/action_icons";
import { Button, Stack, Typography } from "@mui/material";
import { ExternalLink, FileQuestion } from "lucide-react";
import { open } from "@tauri-apps/plugin-shell";
import { Link, useInRouterContext } from "react-router-dom";
import { useState } from "react";

export default function PreviewUnavailable({ document, fileName, failed, error, onDownload, downloading, onRetry }: {
  document?: { uri: string };
  fileName: string;
  failed?: boolean;
  error?: string;
  onDownload?: () => void;
  downloading?: boolean;
  onRetry?: () => void;
}) {
  const inRouter = useInRouterContext();
  const url = document?.uri;
  const [openError, setOpenError] = useState(false);
  return (
    <Stack alignItems="center" justifyContent="center" gap={1} sx={{ flex: 1, overflow: "auto", textAlign: "center", p: 2, color: "text.secondary" }}>
      <FileQuestion size={32} strokeWidth={1.5} />
      <Typography variant="subtitle1" fontWeight={600} color="text.primary">
        {failed ? "文件预览失败" : "此格式暂不支持预览"}
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{fileName}</Typography>
      {error && <Typography variant="body2" role="alert" sx={{ overflowWrap: "anywhere" }}>{error}</Typography>}
      <Stack direction="row" flexWrap="wrap" justifyContent="center" gap={1} sx={{ mt: 1 }}>
        {onRetry && <Button onClick={onRetry} size="small" variant="outlined" startIcon={<RefreshIcon size={15} />}>重试</Button>}
        {onDownload ? <Button size="small" variant="outlined" disabled={downloading} startIcon={<DownloadIcon size={15} />} onClick={onDownload}>
          下载原文件
        </Button> : url && /^(?:https?:|blob:)/i.test(url) && (
          <Button component="a" href={url} download={fileName} size="small" variant="outlined" startIcon={<DownloadIcon size={15} />}>
            下载原文件
          </Button>
        )}
        {url && /^https?:/i.test(url) && (
          <Button size="small" startIcon={<ExternalLink size={15} />} onClick={() => void open(url).catch(() => setOpenError(true))}>
            在浏览器打开
          </Button>
        )}
      </Stack>
      {inRouter && !failed && /\.[a-z0-9_+-]+$/i.test(fileName) &&
        <Button size="small" component={Link} to="/settings?focus=text">设置纯文本预览格式</Button>}
      {openError && <Typography color="error" variant="caption" role="alert">无法打开外部链接。</Typography>}
    </Stack>
  );
}
