import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import { Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { externalFileSummaryPrompt, externalVideoSummaryInstructions } from "../lib/agent_summaries";
import type { AgentProvider, SummaryDraft } from "../lib/canvas_agent_session";
import { videoSummaryOptions } from "../lib/video_summary_config";
import { inspectSummaryScope, type SummaryPreflight } from "../lib/video_summary_preflight";
import { summaryOrganizationInstruction } from "../lib/video_summary_prompt";
import type { VideoSummaryRequest } from "../lib/video_summary_task";

type SummaryOptions = Pick<VideoSummaryRequest, "organization" | "transcribeMissing">;
const checkboxLabelSx = { m: 0, alignSelf: "flex-start", "& .MuiFormControlLabel-label": { fontSize: "0.8125rem" } } as const;
const checkboxSx = { p: 0.5, mr: 0.5 } as const;

function CaptionNotice({ scopes, transcribeMissing, onChange }: Pick<VideoSummaryRequest, "scopes" | "transcribeMissing"> & {
  onChange: (options: Partial<SummaryOptions>) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [checked, setChecked] = useState<{ scopes: typeof scopes; revision: number; result: SummaryPreflight }>();
  const status = checked?.scopes === scopes && checked.revision === revision ? checked.result : undefined;

  useEffect(() => {
    let active = true;
    void inspectSummaryScope(scopes).then((result) => { if (active) setChecked({ scopes, revision, result }); });
    return () => { active = false; };
  }, [scopes, revision]);

  if (!status) return <Typography role="status" variant="caption" color="text.secondary">
    正在检查所附录像的字幕。现在发送会使用已有资料。
  </Typography>;
  if (!status.missing && !status.unknown) return null;
  return <Stack spacing={0.25} sx={{ bgcolor: "action.hover", borderRadius: 1, px: 1, py: 0.5 }}>
    <Stack role="status" direction="row" alignItems="center" columnGap={0.5} flexWrap="wrap">
      {!!status.missing && <Typography variant="body2">
        {status.missing} 小节暂无字幕。{status.savedTranscripts ? `其中 ${status.savedTranscripts} 小节已有无时间戳转录，将用于总结。` : ""}
      </Typography>}
      {!!status.unknown && <>
        <Typography variant="body2">{status.unknown} 小节的字幕状态检查失败。</Typography>
        <Button type="button" size="small" sx={{ minWidth: 0 }} onClick={() => setRevision((value) => value + 1)}>重试</Button>
      </>}
    </Stack>
    {!status.unknown && status.needsTranscription > 0 && <>
      <FormControlLabel sx={checkboxLabelSx}
        label="缺少字幕时转录音频" control={<Checkbox size="small" checked={!!transcribeMissing}
          onChange={(_, enabled) => onChange({ transcribeMissing: enabled })} sx={checkboxSx} />} />
      <Typography variant="caption" color="text.secondary">仅转录无字幕且无已有转录的小节。音频会发送至校内服务，需要扫码登录及 FFmpeg。</Typography>
    </>}
  </Stack>;
}

export default function SummaryDraftControls({ draft, provider, onChange }: {
  draft: SummaryDraft;
  provider: AgentProvider;
  onChange: (options: Partial<SummaryOptions>) => void;
}) {
  const video = draft.kind === "video" ? draft.request : undefined;
  const instructions = video ? provider === "canvas"
    ? ["根据所选录像的字幕或已有转录、课件 OCR 总结，说明材料缺失的范围，保留可跳转的时间链接。",
      summaryOrganizationInstruction(video.organization),
      video.summaryOptions?.prompt ?? videoSummaryOptions().prompt].join("\n\n")
    : externalVideoSummaryInstructions(video)
    : provider === "canvas"
      ? "首次总结应覆盖全文。读取不完整时说明范围。对作业说明，列出原文明确写出的评分点、提交内容与格式、截止时间和容易遗漏的要求。"
      : externalFileSummaryPrompt;
  return <Stack spacing={0.5} sx={{ px: 0.5 }}>
    <Box component="details" sx={{ color: "text.secondary",
      "& summary": { cursor: "pointer", width: "fit-content", typography: "caption", "&:hover": { textDecoration: "underline" } },
      "& summary::marker": { content: '""' },
      "& summary::-webkit-details-marker": { display: "none" },
    }}>
      <summary><InfoOutlinedIcon sx={{ fontSize: 14, mr: 0.5, verticalAlign: "-2px" }} />发送时附加总结指令</summary>
      <Stack spacing={0.75} sx={{ maxHeight: "min(28vh, 220px)", overflowY: "auto", overscrollBehaviorY: "contain", py: 0.5 }}>
        {video && video.scopes.length > 1 && <TextField select size="small" label="结果组织" value={video.organization}
          onChange={(event) => onChange({ organization: event.target.value })} sx={{ mt: 0.75, alignSelf: "flex-start", minWidth: 120 }}>
          <MenuItem value="sessions">逐堂总结</MenuItem>
          <MenuItem value="combined">合并总结</MenuItem>
        </TextField>}
        <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{instructions}</Typography>
      </Stack>
    </Box>
    {video && <CaptionNotice scopes={video.scopes} transcribeMissing={video.transcribeMissing} onChange={onChange} />}
  </Stack>;
}
