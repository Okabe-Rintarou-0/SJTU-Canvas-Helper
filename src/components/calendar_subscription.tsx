import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { BASE_URL, JI_BASE_URL } from "../lib/constants";
import type { AppConfig } from "../lib/model";

export default function CalendarSubscriptionDialog({ accountType, onClose }: {
  accountType?: AppConfig["account_type"];
  onClose: () => void;
}) {
  const [feed, setFeed] = useState<string | null>();
  const [copyState, setCopyState] = useState<"copied" | "failed">();
  const calendarUrl = `${accountType === "JI" ? JI_BASE_URL : BASE_URL}/calendar`;

  useEffect(() => {
    let active = true;
    void invoke<string | null>("get_calendar_feed").then(
      (url) => { if (active) setFeed(url); },
      () => { if (active) setFeed(null); },
    );
    return () => { active = false; };
  }, []);

  const copyFeed = async () => {
    if (!feed) return;
    try {
      // WebKit requires clipboard writes to start inside the click handler.
      await navigator.clipboard.writeText(feed);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="calendar-subscription-title">
      <DialogTitle id="calendar-subscription-title">订阅 Canvas 日历</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2">
            复制链接，在日历中按网址订阅。订阅后日历会定期更新，导入 .ics 文件只会复制一次。
          </Typography>
          <Alert severity="warning">
            拿到链接的人可能看到你的日程。请只粘贴到信任的日历中，注意剪贴板历史和跨设备同步。
          </Alert>
          <Stack spacing={0.75}>
            <Typography variant="body2"><strong>Apple 日历（Mac）</strong> 文件 → 新建日历订阅，选择自动刷新频率。</Typography>
            <Typography variant="body2"><strong>Outlook 网页版</strong> 添加日历 → 从 Web 订阅。</Typography>
            <Typography variant="body2"><strong>Google 日历网页版</strong> 其他日历旁的“+” → 通过网址添加。</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary">
            仅同步 Canvas 日历中的作业、测验和事件。只有关闭时间的作业可能不显示，部分截止时间会显示为全天。
            更新可能延迟一天以上，临近截止时请核对 Canvas 作业页。
          </Typography>
          {(feed === null || copyState === "failed") && (
            <Alert severity="info">
              {feed === null ? "未能获取订阅链接。" : "无法写入剪贴板。"}
              请打开 Canvas 日历，确认浏览器登录的是同一账号，再从侧栏的“日历订阅源”（Calendar Feed）复制链接。
            </Alert>
          )}
          {copyState === "copied" && (
            <Typography role="status" variant="body2" color="success.main">已复制链接，请在日历中粘贴并确认订阅。</Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2, flexWrap: "wrap", gap: 1 }}>
        <Button component="a" href={calendarUrl} target="_blank" rel="noreferrer"
          endIcon={<OpenInNewRoundedIcon />} sx={{ mr: "auto" }}>打开 Canvas 日历</Button>
        <Button onClick={onClose}>关闭</Button>
        <Button variant="contained" startIcon={<ContentCopyRoundedIcon />} disabled={!feed} onClick={copyFeed}>
          {feed === undefined ? "正在获取链接…" : "复制私密订阅链接"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
