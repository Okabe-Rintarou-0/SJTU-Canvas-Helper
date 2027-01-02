import { ReleaseAnimation } from "./release_tour";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ChevronLeftRoundedIcon from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import {
  Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, Link, Stack, Tooltip, Typography,
} from "@mui/material";
import { useMemo, useState } from "react";
import { version as appVersion } from "../../package.json";
import localChangeLogs from "../lib/change_logs.json";
import { compareVersions, getCumulativeChanges, type ReleaseChangeLog } from "../lib/update_changelog";
import { ChangeLogText } from "./change_log_text";

function ReleaseNotes({ changes, missingTarget }: { changes: ReleaseChangeLog[]; missingTarget: boolean }) {
  return (
    <Stack component="section" aria-label="本次更新内容" spacing={2}>
      {missingTarget && (
        <Typography variant="body2" color="text.secondary">
          当前版本的详细更新内容尚未收录。
          <Link
            href={`https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/tag/app-v${encodeURIComponent(appVersion)}`}
            target="_blank" rel="noreferrer"
          >
            查看发布说明
          </Link>
        </Typography>
      )}
      {changes.map((log) => (
        <Box key={log.version}>
          <Typography variant="subtitle2">{log.version} · {log.date}</Typography>
          <Box component="ul" sx={{ my: 0.75, pl: 2.5 }}>
            {log.items.map((item, index) => (
              <Typography key={index} component="li" variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
                <ChangeLogText>{item}</ChangeLogText>
              </Typography>
            ))}
          </Box>
        </Box>
      ))}
    </Stack>
  );
}

interface UpdateSuccessDialogProps {
  previousVersion?: string;
  onClose: () => void;
}

export default function UpdateSuccessDialog({ previousVersion, onClose }: UpdateSuccessDialogProps) {
  const changes = useMemo(
    () => getCumulativeChanges(previousVersion ?? null, appVersion, localChangeLogs),
    [previousVersion],
  );
  const target = changes.find((log) => compareVersions(log.version, appVersion) === 0);
  const highlights = target?.highlights ?? [];
  const [index, setIndex] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const highlight = showNotes ? undefined : highlights[index];
  const canNavigate = !!highlight && highlights.length > 1;
  const move = (delta: number) => {
    if (index + delta >= highlights.length) onClose();
    else setIndex(Math.max(0, index + delta));
  };

  return (
    <Dialog
      open onClose={onClose} aria-labelledby="update-success-title" maxWidth="sm" fullWidth
      slotProps={{ paper: { sx: { m: 2, width: "calc(100% - 32px)", maxHeight: "calc(100% - 32px)" } } }}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || !canNavigate || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <Stack direction="row" alignItems="center" spacing={1} sx={{ pl: { xs: 2, sm: 3 }, pr: 2, py: 1.5 }}>
        <CheckCircleRoundedIcon color="success" />
        <DialogTitle id="update-success-title" sx={{ p: 0, fontWeight: 700, flexShrink: 0 }}>
          更新成功
        </DialogTitle>
        <Typography variant="body2" color="text.secondary" sx={{ flex: 1, fontSize: { xs: 12, sm: 13.5 } }}>
          {previousVersion ? `已从 v${previousVersion} 更新至 v${appVersion}` : `v${appVersion}`}
        </Typography>
        <IconButton aria-label="关闭" onClick={onClose}><CloseRoundedIcon fontSize="small" /></IconButton>
      </Stack>
      <DialogContent key={highlight ? "highlights" : "notes"} dividers={!highlight}
        sx={{ overflowWrap: "anywhere", pt: highlight ? 0.5 : 2, pb: 1, px: { xs: 2, sm: 3 } }}>
        {highlight ? (
          <Box component="section" aria-label="更新亮点" sx={{ textAlign: "center" }}>
            <Box aria-live="polite" aria-atomic="true">
              {highlight.animation ? <ReleaseAnimation scene={highlight.animation} /> : highlight.image && (
                <Box key={highlight.image} sx={{
                  aspectRatio: "11 / 4", overflow: "hidden", borderRadius: "14px",
                  background: highlight.screenshot ? "linear-gradient(115deg, #b8efdf, #d6e8ff)" : undefined,
                }}>
                  <Box component="img" src={highlight.image} alt=""
                    onError={(event) => { event.currentTarget.parentElement?.setAttribute("hidden", ""); }}
                    sx={highlight.screenshot ? {
                      display: "block", width: "87.5%", mx: "auto", mt: "5%", borderRadius: "9px 9px 0 0",
                      boxShadow: "0 4px 20px rgba(27, 76, 93, 0.22)",
                    } : { display: "block", width: "100%", height: "100%", objectFit: "contain" }} />
                </Box>
              )}
              <Typography component="h3" sx={{ mt: 2.5, fontSize: { xs: 19, sm: 22 }, fontWeight: 700 }}>
                {highlight.title}
              </Typography>
              <Typography component="div" color="text.secondary" sx={{
                mt: 0.75, mx: "auto", maxWidth: 472, textWrap: "balance",
                minHeight: { xs: "6em", sm: "3.2em" }, display: "grid", alignItems: "center",
              }}>
                <ChangeLogText>{highlight.description}</ChangeLogText>
              </Typography>
            </Box>
            {canNavigate && (
              <Stack direction="row" justifyContent="center" alignItems="center" sx={{ mt: 0.5 }}>
                <IconButton disabled={index === 0} aria-label="上一项" onClick={() => move(-1)}><ChevronLeftRoundedIcon /></IconButton>
                {highlights.map(({ title }, i) => (
                  <Tooltip key={title} title={title}>
                    <ButtonBase aria-label={title} aria-current={i === index ? "step" : undefined}
                      onClick={() => setIndex(i)}
                      sx={{ width: 28, height: 36, borderRadius: 2, "&.Mui-focusVisible": { outline: "2px solid currentColor" } }}>
                      <Box sx={{ width: i === index ? 22 : 7, height: 7, borderRadius: 4,
                        bgcolor: i === index ? "primary.main" : "action.disabled" }} />
                    </ButtonBase>
                  </Tooltip>
                ))}
                <IconButton aria-label={index === highlights.length - 1 ? "完成" : "下一项"} onClick={() => move(1)}><ChevronRightRoundedIcon /></IconButton>
              </Stack>
            )}
          </Box>
        ) : <ReleaseNotes changes={changes} missingTarget={!target} />}
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, pt: 1.5, pb: 2.5 }}>
        {highlights.length > 0 && (
          <Button size="small" color="inherit" sx={{ mr: "auto", color: "text.secondary" }} onClick={() => setShowNotes(!showNotes)}>
            {showNotes ? "返回更新亮点" : "完整更新日志"}
          </Button>
        )}
        <Button variant="contained" onClick={onClose} sx={{ px: 3 }}>开始使用</Button>
      </DialogActions>
    </Dialog>
  );
}
