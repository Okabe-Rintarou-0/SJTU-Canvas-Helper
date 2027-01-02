import type { ClassClip } from "../lib/class_audio";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Alert, AlertTitle, Box, Button, Stack, Typography } from "@mui/material";
import { MonitorPlay, Radio } from "lucide-react";
import PageActivity from "./page_activity";
import { formatLiveError, liveRequest, liveSessionStatus, liveStatusLabels, nextLiveSession, splitLiveSchedule } from "../lib/video_live";
import type { CanvasLiveList, CanvasLiveSession } from "../lib/model";
import VideoLivePlayer from "./video_live_player";

export default function VideoLivePanel({ attendance, onAsk, canvasCourseId, teachingClassId, refresh, playback, joinKey, onModeChange, visible = true, enabled = true }: {
  onAsk?: (session: CanvasLiveSession, clip?: ClassClip) => void;
  attendance?: boolean;
  joinKey?: string; canvasCourseId?: number; teachingClassId?: number; refresh: number; playback: "live" | "recording"; onModeChange: (mode: "live" | "recording") => void; visible?: boolean; enabled?: boolean;
}) {
  const [list, setList] = useState<CanvasLiveList>();
  const [clockOffset, setClockOffset] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof formatLiveError>>();
  const [reload, setReload] = useState(0);
  const terminalRequest = useRef<string>();
  const completedRequest = useRef<string>();
  const requestKey = JSON.stringify([canvasCourseId, teachingClassId, refresh, reload]);
  const [active, setActive] = useState<CanvasLiveSession>();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  useEffect(() => { if (playback === "recording") setActive(undefined); }, [playback]);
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
  const ongoing = current.filter((session) => liveSessionStatus(session, now) === "live");
  const live = playback === "live";
  // Consume a Today link once. Polls and closing the player must not restart playback.
  const joined = useRef<string>();
  const single = ongoing.length === 1 && !error ? ongoing[0] : undefined;
  useEffect(() => {
    if (!joinKey || joined.current === joinKey || !visible || !live || !enabled || loading || completedRequest.current !== requestKey) return;
    joined.current = joinKey;
    if (single) setActive(single);
  }, [joinKey, visible, live, enabled, loading, requestKey, single]);
  const watch = (session?: CanvasLiveSession) => {
    setActive(session);
    onModeChange("live");
  };
  const renderSession = (session: CanvasLiveSession) => {
    const status = liveSessionStatus(session, now);
    const [date, time] = session.beginTime.split(/[ T]/);
    const end = session.endTime?.split(/[ T]/).pop()?.slice(0, 5);
    return <Stack key={session.id} direction="row" alignItems="center" flexWrap="wrap" gap={1.5}
      sx={{ borderBottom: 1, borderColor: "divider", py: 1.75 }}>
      <Box sx={{ flex: "1 1 160px" }}>
        <Typography fontWeight={650} sx={{ fontVariantNumeric: "tabular-nums" }}>{date} {time?.slice(0, 5)}{end && "–" + end}</Typography>
        <Typography variant="body2" color="text.secondary">{[session.teacherName, session.classroomName].filter(Boolean).join(" · ")}</Typography>
      </Box>
      {status === "live" ? <>
        <Typography variant="body2" color="error.main">{liveStatusLabels[status]}</Typography>
        <Button variant="contained" disabled={!enabled} onClick={() => watch(session)}>观看直播</Button>
      </> : <Typography variant="body2" color="text.secondary">{liveStatusLabels[status]}</Typography>}
    </Stack>;
  };
  const remaining = current.filter(session => session.id !== active?.id);

  return <>
    {visible && enabled && loading && <PageActivity label="正在读取直播" />}
    <Stack direction="row" alignItems="center" gap={2.5} role="group" aria-label="课堂视图"
      sx={{ borderBottom: 1, borderColor: "divider", "& > button[aria-pressed]": {
        px: .5, py: 1, mb: "-1px", borderRadius: 0, color: "text.secondary", borderBottom: "2px solid transparent",
        "&[aria-pressed=true]": { color: "primary.main", borderColor: "primary.main" },
      } }}>
      <Button startIcon={<MonitorPlay size={17}/>} aria-pressed={!live} onClick={() => {
        if (!live) return;
        setActive(undefined);
        onModeChange("recording");
      }}>课堂回放</Button>
      <Button startIcon={<Radio size={17}/>} aria-pressed={live} aria-label="课堂直播"
        disabled={!enabled} onClick={() => { if (!live) watch(); }}>
        课堂直播
        {!!ongoing.length && !error && <Box component="span" sx={{ ml: 1, width: 7, height: 7, borderRadius: "50%", bgcolor: "error.main" }} />}
      </Button>
      {live && error && <Button sx={{ ml: "auto" }} size="small" disabled={!enabled || loading} onClick={() => setReload(value => value + 1)}>刷新直播</Button>}
    </Stack>
    {live && <>
      {active && <VideoLivePlayer attendance={attendance} onAsk={onAsk} session={active} nextSession={nextSession} canvasCourseId={canvasCourseId} teachingClassId={teachingClassId} onClose={() => setActive(undefined)} />}
      {error && (error.empty
        ? <Typography variant="body2" color="text.secondary">{error.reason}</Typography>
        : <Alert severity="error"><AlertTitle>读取直播失败</AlertTitle>{error.reason}</Alert>)}
      {remaining.length > 0 && <Box>{remaining.map(renderSession)}</Box>}
      {enabled && list && !current.length && !future.length && !active && !error && <Typography variant="body2" color="text.secondary">本课程今天暂无待播或正在进行的直播。</Typography>}
      {future.length > 0 && <Box>
        {!active && !current.length ? <Typography variant="subtitle2" color="text.secondary">接下来的直播</Typography> :
        <Button size="small" aria-expanded={scheduleOpen} onClick={() => setScheduleOpen(open => !open)}>{scheduleOpen ? "收起安排" : "查看安排"}</Button>}
        {(scheduleOpen || (!active && !current.length)) && future.map(renderSession)}
      </Box>}
    </>}
  </>;
}
