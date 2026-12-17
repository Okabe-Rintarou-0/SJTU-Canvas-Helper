import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Alert, AlertTitle, Box, Button, Card, CardContent, Chip, Collapse, LinearProgress, Stack, Typography } from "@mui/material";
import { surfaceCardSx } from "../lib/styles";
import { formatLiveError, liveRequest, liveSessionStatus, liveStatusLabels, nextLiveSession, splitLiveSchedule } from "../lib/video_live";
import type { CanvasLiveList, CanvasLiveSession } from "../lib/model";
import VideoLivePlayer from "./video_live_player";

export default function VideoLivePanel({ canvasCourseId, teachingClassId, refresh, playback, onPlay, visible = true, enabled = true, compact = false }: {
  canvasCourseId?: number; teachingClassId?: number; refresh: number; playback: "live" | "recording"; onPlay: () => void; visible?: boolean; enabled?: boolean; compact?: boolean;
}) {
  const [list, setList] = useState<CanvasLiveList>();
  const [clockOffset, setClockOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof formatLiveError>>();
  const [reload, setReload] = useState(0);
  const terminalRequest = useRef<string>();
  const completedRequest = useRef<string>();
  const requestKey = JSON.stringify([canvasCourseId, teachingClassId, refresh, reload]);
  const [active, setActive] = useState<CanvasLiveSession>();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const nextSession = active ? nextLiveSession(active, list?.sessions ?? [], now) : undefined;
  const followingLive = !!active && playback === "live" && (now < active.finishTime || !!nextSession);
  const shouldPoll = visible || followingLive;

  useEffect(() => {
    if (!enabled || !shouldPoll || terminalRequest.current === requestKey) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const load = async (showProgress: boolean) => {
      if (inFlight) return;
      inFlight = true;
      setLoading(showProgress);
      try {
        const next = await liveRequest(invoke<CanvasLiveList>("get_video_live_sessions", { canvasCourseId, teachingClassId }));
        if (!cancelled) { setList(next); setClockOffset(next.serverTime - Date.now()); setNow(next.serverTime); setError(undefined); }
      } catch (e) {
        if (!cancelled) {
          const issue = formatLiveError(e);
          setError(issue);
          if (issue.empty) { terminalRequest.current = requestKey; clearInterval(timer); setList(undefined); }
        }
      }
      finally {
        inFlight = false;
        if (!cancelled) {
          completedRequest.current = requestKey;
          setLoading(false);
        }
      }
    };
    const timer = window.setInterval(() => void load(false), 60_000);
    void load(completedRequest.current !== requestKey);
    return () => { cancelled = true; clearInterval(timer); };
  }, [canvasCourseId, teachingClassId, requestKey, shouldPoll, enabled]);

  useEffect(() => {
    if (!shouldPoll || error?.empty) return;
    const updateClock = () => setNow(Date.now() + clockOffset);
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    window.addEventListener("focus", updateClock);
    document.addEventListener("visibilitychange", updateClock);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", updateClock);
      document.removeEventListener("visibilitychange", updateClock);
    };
  }, [clockOffset, shouldPoll, error?.empty]);

  useEffect(() => {
    if (!followingLive || !active || now < active.finishTime) return;
    if (nextSession && now >= nextSession.startTime) setActive(nextSession);
  }, [followingLive, active, nextSession, now]);

  const { current, future } = splitLiveSchedule(list?.sessions ?? [], now);
  const liveCount = current.filter((session) => liveSessionStatus(session, now) === "live").length;
  const canToggleSchedule = !error?.empty && (future.length > 0 || (compact && liveCount === 0));
  const renderSession = (session: CanvasLiveSession) => {
    const status = liveSessionStatus(session, now);
    return <Stack key={session.id} direction={{ xs: "column", sm: "row" }} alignItems={{ sm: "center" }} gap={1} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 1.5 }}>
      <Box sx={{ flex: 1 }}><Typography variant="body2">{session.beginTime}–{session.endTime.split(" ")[1]?.slice(0, 5)}</Typography>
        <Typography variant="caption" color="text.secondary">{[session.teacherName, session.classroomName].filter(Boolean).join(" · ")}</Typography></Box>
      <Stack direction="row" alignItems="center" gap={1}>
        <Chip size="small" variant="outlined" color={status === "live" ? "primary" : "default"} label={liveStatusLabels[status]} />
        <Button size="small" disabled={!enabled || status !== "live"} onClick={() => { onPlay(); setActive(session); }}>观看直播</Button>
      </Stack>
    </Stack>;
  };
  const content = <>
    {active && playback === "live" && <VideoLivePlayer session={active} nextSession={nextSession} canvasCourseId={canvasCourseId} teachingClassId={teachingClassId} onClose={() => setActive(undefined)} />}
    {current.map(renderSession)}
    {enabled && list && !current.length && !error && <Typography variant="body2" color="text.secondary">本课程今天暂无待播或正在进行的直播。</Typography>}
  </>;
  return <Card sx={{ ...surfaceCardSx, position: "relative", overflow: "hidden" }}>
    {loading && <LinearProgress aria-label="正在读取直播" sx={{ position: "absolute", top: 0, left: 0, right: 0, height: 2 }} />}
    <CardContent sx={compact ? { p: 1.5, "&:last-child": { pb: 1.5 } } : { p: { xs: 2, md: 2.5 } }}><Stack spacing={compact ? 1 : 2}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1.5}>
      <Box>
        <Typography variant={compact ? "body2" : "h6"} sx={{ fontWeight: 700, color: liveCount > 0 ? "primary.main" : "text.primary" }}>课堂直播{compact && (!error || error.empty) && (liveCount > 0 ? `：${liveCount} 节正在进行` : (list || error?.empty) && "：暂无正在进行的直播")}</Typography>
        {!compact && <Typography variant="body2" color="text.secondary">{liveCount > 0 ? `${liveCount} 节正在直播 · ` : ""}直播开始后可选择机位观看。</Typography>}
      </Box>
      <Stack direction="row" sx={{ flexShrink: 0 }}>
        {canToggleSchedule && <Button size="small" aria-expanded={scheduleOpen} onClick={() => setScheduleOpen((open) => !open)}>{scheduleOpen ? "收起安排" : "查看安排"}</Button>}
        <Button size="small" disabled={!enabled || loading} onClick={() => setReload((value) => value + 1)}>刷新直播</Button>
      </Stack>
    </Stack>
    {error && (error.empty
      ? <Typography variant="body2" color="text.secondary">{error.reason}</Typography>
      : <Alert severity="error" action={<Button size="small" color="inherit" disabled={loading} onClick={() => setReload((value) => value + 1)}>重试</Button>}><AlertTitle>读取直播失败</AlertTitle>{error.reason}</Alert>)}
    {compact ? <Collapse in={liveCount > 0 || scheduleOpen || !!active && playback === "live"}><Stack spacing={2}>{content}</Stack></Collapse> : content}
    {scheduleOpen && future.length > 0 && <Stack spacing={1.5}>
      <Typography variant="subtitle2">后续直播</Typography>
      {future.map(renderSession)}
    </Stack>}
  </Stack></CardContent></Card>;
}
