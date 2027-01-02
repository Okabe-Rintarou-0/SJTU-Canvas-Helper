import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { fileSize } from "../lib/downloads";
import { diffLines, leaf, type Change, type Entry, type Scope } from "../lib/workspace_files";
import type { AskAboutPdf } from "./preview_pdf_question";

const FilePreviewContent = lazy(() => import("./preview_modal").then(({ FilePreviewContent }) => ({ default: FilePreviewContent })));

export type WorkspaceFile = {
  kind: "workspace"; workspace: Scope; label: string; file: Entry; siblings: Entry[]; change?: Change;
};

function previewFile(file: Entry) {
  const name = leaf(file.name);
  return { id: -1, key: file.name, uuid: file.name + ":" + file.revision, folder_id: 0, url: "", display_name: name,
    locked: false, filename: name, mime_class: "", "content-type": "", size: file.size };
}

function Changes({ change }: { change: Change }) {
  const before = change.kind === "新增" ? "" : change.previous?.sample;
  const after = change.kind === "移除" ? "" : change.entry.sample;
  const rows = useMemo(() => before === undefined || after === undefined ? undefined : diffLines(before, after), [before, after]);
  return <>
      {rows ? <Box component="pre" sx={{ m: 0, py: 1, fontSize: 13, lineHeight: 1.7, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {rows.slice(0, 1500).map((row, index) => <Box component="span" key={index} sx={{
          display: "block", px: 2, bgcolor: row[0] === "+" ? "color-mix(in srgb, currentColor 9%, transparent)"
            : row[0] === "-" ? "color-mix(in srgb, currentColor 8%, transparent)" : undefined,
          color: row[0] === "+" ? "success.main" : row[0] === "-" ? "error.main" : "text.secondary",
        }}>{row}</Box>)}
        {rows.length > 1500 && "仅展示前 1500 行"}
      </Box> : <Stack spacing={1} sx={{ p: 2 }}>
        <Typography>{fileSize(change.previous?.size ?? 0)} → {fileSize(change.kind === "移除" ? 0 : change.entry.size)}</Typography>
        <Typography variant="body2" color="text.secondary">此文件未保留文本快照，仅显示大小变化。</Typography>
      </Stack>}
  </>;
}

export default function WorkspaceReader({ reference, active, onOpenFile, onAskAboutPdf }: {

  reference: WorkspaceFile; active: boolean; onOpenFile: (file: WorkspaceFile) => void; onAskAboutPdf: AskAboutPdf;
}) {
  const { workspace, file, siblings, change } = reference;
  const [result, setResult] = useState<{ data?: ArrayBuffer; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!active || change?.kind === "移除") return;
    let cancelled = false;
    void invoke<ArrayBuffer>("conversation_file_bytes", { workspace, name: file.name }).then(
      data => { if (!cancelled) setResult({ data }); },
      error => { if (!cancelled) setResult({ error: String(error) }); },
    );
    return () => { cancelled = true; setResult(undefined); };
  }, [active, change, file, workspace, retry]);
  const index = siblings.findIndex(item => item.name === file.name);
  const loading = <Typography role="status" sx={{ p: 2 }} color="text.secondary">正在打开文件…</Typography>;
  const waiting = active && !result && change?.kind !== "移除";
  if (result?.error && !change) return <Alert severity="error" action={<Button onClick={() => setRetry(n => n + 1)}>重试</Button>}>
    {result.error}
  </Alert>;
  return <Suspense fallback={loading}>
    {waiting && loading}
    <FilePreviewContent active={active && !waiting} sourceBytes={result?.data} onAskAboutPdf={onAskAboutPdf}
      title={change ? change.kind + " · " + file.name : undefined}
      comparison={change && <Changes change={change} />}
      files={[previewFile(file)]}
      navigation={siblings.length > 1 ? {
        items: siblings.map(previewFile), index, count: siblings.length,
        step: delta => {
          const next = siblings[(index + delta + siblings.length) % siblings.length];
          onOpenFile({ ...reference, file: next, label: leaf(next.name) });
        },
      } : undefined} />
  </Suspense>;
}
