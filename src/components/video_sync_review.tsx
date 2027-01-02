import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Checkbox, Chip, FormControlLabel, Stack, Typography } from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import { assetLabel, videoSyncConflicts, videoSyncItemKey, type VideoSyncPlanItem, type VideoSyncRequest } from "../lib/video_sync";
import { PathSegments } from "./video_sync_fields";

const states = [["new", "待同步"], ["current", "已最新"], ["unavailable", "不可用"]] as const;
const materialLabels = { composite: "合成机位", video: "视频", ppt: "PPT PDF", subtitle: "字幕 SRT" };

export default function VideoSyncReview({ request, path, plan, selected, onSelect }: {
  request: VideoSyncRequest;
  path: string;
  plan: VideoSyncPlanItem[];
  selected: ReadonlySet<string>;
  onSelect: (keys: string[], checked: boolean) => void;
}) {
  const groups = states.map(([state, label]) => ({ state, label, items: plan.filter((item) => item.state === state) }));
  const materials = [...new Set(request.assets.map(({ kind }) => materialLabels[kind]))];
  const selectedCount = groups[0].items.filter((item) => selected.has(videoSyncItemKey(item))).length;
  return <Stack spacing={1.25}>
    <Stack direction="row" gap={0.5} flexWrap="wrap">
      {[request.target === "local" ? "本地目录" : "交大云盘", `${request.recordings.length} 小节`, materials.join(" · "),
        videoSyncConflicts[request.settings.conflict ?? "rename"]].map((label) => <Chip key={label} size="small" label={label} variant="outlined" />)}
    </Stack>
    <Box sx={{ bgcolor: "action.hover", px: 1, py: 0.75, borderRadius: "8px" }}>
      <PathSegments target={request.target} path={path} />
    </Box>
    <Stack direction="row" gap={0.5} flexWrap="wrap">
      {groups.map(({ state, label, items }) => <Chip key={state} label={`${label} ${items.length}`} size="small"
        color={state === "new" && items.length ? "primary" : "default"} variant="outlined" />)}
    </Stack>
    {!groups[0].items.length && <Alert severity="info">所选范围内没有待同步的新资料</Alert>}
    <Stack spacing={0.75}>
      {groups.filter(({ items }) => items.length).map(({ state, label, items }) => {
        const byRecording = new Map<string, VideoSyncPlanItem[]>();
        for (const item of items) {
          const rows = byRecording.get(item.key);
          if (rows) rows.push(item); else byRecording.set(item.key, [item]);
        }
        return <Accordion key={state} defaultExpanded={state === "new"} disableGutters elevation={0} square
          slotProps={{ transition: { unmountOnExit: true } }}
          sx={{ border: 1, borderColor: "divider", borderRadius: "8px", overflow: "hidden", "&::before": { display: "none" } }}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon fontSize="small" />}
            sx={{ px: 1.5, minHeight: 36, "& .MuiAccordionSummary-content": { my: 0.75 } }}>
            <Typography variant="body2" fontWeight={700}>{label}（{items.length}）</Typography>
          </AccordionSummary>
          <AccordionDetails sx={{ px: 1.5, pb: 0.75, pt: 0 }}>
            {state === "new" && <FormControlLabel sx={{ ml: 0 }}
              label={<Typography variant="body2">全选待同步</Typography>}
              control={<Checkbox size="small" sx={{ p: 0.5, mr: 0.5 }} checked={selectedCount === items.length}
                indeterminate={selectedCount > 0 && selectedCount < items.length}
                slotProps={{ input: { "aria-checked": selectedCount > 0 && selectedCount < items.length ? "mixed" : undefined } }}
                onChange={(_, checked) => onSelect(items.map(videoSyncItemKey), checked)} />} />}
            <Box component="ul" sx={{ m: 0, p: 0, listStyle: "none", maxHeight: { xs: 200, md: 280 }, overflowY: "auto" }}>
              {[...byRecording].map(([key, assets]) => <Box component="li" key={key}
                sx={{ py: 0.75, borderTop: 1, borderColor: "divider" }}>
                <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{assets[0].title}</Typography>
                <Stack direction={state === "unavailable" ? "column" : "row"} gap={state === "unavailable" ? 0.25 : 1.25} flexWrap="wrap">
                  {assets.map((item) => {
                    const itemKey = videoSyncItemKey(item);
                    const asset = assetLabel(item.asset);
                    return state === "new" ? <FormControlLabel key={itemKey} sx={{ m: 0 }}
                      label={<Typography variant="body2">{asset}</Typography>}
                      control={<Checkbox size="small" sx={{ p: 0.5, mr: 0.25 }} checked={selected.has(itemKey)}
                        slotProps={{ input: { "aria-label": `${item.title} · ${asset}` } }}
                        onChange={(_, checked) => onSelect([itemKey], checked)} />} /> :
                      <Stack key={itemKey} direction="row" useFlexGap flexWrap="wrap" gap={0.75} alignItems="baseline">
                        <Typography variant="body2">{asset}</Typography>
                        {item.reason && <Typography variant="caption" color="text.secondary">{item.reason}</Typography>}
                      </Stack>;
                  })}
                </Stack>
              </Box>)}
            </Box>
          </AccordionDetails>
        </Accordion>;
      })}
    </Stack>
  </Stack>;
}
