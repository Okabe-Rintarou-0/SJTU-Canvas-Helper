import { usePlayerFullscreen } from "./use_player_fullscreen";
import { usePageContext } from "../lib/page_agent_context";
import { useClassAudio, type ClassClip } from "../lib/class_audio";
import { useLiveCode } from "./live_code";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import VideoPlayerControls from "./video_player_controls";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Hls from "hls.js";
import { Alert, Box, Button, LinearProgress, MenuItem, Select, Stack, Typography } from "@mui/material";
import { getConfig } from "../lib/config";
import { formatLiveError, livePlaybackURL, liveRequest } from "../lib/video_live";
import { exitVideoPictureInPicture, isVideoInPictureInPicture, restoreVideoPictureInPicture, supportsVideoPictureInPicture } from "../lib/video_picture_in_picture";
import type { CanvasLiveInfo, CanvasLiveSession } from "../lib/model";
import { PlaybackProxyError, preparePlaybackProxy } from "../lib/playback_proxy";
import PlaybackProxyAlert from "./playback_proxy_alert";

const LIVE_BUFFER_SECONDS = 30;
const liveOptions = {
  lowLatencyMode: true,
  maxBufferLength: LIVE_BUFFER_SECONDS,
  maxMaxBufferLength: LIVE_BUFFER_SECONDS,
  backBufferLength: LIVE_BUFFER_SECONDS,
  frontBufferFlushThreshold: LIVE_BUFFER_SECONDS,
};

function captureFrame(video: HTMLVideoElement | null) {
  if (!video || video.readyState < 2 || !video.videoWidth) return;
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(1280, video.videoWidth);
  canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
  try {
    canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", .83).split(",")[1];
  } catch { return; }
}

export default function VideoLivePlayer({ attendance, session, nextSession, canvasCourseId, teachingClassId, onAsk, onClose }: {
  attendance?: boolean;
  onAsk?: (session: CanvasLiveSession, clip?: ClassClip) => void;
  session: CanvasLiveSession; nextSession?: CanvasLiveSession; canvasCourseId?: number; teachingClassId?: number; onClose: () => void;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls>();
  const releaseSource = useRef<() => void>();
  const selectedCamera = useRef("");
  const wantsPlayback = useRef(true);
  const sourceChanging = useRef(false);
  const restorePip = useRef(false);
  const pipAttempted = useRef(false);
  const mounted = useRef(false);
  const activeSession = useRef(session.id);
  const [source, setSource] = useState<{ info: CanvasLiveInfo; sessionId: string; deadline: number; port: number }>();
  const [track, setTrack] = useState(0);
  const inset = useRef<HTMLVideoElement>(null);
  const [dual, setDual] = useState(false);
  const [swap, setSwap] = useState(false);
  const [corner, setCorner] = useState({ x: 1, y: 0 });
  const drag = useRef<{ x: number; y: number; moved: boolean }>();
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [proxyError, setProxyError] = useState<PlaybackProxyError>();
  const [retrying, setRetrying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [needsPip, setNeedsPip] = useState(false);
  const info = source?.info;
  const second = dual && !error && !ended && source?.sessionId === session.id && source.info.tracks.length > 1 ? (track === 0 ? 1 : 0) : undefined;
  const stage = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(true);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [awake, setAwake] = useState(true);
  const [cameraMenu, setCameraMenu] = useState(false);
  const [notice, setNotice] = useState("");
  const { fullscreen, toggleFullscreen } = usePlayerFullscreen(stage, !ended || !!nextSession, setNotice);
  const sleepTimer = useRef<number>();
  const clickTimer = useRef<number>();
  const wake = () => {
    setAwake(true);
    window.clearTimeout(sleepTimer.current);
    sleepTimer.current = window.setTimeout(() => setAwake(false), 2500);
  };
  useEffect(() => {
    return () => {
      window.clearTimeout(sleepTimer.current);
      window.clearTimeout(clickTimer.current);
    };
  }, []);

  const rememberPip = (element: HTMLVideoElement) => {
    if (isVideoInPictureInPicture(element)) restorePip.current = true;
    sourceChanging.current = true;
    pipAttempted.current = false;
  };

  const restorePictureInPicture = () => {
    const element = media.current;
    if (!element || !restorePip.current) return;
    pipAttempted.current = true;
    void restoreVideoPictureInPicture(element).then(() => {
      if (!mounted.current) { void exitVideoPictureInPicture(element).catch(() => {}); return; }
      restorePip.current = false;
      setNeedsPip(false);
    }).catch(() => { if (mounted.current && restorePip.current) setNeedsPip(true); });
  };

  useEffect(() => {
    const element = media.current;
    if (!element) return;
    mounted.current = true;
    const entered = () => { restorePip.current = false; setNeedsPip(false); };
    const left = () => {
      // Explicit exits stay exited; resetting the source can also force an exit.
      if (!sourceChanging.current) { restorePip.current = false; setNeedsPip(false); }
    };
    const presentationChanged = () => isVideoInPictureInPicture(element) ? entered() : left();
    element.addEventListener("enterpictureinpicture", entered);
    element.addEventListener("leavepictureinpicture", left);
    element.addEventListener("webkitpresentationmodechanged", presentationChanged);
    return () => {
      mounted.current = false;
      element.removeEventListener("enterpictureinpicture", entered);
      element.removeEventListener("leavepictureinpicture", left);
      element.removeEventListener("webkitpresentationmodechanged", presentationChanged);
      void exitVideoPictureInPicture(element).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const continuing = activeSession.current !== session.id;
    activeSession.current = session.id;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    setLoading(true); setError(""); setProxyError(undefined); setRetrying(false); setEnded(false); setNeedsPlay(false); setNeedsPip(false);
    // Retain the media element while the next lesson is loading.
    const load = async () => {
      try {
        const [next, config] = await liveRequest(Promise.all([
          invoke<CanvasLiveInfo>("get_video_live_info", { courseId: session.id, canvasCourseId, teachingClassId }), getConfig(),
        ]));
        const receivedAt = performance.now();
        if (cancelled) return;
        // Validate all media origins before starting the proxy.
        next.tracks.forEach((item) => livePlaybackURL(item.url, config.proxy_port));
        if (!next.tracks.length) throw new Error("当前教室暂无可用直播机位");
        await liveRequest(preparePlaybackProxy(config.proxy_port));
        if (cancelled) return;
        const camera = Math.max(0, next.tracks.findIndex((item) => item.name === selectedCamera.current));
        setTrack(camera); selectedCamera.current = next.tracks[camera].name;
        setSource({ info: next, sessionId: session.id, deadline: receivedAt + next.finishTime - next.serverTime, port: config.proxy_port });
        setError(""); setRetrying(false);
      } catch (e) {
        if (cancelled) return;
        // The service may open the next stream a little after its scheduled start.
        if (continuing && attempts < 5 && !(e instanceof PlaybackProxyError)) {
          setError("下一节直播连接未成功，正在自动重试。"); setRetrying(true);
          timer = window.setTimeout(() => void load(), Math.min(30_000, 2000 * 2 ** attempts++));
        } else { setError(formatLiveError(e).reason); setProxyError(e instanceof PlaybackProxyError ? e : undefined); setRetrying(false); setLoading(false); }
      }
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [session.id, canvasCourseId, teachingClassId, retry]);

  useEffect(() => {
    const element = media.current;
    if (!element || !source) return;
    const video = element;
    let hls: Hls | undefined;
    let released = false;
    const url = livePlaybackURL(source.info.tracks[track].url, source.port);
    setError(""); setLoading(true);
    sourceChanging.current = true;
    pipAttempted.current = false;
    if (Hls.isSupported()) {
      // Cap forward loading as well as played media; maxBufferSize alone is not a hard limit.
      // Eviction works in segment units. Native HLS below uses the browser's buffer policy.
      hls = new Hls(liveOptions);
      hlsRef.current = hls;
      hls.on(Hls.Events.ERROR, (_, event) => {
        if (event.fatal) {
          setError("直播连接中断或播放地址已过期，请重新连接。"); setLoading(false); release();
        }
      });
      hls.loadSource(url); hls.attachMedia(element);
    } else if (element.canPlayType("application/vnd.apple.mpegurl")) {
      element.src = url;
    } else {
      setError("当前系统的浏览器内核不支持 HLS 直播播放"); setLoading(false);
    }
    function release() {
      if (released) return;
      released = true;
      rememberPip(video);
      hls?.destroy(); hlsRef.current = undefined;
      video.pause(); video.removeAttribute("src"); video.load();
    }
    releaseSource.current = release;
    return release;
  }, [source, track]);

  useEffect(() => {
    if (!source) return;
    // Keep the service deadline independent of camera switches and the system clock.
    const timer = window.setTimeout(() => {
      if (activeSession.current === source.sessionId) setEnded(true);
    }, Math.max(0, source.deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [source]);

  useEffect(() => {
    if (!ended || source?.sessionId !== session.id) return;
    hlsRef.current?.stopLoad();
    // Keep the media attached for PiP during the break before a following lesson.
    if (!nextSession) {
      const element = media.current;
      if (element) void exitVideoPictureInPicture(element).catch(() => {});
      releaseSource.current?.(); restorePip.current = false;
    }
  }, [ended, source, session.id, nextSession]);

  const play = () => {
    const element = media.current;
    if (!element) return;
    void element.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (mounted.current && wantsPlayback.current && activeSession.current === source?.sessionId) {
        setNeedsPlay(true); setLoading(false);
      }
    });
  };
  const ready = () => {
    if (ended || source?.sessionId !== session.id) return;
    sourceChanging.current = false;
    setLoading(false);
    if (wantsPlayback.current) play();
    if (restorePip.current && !pipAttempted.current) restorePictureInPicture();
  };

  const goLive = () => {
    const element = media.current;
    const edge = hlsRef.current?.liveSyncPosition;
    if (!element) return;
    if (edge !== null && edge !== undefined) element.currentTime = edge;
    else if (element.seekable.length) element.currentTime = Math.max(0, element.seekable.end(element.seekable.length - 1) - 2);
    wantsPlayback.current = true;
    play();
  };

  const togglePlay = () => {
    wake();
    if (media.current?.paused) { wantsPlayback.current = true; play(); }
    else media.current?.pause();
  };
  const toggleMute = () => {
    const video = media.current;
    if (!video) return;
    if (!video.volume) { video.volume = .5; video.muted = false; }
    else video.muted = !video.muted;
  };
  const togglePip = async () => {
    const video = media.current;
    if (!video) return;
    try {
      setNotice("");
      if (isVideoInPictureInPicture(video)) await exitVideoPictureInPicture(video);
      else await restoreVideoPictureInPicture(video);
    } catch { setNotice("当前无法切换画中画"); }
  };
  // Keep the original audio and its rolling buffer alive when the views swap.
  useEffect(() => {
    const video = inset.current;
    const main = media.current;
    if (second === undefined || !source || !video || !main) return;
    const url = livePlaybackURL(source.info.tracks[second].url, source.port);
    let active = true;
    const failed = () => {
      if (!active) return;
      setDual(false); setSwap(false); setNotice("副机位暂时无法播放，已保留主机位。");
    };
    const hls = Hls.isSupported() ? new Hls(liveOptions) : undefined;
    if (hls) {
      hls.on(Hls.Events.ERROR, (_, event) => { if (event.fatal) failed(); });
      hls.loadSource(url); hls.attachMedia(video);
    } else video.src = url;
    const sync = () => {
      if (main.paused || main.seeking || main.readyState < 2) { video.pause(); return; }
      if (video.readyState < 2) return;
      const a = hlsRef.current?.playingDate, b = hls?.playingDate;
      if (video.seekable.length && main.seekable.length && !video.seeking) {
        const end = video.seekable.end(video.seekable.length - 1);
        const target = a && b ? video.currentTime + (a.valueOf() - b.valueOf()) / 1000
          : (hls?.latestLevelDetails?.edge ?? end)
            - ((hlsRef.current?.latestLevelDetails?.edge ?? main.seekable.end(main.seekable.length - 1)) - main.currentTime);
        if (Math.abs(target - video.currentTime) > .6 && target >= video.seekable.start(0) && target < end) video.currentTime = target;
      }
      if (video.paused) void video.play().catch(e => { if (e.name !== "AbortError") failed(); });
    };
    const events = ["pause", "playing", "seeking", "seeked", "waiting"];
    events.forEach(name => main.addEventListener(name, sync));
    video.addEventListener("canplay", sync);
    video.addEventListener("error", failed);
    const timer = window.setInterval(sync, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
      events.forEach(name => main.removeEventListener(name, sync));
      video.removeEventListener("canplay", sync);
      video.removeEventListener("error", failed);
      hls?.destroy(); video.pause(); video.removeAttribute("src"); video.load();
    };
  }, [source, second]);

  const liveContext = { courseId: canvasCourseId, note: "正在观看直播 " + session.title + "（场次 " + session.id + "）" };
  usePageContext(!ended && onAsk ? liveContext : undefined, () => liveContext);
  const clip = useClassAudio(media, !ended && !error && source?.sessionId === session.id ? JSON.stringify([session.id, track, retry]) : undefined, true);
  const code = useLiveCode(media, JSON.stringify([session.id, track, retry]), !!attendance && !ended && !error && source?.sessionId === session.id);
  const flipped = second !== undefined && swap;
  const ask = () => {
    if (!info || !onAsk || loading || error || ended || source?.sessionId !== session.id) return;
    const audio = clip();
    const primary = flipped ? inset.current : media.current;
    const delay = primary?.seekable.length ? Math.max(0, Math.round(primary.seekable.end(primary.seekable.length - 1) - primary.currentTime)) : undefined;
    onAsk(session, {
      ...(audio ?? { samples: new Int16Array(0), seconds: 0, live: true }),
      snapshot: {
        frame: captureFrame(primary),
        context: { sessionId: session.id, teachingClassId: session.teachingClassId, courseId: canvasCourseId,
          title: session.title, capturedAt: new Date().toISOString(), playing: !paused, behindEdgeSeconds: delay,
          camera: info.tracks[flipped ? second : track].name, audioCamera: info.tracks[track].name,
          cameras: info.tracks.map(t => t.name) },
      },
    });
  };
  const shown = awake || paused || cameraMenu || !!error;
  return <Stack spacing={1.5}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
      <Typography variant="subtitle2" sx={{ flex: 1, fontWeight: 700 }}>{session.beginTime?.slice(0, 16)}{session.endTime && "–" + session.endTime.split(/[ T]/).pop()?.slice(0, 5)} {session.classroomName}</Typography>
      {!ended && attendance && code.toggle}
      {onAsk && !ended && <Button size="small" startIcon={<ChatBubbleOutlineRoundedIcon />} aria-label="问 Agents"
        disabled={loading || !!error || source?.sessionId !== session.id} onClick={ask}>提问</Button>}
      <Button size="small" onClick={onClose}>关闭直播</Button>
    </Stack>
    {ended && <Alert severity="info">{nextSession ? "本节直播已结束，等待下一节自动接续。" : "本节直播已结束，可刷新录像列表查看回放。"}</Alert>}
    {!ended && error && (proxyError
      ? <PlaybackProxyAlert error={proxyError} onRetry={() => setRetry((value) => value + 1)} retryLabel="重新连接" />
      : <Alert severity={retrying ? "warning" : "error"}>{error}</Alert>)}
    {!ended && loading && <LinearProgress aria-label="正在连接直播" />}
    <Box sx={{ containerType: "inline-size" }}>
    <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", "@container (width < 720px)": { flexDirection: "column" } }}>
    <Box ref={stage} data-player-stage="" hidden={ended && !nextSession} tabIndex={0} onPointerMove={wake} onFocus={wake}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || ended) return;
        switch (event.key.toLowerCase()) {
          case " ": case "k": if (!event.repeat) togglePlay(); break;
          case "m": if (!event.repeat) toggleMute(); break;
          case "f": if (!event.repeat) void toggleFullscreen(); break;
          default: return;
        }
        event.preventDefault(); wake();
      }}
      sx={{ width: "100%", minWidth: 0, bgcolor: "#000", borderRadius: "8px", overflow: "hidden", position: "relative",
        containerType: "inline-size", cursor: shown ? undefined : "none", "&:fullscreen": { width: "100%", height: "100%", borderRadius: 0 } }}>
      <Box sx={{ position: "relative", width: "100%", aspectRatio: "16/9", height: fullscreen ? "100%" : undefined, maxHeight: fullscreen ? undefined : "65vh" }}>
      <video ref={media} playsInline aria-label="课堂直播播放器"
        onClick={() => {
          stage.current?.focus({ preventScroll: true });
          window.clearTimeout(clickTimer.current);
          if (!ended) clickTimer.current = window.setTimeout(togglePlay, 220);
        }}
        onDoubleClick={() => { window.clearTimeout(clickTimer.current); void toggleFullscreen(); }}
        onVolumeChange={({ currentTarget }) => { setMuted(currentTarget.muted); setVolume(currentTarget.volume); }}
        onCanPlay={ready} onPlaying={() => { setLoading(false); setNeedsPlay(false); }}
        onPlay={() => { wake(); setPaused(false); wantsPlayback.current = true; setNeedsPlay(false); }}
        onPause={(event) => {
          setPaused(true);
          if (!sourceChanging.current && !event.currentTarget.ended && !event.currentTarget.error) wantsPlayback.current = false;
        }}
        onError={() => { setProxyError(undefined); setError("直播无法播放，请重新连接或切换机位。"); setLoading(false); }}
        style={{ ...(flipped ? { position: "relative", zIndex: 1, pointerEvents: "none", transformOrigin: "top left",
          transform: `translate(${2 + corner.x * 64}%, ${3 + corner.y * 48}%) scale(.32)` } as const : {}), width: "100%", height: "100%", display: "block", aspectRatio: "16 / 9" }} />
      {second !== undefined && <Box component="button" type="button" aria-label="交换主副机位" title="点击交换机位，拖动调整位置"
        onPointerDown={event => {
          drag.current = { x: event.clientX, y: event.clientY, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const d = drag.current, box = stage.current?.getBoundingClientRect();
          if (!box || !d || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          if (Math.hypot(event.clientX - d.x, event.clientY - d.y) < 5) return;
          d.moved = true;
          const clamp = (n: number) => Math.max(0, Math.min(1, n));
          setCorner({ x: clamp((event.clientX - box.left - box.width * .16) / (box.width * .68)),
            y: clamp((event.clientY - box.top - box.height * .16) / (box.height * .68)) });
        }}
        onClick={event => { if (!event.detail || !drag.current?.moved) setSwap(v => !v); }}
        sx={{ position: "absolute", left: `${2 + corner.x * 64}%`, top: `${3 + corner.y * 48}%`,
          width: "32%", height: "32%", p: 0, border: "1px solid #ffffff80", borderRadius: 1,
          boxShadow: "0 3px 18px #0008", bgcolor: "transparent", touchAction: "none", cursor: "move", zIndex: 1 }} />}
      {second !== undefined && <video ref={inset} playsInline muted disablePictureInPicture
        aria-label={info?.tracks[second].name}
        style={{ position: "absolute", pointerEvents: "none", background: "#000", aspectRatio: "16/9",
          ...(flipped ? { inset: 0, width: "100%", height: "100%" }
            : { left: `${2 + corner.x * 64}%`, top: `${3 + corner.y * 48}%`, width: "32%", height: "32%", borderRadius: 4 }) }} />}
      </Box>
      {!ended && info && <VideoPlayerControls shown={shown} paused={paused} muted={muted || !volume} volume={volume}
        wake={wake} fullscreen={fullscreen} toggleFullscreen={toggleFullscreen} toggleMute={toggleMute} togglePlay={togglePlay}
        pictureInPicture={supportsVideoPictureInPicture(media.current) ? togglePip : undefined}
        changeVolume={value => { if (media.current) { media.current.volume = value; media.current.muted = !value; } }}
        live={{
          action: <Button size="small" color="inherit" disabled={!!error} onClick={goLive}
            sx={{ fontSize: "inherit", gap: .75, whiteSpace: "nowrap" }}>
            <Box component="span" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: "#ff6060" }} />回到直播
          </Button>,
          camera: <Select variant="standard" disableUnderline inputProps={{ "aria-label": "直播机位" }} value={second !== undefined ? -1 : track}
            onOpen={() => setCameraMenu(true)} onClose={() => { setCameraMenu(false); wake(); }}
            MenuProps={{ container: fullscreen ? stage.current : undefined, disableScrollLock: true }}
            onChange={e => {
              const index = Number(e.target.value);
              setSwap(false); setDual(index === -1);
              if (index === -1) return;
              selectedCamera.current = info.tracks[index].name;
              setTrack(index);
            }}
            sx={{ color: "inherit", fontSize: "inherit", borderRadius: 1, bgcolor: "rgba(255,255,255,.12)",
              pl: 1, maxWidth: "32cqw", "& svg": { color: "inherit" } }}>
            {info.tracks.length > 1 && <MenuItem value={-1}>双机位画中画</MenuItem>}
            {info.tracks.map((item, index) => <MenuItem key={index} value={index}>{item.name}</MenuItem>)}
          </Select>,
        }} />}
    </Box>
    {code.panel}
    </Box>
    </Box>
    {notice && <Alert severity="warning" onClose={() => setNotice("")}>{notice}</Alert>}
    {!ended && <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
      {!proxyError && <Button size="small" onClick={() => setRetry((value) => value + 1)}>重新连接</Button>}
      {needsPlay && <Button size="small" onClick={() => { wantsPlayback.current = true; play(); }}>继续播放</Button>}
      {needsPip && <Button size="small" onClick={restorePictureInPicture}>恢复画中画</Button>}
    </Stack>}
    {nextSession && <Typography variant="caption" color="text.secondary">下一节：{nextSession.beginTime}，开始后自动接续。</Typography>}
  </Stack>;
}
