import { usePlayerFullscreen } from "./use_player_fullscreen";
import { usePageContext } from "../lib/page_agent_context";
import { useClassAudio, type ClassClip } from "../lib/class_audio";
import { DownloadIcon } from "../lib/action_icons";
import { EXTERNAL_AGENT_NAMES, externalAgentEnabled, type ExternalAgentProvider } from "../lib/external_agents";
import { Menu, MenuItem } from "@mui/material";
import ArrowDropDownRoundedIcon from "@mui/icons-material/ArrowDropDownRounded";
import AgentProviderIcon from "./agent_provider_icon";
import SubtitlesOutlinedIcon from "@mui/icons-material/SubtitlesOutlined";
import { canvasAgentSession, type AgentEvent } from "../lib/canvas_agent_session";
import type { AgentReference } from "../lib/agent_references";
import VideoPlayerControls, { PlayerIcon, PlayerPill, type PlayerPanel } from "./video_player_controls";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Alert, Box, Button, Chip, CircularProgress, Card, Dialog, DialogActions, DialogContent, DialogTitle, Divider, FormControlLabel, IconButton, Popover, Slider, Stack, Switch, Typography } from "@mui/material";
import Draggable from "react-draggable";
import { surfaceCardSx } from "../lib/styles";
import { getConfig } from "../lib/config";
import { srtToVtt } from "../lib/utils";
import { canSummarizeRecording, recordingKey, recordingMaterialAvailability, videoMaterialMessages, type SubtitleProofreadResult, type VideoChapterSegment, type VideoMaterial, type VideoSession, type VideoSubtitleTrack, type VideoSubtitleVersions } from "../lib/video_library";
import { videoErrorMessage } from "../lib/video_errors";
import { recordingRequest, resolveRecording, enqueueVideoTrack } from "../lib/video_library_tasks";
import type { CanvasVideo, VideoPlayInfo } from "../lib/model";
import { useMediaElement } from "../lib/media_element";
import { PlaybackProxyError, preparePlaybackProxy } from "../lib/playback_proxy";
import PlaybackProxyAlert from "./playback_proxy_alert";
import { recordingTopic, validVideoTopic } from "../lib/video_topics";
import { alignedTime, audioOffset, chapterAt, hasKnownAudio, observeSilentVideo, playbackTime, recordingEdges, subtitleCues, suggestedAudioTrack, synchronizeMedia, videoRates, watchPlaybackAfterRateChange } from "../lib/video_playback";
import { bestPlaybackSource, canPlayRecording, openVideoCloudFile, playbackSources, sourceLabels, videoSyncKeys, type PlaybackSource, type VideoMediaUrl, type VideoSyncStatus } from "../lib/video_sync";
import { exitVideoPictureInPicture, isVideoInPictureInPicture, restoreVideoPictureInPicture, supportsVideoPictureInPicture } from "../lib/video_picture_in_picture";
import type { DownloadCourse } from "../lib/downloads";

function playbackURL(url: string, port: number, source: CanvasVideo["source"]): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "videos.sjtu.edu.cn" && parsed.pathname.startsWith("/vod/")) {
      return `http://localhost:${port}/${source === "legacy" ? "legacy-vod" : "canvas-vod"}/${parsed.pathname.slice(5)}${parsed.search}`;
    }
    if (parsed.hostname === "live.sjtu.edu.cn") {
      return `http://localhost:${port}${parsed.pathname.startsWith("/vod/") ? "" : "/canvas-live"}${parsed.pathname}${parsed.search}`;
    }
  } catch { /* Media element reports an invalid source. */ }
  return url;
}

type PlayerProps = {
  course?: DownloadCourse; referenceCourseId?: number; account?: string; syncStatus?: VideoSyncStatus; initialSource?: PlaybackSource;
  session: VideoSession; initialKey: string; seconds?: number; seekRequest?: string; compact?: boolean; visible?: boolean;
  onPictureInPictureChange?: (floating: boolean) => void;
  onProgressTime?: (key: string, seconds: number) => void;
  onActiveChange?: (key: string) => void; topics?: Record<string, string>;
  onTopicChange?: (key: string, topic: string) => void; onClose: () => void; onSummarize?: (video: CanvasVideo) => void;
  onDownload?: (video: CanvasVideo, track: number) => void;
  recordingReference?: (video: CanvasVideo) => AgentReference | undefined;
  onOpenProofread?: (id: string) => void;
  onAsk?: (video: CanvasVideo, timeMs: number, clip?: ClassClip) => boolean;
};

// Raw tracks use numbers 1–100. The composite is a playback choice only.
const compositeIndex = 100;
const cameraLabel = (index: number) => index === compositeIndex ? "合成机位" : "机位 " + (index + 1);

export default function VideoLibraryPlayer(props: PlayerProps) {
  const { session, course, onClose } = props;
  // Replacing the playlist can invalidate the previous selection before effects
  // run. Mount a fresh selection for that range, while preserving playback on
  // ordinary parent renders and same-range citation seeks.
  if (!session.videos.length) return <Alert severity="info">此播放范围内没有录像。<Button onClick={onClose}>关闭播放</Button></Alert>;
  return <PlayerSession key={JSON.stringify([course?.id, session.id, session.videos.map(recordingKey)])} {...props} />;
}

type PlaybackPrompt = { key: string; kind: "leading" | "trailing" | "ended" | "tail"; until?: number; position?: number };
const subtitleLabels = { canvas: "Canvas 原始字幕", canvasAi: "Canvas AI+", local: "AI 精校字幕" };
const emptyPlayback = { paused: true, time: 0, duration: 0, buffered: [] as { start: number; end: number }[] };

function PlayerSession({ session, course, referenceCourseId, account, syncStatus, initialSource, initialKey, seconds = 0, seekRequest, compact, visible = true, onPictureInPictureChange, onProgressTime, onActiveChange, topics = {}, onTopicChange, onClose, onSummarize, onDownload, onAsk, recordingReference, onOpenProofread }: PlayerProps) {
  const [active, setActive] = useState(() => session.videos.some((v) => recordingKey(v) === initialKey) ? initialKey : recordingKey(session.videos.find((v) => canPlayRecording(v, syncStatus)) ?? session.videos[0]));
  useEffect(() => { onActiveChange?.(active); }, [active, onActiveChange]);
  const [tracks, setTracks] = useState<VideoPlayInfo[]>([]);
  const [downloadNotice, setDownloadNotice] = useState("");
  const [download, setDownload] = useState<{ video: CanvasVideo; track: VideoPlayInfo; index: number }>();
  const downloadTitleId = useId();
  const [sourceNotice, setSourceNotice] = useState("");
  const playbackStates = useRef(new Map<number, { time: number; paused: boolean }>());
  const [onlineUrls, setOnlineUrls] = useState<string[]>([]);
  const [mediaKey, setMediaKey] = useState(initialKey);
  const [media, setMedia] = useState<VideoMediaUrl[]>([]);
  const [preferredSource, setPreferredSource] = useState(initialSource);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [rate, setRate] = useState(() => {
    const saved = Number(localStorage.getItem("video-playback-rate"));
    return saved >= 0.0625 && saved <= 16 ? saved : 1;
  });
  const rateRef = useRef(rate);
  const cancelRateWatch = useRef<() => void>();
  rateRef.current = rate;
  const [audioChoices, setAudioChoices] = useState<Record<string, number>>({});
  const [mix, setMix] = useState(false);
  const [quietUrl, setQuietUrl] = useState("");
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [main, setMain] = useState(0);
  const [secondary, setSecondary] = useState(-1);
  const [sync, setSync] = useState(true);
  const [continuous, setContinuous] = useState(true);
  const [autoSkipEdges, setAutoSkipEdges] = useState(() => localStorage.getItem("video-auto-skip-edges") !== "false");
  const [captions, setCaptions] = useState(true);
  const [volume, setVolume] = useState(1);
  const lastAudibleVolume = useRef(1);
  const [muted, setMuted] = useState(false);
  const [playback, setPlayback] = useState(emptyPlayback);
  const [controlsAwake, setControlsAwake] = useState(true);
  const [panel, setPanel] = useState<{ key: PlayerPanel; anchor: HTMLButtonElement }>();
  const panelId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const { fullscreen, toggleFullscreen } = usePlayerFullscreen(stageRef, visible, setSourceNotice);
  const stopResize = useRef<() => void>();
  const clickTimer = useRef<number>();
  const idleTimer = useRef<number>();
  const [prompt, setPrompt] = useState<PlaybackPrompt>();
  const [clock, setClock] = useState(0);
  const leadingHandled = useRef(new Set<string>());
  const trailingHandled = useRef(new Set<string>());
  const advanceSuppressed = useRef(new Set<string>());
  const manualSeeks = useRef(new Map<string, number>());
  const citationKeys = useRef(new Set<string>(seconds > 0 ? [initialKey] : []));
  const [size, setSize] = useState(25);
  const [opacity, setOpacity] = useState(0.9);
  const [subtitle, setSubtitle] = useState<string>();
  const [subtitleSrt, setSubtitleSrt] = useState("");
  const [subtitleVersions, setSubtitleVersions] = useState<VideoSubtitleTrack[]>([]);
  const [showChatter, setShowChatter] = useState(false);
  const subtitleChoices = useRef(new Map<string, VideoSubtitleTrack["source"]>());
  const [subtitleSource, setSubtitleSource] = useState<VideoMaterial["subtitleSource"]>();
  const selectedSubtitle = mediaKey === active ? subtitleVersions.find((track) => track.source === subtitleSource) : undefined;
  const [subtitleLoading, setSubtitleLoading] = useState(true);
  const [subtitleError, setSubtitleError] = useState(false);
  const proofreadRequest = useRef<string | undefined>(undefined);
  const [proofreading, setProofreading] = useState<{ key: string; running: boolean; message: string; error?: boolean }>();
  const activeRef = useRef(active);
  activeRef.current = active;
  const mounted = useRef(true);
  const [loading, setLoading] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [seekTarget, setSeekTarget] = useState<number | undefined>(seconds > 0 ? seconds : undefined);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [proxyError, setProxyError] = useState<PlaybackProxyError>();
  const [retry, setRetry] = useState(0);
  const { ref: mainRef, attach: attachMain } = useMediaElement();
  const { ref: subRef, attach: attachSub } = useMediaElement();
  const { ref: audioRef, attach: attachAudio } = useMediaElement();
  const overlayRef = useRef<HTMLDivElement>(null);
  const seek = useRef(seconds);
  const pendingSeeks = useRef(new WeakMap<HTMLVideoElement, { seconds: number; issued: boolean }>());
  const video = session.videos.find((v) => recordingKey(v) === active)!;
  const [chapterData, setChapterData] = useState<{ video: CanvasVideo; chapters: VideoChapterSegment[] }>();
  const chapters = chapterData?.video === video ? chapterData.chapters : [];
  const offsetKey = "video-audio-offset:" + JSON.stringify([account, course?.id, video.classroomName]);
  const offset = offsets[offsetKey] ?? audioOffset(Number(localStorage.getItem(offsetKey)));
  const changeOffset = (value: number) => {
    const next = audioOffset(value);
    localStorage.setItem(offsetKey, String(next));
    setOffsets((previous) => ({ ...previous, [offsetKey]: next }));
  };
  const sourcesFor = (index: number) => ({
    online: onlineUrls[index],
    local: media.find((entry) => entry.target === "local" && entry.asset.kind === "video" && entry.asset.track === index + 1)?.url,
    cloud: media.find((entry) => entry.target === "cloud" && entry.asset.kind === "video" && entry.asset.track === index + 1)?.url,
  });
  const availableFor = (index: number, includeFailed = false) => playbackSources.filter((source) => {
    const url = sourcesFor(index)[source];
    return !!url && (includeFailed || !failedUrls.includes(url));
  });
  const sourceFor = (index: number) => bestPlaybackSource(availableFor(index), preferredSource)
    ?? bestPlaybackSource(availableFor(index, true), preferredSource);
  const cameraIndices = [...new Set([
    ...onlineUrls.flatMap((url, i) => url ? [i] : []),
    ...media.filter((entry) => entry.asset.kind === "video").map((entry) => entry.asset.track - 1),
  ])].sort((a, b) => a - b);
  const primarySource = sourceFor(main);
  const mainUrl = mediaKey === active && primarySource ? sourcesFor(main)[primarySource] : undefined;
  const chapterPlaybackReady = !!mainUrl;
  useEffect(() => {
    if (!chapterPlaybackReady || [video, ...(video.alternatives ?? [])].every((candidate) => candidate.source === "legacy")) return;
    let current = true;
    void invoke<VideoChapterSegment[]>("get_video_chapters", { request: recordingRequest(video) })
      .then((segments) => { if (current && Array.isArray(segments)) setChapterData({ video, chapters: segments }); })
      .catch(() => {});
    return () => { current = false; };
  }, [chapterPlaybackReady, video]);
  const cameraUrl = (index: number) => {
    const source = bestPlaybackSource(availableFor(index), preferredSource);
    return source ? sourcesFor(index)[source] : undefined;
  };
  const secondaryUrl = mediaKey === active ? cameraUrl(secondary) : undefined;
  const choiceKey = active + ":" + main;
  const fallbackUrl = cameraUrl(0);
  const cloudFile = syncStatus?.[active]?.find((entry) => entry.target === "cloud" && (main === compositeIndex ? entry.asset.kind === "composite" : entry.asset.kind === "video" && entry.asset.track === main + 1));
  const autoAudio = main > 0 && !!fallbackUrl && (primarySource === "online"
    ? suggestedAudioTrack(main, true, tracks[main]) === 0
    : media.some((entry) => entry.url === mainUrl && entry.needsAudio));
  const chosenAudio = audioChoices[choiceKey] ?? (autoAudio ? 0 : -1);
  const audioUrl = mediaKey === active && chosenAudio !== main ? cameraUrl(chosenAudio) : undefined;
  const useSecondaryAudio = !!audioUrl && chosenAudio === secondary;
  const probeSilence = main > 0 && !!fallbackUrl && primarySource === "online" && !!mainUrl?.startsWith("http://localhost:")
    && !audioUrl && !hasKnownAudio(tracks[main]?.rtmpUrlHdv);
  const chooseAudio = (index: number) => {
    remember();
    setAudioChoices((previous) => ({ ...previous, [choiceKey]: index }));
  };
  const clip = useClassAudio(audioUrl ? useSecondaryAudio ? subRef : audioRef : mainRef, onAsk ? audioUrl || mainUrl : undefined, false);
  const item = visible && onAsk ? recordingReference?.(video) : undefined;
  usePageContext(item?.kind === "video" ? { references: [item] } : undefined, () => {
    if (item?.kind !== "video") return {};
    const seconds = mainRef.current?.currentTime;
    if (mediaKey !== active || seconds == null || !Number.isFinite(seconds)) return { references: [item] };
    const timeMs = Math.max(0, Math.round(seconds * 1000));
    return { references: [{ ...item, id: item.id + ":" + timeMs, timeMs }] };
  });
  const askAtCurrentTime = () => {
    const element = mainRef.current;
    if (!element || !Number.isFinite(element.currentTime)) return;
    const timeMs = Math.max(0, Math.round(element.currentTime * 1000));
    const audio = clip();
    const opened = audio ? onAsk?.(video, timeMs, audio) : onAsk?.(video, timeMs);
    if (!opened) return;
    setPanel(undefined);
    if (fullscreen) void toggleFullscreen();
    if (!element.paused) element.pause();
  };

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const hasProofreadHistory = !!onOpenProofread;
  useEffect(() => { if (hasProofreadHistory && visible) void canvasAgentSession.loadHistory(); }, [hasProofreadHistory, visible, account]);
  const proofreadId = useSyncExternalStore(canvasAgentSession.subscribe, () => {
    if (!onOpenProofread) return;
    // A follow-up on an older run must not replace the latest run for this recording.
    let latest: { id: string; time: string } | undefined;
    for (const chat of canvasAgentSession.getSnapshot().conversations) {
      if (chat.proofreadKey !== active) continue;
      const time = chat.proofreadAt ?? chat.updatedAt;
      if (!latest || time > latest.time) latest = { id: chat.id, time };
    }
    return latest?.id;
  });
  const openProofread = () => {
    if (!proofreadId || !onOpenProofread) return;
    setPanel(undefined);
    if (fullscreen) void toggleFullscreen();
    onOpenProofread(proofreadId);
  };
  const installTrack = useCallback((key: string, track: VideoSubtitleTrack, topic?: string | null) => {
    if (key !== activeRef.current) return;
    if (validVideoTopic(topic)) onTopicChange?.(key, topic);
    setSubtitleSrt(track.srt);
    setSubtitleSource("local");
    setShowChatter(false);
    setSubtitleVersions(previous => [track, ...previous.filter(item => item.source !== "local")]);
    subtitleChoices.current.set(key, "local");
  }, [onTopicChange]);
  useEffect(() => canvasAgentSession.subscribeSubtitles(({ key, track, topic }) => {
    if (key !== activeRef.current) return;
    installTrack(key, track, topic);
    setProofreading({ key, running: false, message: "已更新本节精校字幕" });
  }), [installTrack]);

  const [proofreadMenu, setProofreadMenu] = useState<HTMLElement | null>(null);
  const [providers, setProviders] = useState<ExternalAgentProvider[]>();
  useEffect(() => {
    if (!proofreadMenu) return;
    let stale = false;
    setProviders(undefined);
    void Promise.all([invoke<ExternalAgentProvider[]>("list_external_agents"), getConfig()]).then(([items, config]) => {
      if (!stale) setProviders(items.filter(item => externalAgentEnabled(item, config)));
    }).catch(() => { if (!stale) setProviders([]); });
    return () => { stale = true; };
  }, [proofreadMenu]);
  useEffect(() => { setProofreadMenu(null); }, [active]);
  const proofreadExternally = async (provider: ExternalAgentProvider) => {
    setProofreadMenu(null);
    const reference = recordingReference?.(video);
    if (!reference || reference.kind !== "video" || reference.recordingKey !== active) return;
    setPanel(undefined);
    if (fullscreen) void toggleFullscreen();
    try {
      const title = [video.courseBeginTime?.slice(0, 16), video.videoName || session.title, "字幕精校"].filter(Boolean).join(" · ");
      const id = await canvasAgentSession.proofreadWithAgent(provider, reference, title, account);
      if (mounted.current && activeRef.current === active) onOpenProofread?.(id);
    } catch (error) {
      if (mounted.current) setProofreading({ key: active, running: false, error: true, message: videoErrorMessage(error) });
    }
  };

  const proofread = async () => {
    if (proofreadRequest.current) return;
    const requestId = crypto.randomUUID();
    proofreadRequest.current = requestId;
    const reference = recordingReference?.(video);
    const canvasCourseId = referenceCourseId ?? (reference?.kind === "video"
      ? reference.scope.source === "canvas" ? reference.scope.id : reference.canvasCourseId
      : Number(course?.id));
    const refresh = subtitleVersions.some(track => track.source === "local");
    const key = recordingKey(video);
    setProofreading({ key, running: true, message: "正在准备字幕精校" });
    const onEvent = new Channel<AgentEvent>();
    let conversation: Awaited<ReturnType<typeof canvasAgentSession.beginProofread>> | undefined;
    onEvent.onmessage = (event) => {
      conversation?.event(event);
      const message = event.type === "status" ? event.text :
        event.type === "tool" && event.tool.status === "running" ? "正在" + event.tool.label : undefined;
      if (!message) return;
      if (mounted.current && proofreadRequest.current === requestId) setProofreading({ key, running: true, message });
    };
    try {
      if (reference) {
        const title = [video.courseBeginTime?.slice(0, 16), video.videoName || session.title].filter(Boolean).join(" · ");
        conversation = await canvasAgentSession.beginProofread(requestId, key, reference, title, account);
      }
      const { material, report, track } = await invoke<SubtitleProofreadResult>("proofread_video_subtitles", {
        request: recordingRequest(video), requestId, refresh, onEvent,
        canvasCourseId: canvasCourseId && Number.isSafeInteger(canvasCourseId) && canvasCourseId > 0 ? canvasCourseId : undefined,
      });
      void conversation?.finish([
        report.cached ? "已复用本节的精校字幕。" : `精校完成，共 ${report.lineCount} 句，修改 ${report.changedLines} 句。`,
        report.topic && `主题 · ${report.topic}`,
        report.glossary?.length && `课程术语 · ${report.glossary.join("、")}`,
        material.warnings?.join("；"),
      ].filter(Boolean).join("\n\n"), "success");
      if (mounted.current) {
        if (activeRef.current !== key && validVideoTopic(report.topic)) onTopicChange?.(key, report.topic);
        installTrack(key, track ?? { source: "local", srt: material.srt, fullSrt: material.srt, chatterCount: 0 }, report.topic);
        setProofreading({ key, running: false, message: `${report.cached ? "已复用精校结果" : `精校完成 · ${(report.elapsedMs / 1000).toFixed(1)} 秒`} · 修改 ${report.changedLines} 句${report.topic ? ` · ${report.topic}` : ""}${material.warnings?.length ? `；${material.warnings.join("；")}` : " · 已保存"}` });
      }
    } catch (error) {
      const reason = videoErrorMessage(error);
      const cancelled = reason.includes("精校已取消");
      void conversation?.finish(cancelled ? "精校已取消" : `精校失败，${reason}`, cancelled ? "cancelled" : "error");
      if (mounted.current) setProofreading(cancelled
        ? { key, running: false, message: "精校已取消" }
        : { key, running: false, message: `字幕精校失败：${reason}；继续使用当前字幕。`, error: true });
    } finally {
      onEvent.onmessage = () => {};
      proofreadRequest.current = undefined;
    }
  };

  const chooseSubtitle = (source: VideoSubtitleTrack["source"]) => {
    const track = subtitleVersions.find((item) => item.source === source);
    if (!track) return;
    subtitleChoices.current.set(active, source);
    setSubtitleSource(source);
    setSubtitleSrt(showChatter ? track.fullSrt : track.srt);
  };

  const applyPendingSeek = (element: HTMLVideoElement, retry = true) => {
    const pending = pendingSeeks.current.get(element);
    if (!pending) return;
    const { duration, seekable } = element;
    const target = Number.isFinite(duration) && duration > 0 ? Math.min(pending.seconds, duration) : pending.seconds;
    if (Math.abs(element.currentTime - target) < (pending.issued ? 0.25 : 0.05)) {
      if (element.readyState >= 1 && !element.seeking) {
        pendingSeeks.current.delete(element);
        if (element === mainRef.current && element.readyState >= 2) setSeekTarget(undefined);
      }
      return;
    }
    if (element.seeking || (!retry && pending.issued)) return;
    // WebView can initially report only the buffered range and expand it asynchronously.
    if (seekable?.length) {
      let index = 0;
      while (index < seekable.length && (target < seekable.start(index) || target > seekable.end(index))) index++;
      if (index === seekable.length) return;
    }
    try {
      element.currentTime = target;
      pending.issued = true;
    } catch { /* Try again after the media reports readiness or a new seekable range. */ }
  };
  const seekElement = (element: HTMLVideoElement | null, seconds: number) => {
    if (!element) return;
    pendingSeeks.current.set(element, { seconds, issued: false });
    applyPendingSeek(element);
    if (element === mainRef.current) {
      setSeekTarget(seconds > 0 && pendingSeeks.current.has(element) ? seconds : undefined);
    }
  };

  const vtt = useMemo(() => subtitleSrt ? srtToVtt(subtitleSrt) : "", [subtitleSrt]);
  const cues = useMemo(() => subtitleCues(vtt), [vtt]);
  const cueText = captions && mediaKey === active
    ? cues.filter(({ start, end }) => playback.time >= start && playback.time < end).map(({ text }) => text).join("\n")
    : "";

  useEffect(() => {
    if (!vtt) { setSubtitle(undefined); return; }
    const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    setSubtitle(url);
    return () => URL.revokeObjectURL(url);
  }, [vtt]);

  useEffect(() => {
    if (seconds > 0) citationKeys.current.add(initialKey);
    setPrompt(undefined);
    if (initialSource && active === initialKey && mainUrl && seconds === 0) {
      remember();
      setError("");
      setPreferredSource(initialSource);
      setFailedUrls([]);
      return;
    }
    setPreferredSource(initialSource);
    setFailedUrls([]);
    seek.current = seconds;
    setSeekTarget(seconds > 0 ? seconds : undefined);
    playbackStates.current.clear();
    if (session.videos.some((v) => recordingKey(v) === initialKey)) setActive(initialKey);
    if (active === initialKey) {
      seekElement(mainRef.current, seconds);
      if (sync || useSecondaryAudio) seekElement(subRef.current, alignedTime(seconds, useSecondaryAudio ? offset : 0, subRef.current?.duration ?? Infinity));
      seekElement(audioRef.current, alignedTime(seconds, offset, audioRef.current?.duration ?? Infinity));
    }
    // A new citation may target the current recording at a different timestamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKey, initialSource, seconds, seekRequest]);

  const [floating, setFloating] = useState(false);
  const pipHandler = useRef(onPictureInPictureChange);
  pipHandler.current = onPictureInPictureChange;
  useEffect(() => {
    const video = mainRef.current;
    if (!video) return;
    let inPip = false;
    const update = (next: boolean) => {
      if (next === inPip) return;
      inPip = next;
      setFloating(next);
      pipHandler.current?.(next);
    };
    const enter = () => update(true);
    const leave = () => update(false);
    const syncMode = () => update(isVideoInPictureInPicture(video));
    video.addEventListener("enterpictureinpicture", enter);
    video.addEventListener("leavepictureinpicture", leave);
    video.addEventListener("webkitpresentationmodechanged", syncMode);
    syncMode();
    return () => {
      video.removeEventListener("enterpictureinpicture", enter);
      video.removeEventListener("leavepictureinpicture", leave);
      video.removeEventListener("webkitpresentationmodechanged", syncMode);
      leave();
    };
  }, [active, main, mainRef, mainUrl, probeSilence]);

  useEffect(() => {
    if (visible || floating) return;
    setPanel(undefined);
    mainRef.current?.pause();
    subRef.current?.pause();
    audioRef.current?.pause();
  }, [visible, floating, mainRef, subRef, audioRef]);

  useEffect(() => {
    let cancelled = false;
    setMediaKey(active);
    setBuffering(true);
    setSeekTarget(seek.current > 0 ? seek.current : undefined);
    setPlayback(emptyPlayback);
    setPanel(undefined);
    setLoading(true); setSubtitleLoading(true); setSubtitleError(false); setSubtitleSource(undefined); setError(""); setProxyError(undefined); setDownloadNotice(""); setSourceNotice(""); setTracks([]); setOnlineUrls([]); setMedia([]); setFailedUrls([]); setSubtitle(undefined); setSubtitleSrt(""); setSubtitleVersions([]); setShowChatter(false); setMain(0); setSecondary(-1);
    void (async () => {
      let cached: VideoMediaUrl[] = [];
      let config: Awaited<ReturnType<typeof getConfig>>;
      try {
        // Resolve the online stream concurrently, without blocking local playback
        // or leaving an unhandled rejection if the user switches recordings.
        const online = resolveRecording(video).then(result => ({ result }), reason => ({ reason }));
        const [settings, entries] = await Promise.all([
          getConfig(),
          account ? invoke<VideoMediaUrl[]>("get_video_media", { account, keys: videoSyncKeys(video) }).catch(() => []) : [],
        ]);
        config = settings;
        if (Array.isArray(entries)) cached = entries.map(entry => entry.asset.kind === "composite"
          ? { ...entry, asset: { kind: "video", track: compositeIndex + 1 } } : entry);
        if (cached.length) await preparePlaybackProxy(config.proxy_port);
        if (cancelled) return;
        setMedia(cached);
        const first = cached.find((entry) => entry.target === (initialSource ?? "local") && entry.asset.kind === "video");
        if (first) {
          setMain(cached.some((entry) => entry.target === first.target && entry.asset.kind === "video" && entry.asset.track === 1) ? 0 : first.asset.track - 1);
          setLoading(false);
        }
        const resolution = await online;
        if (cancelled) return;
        if ("reason" in resolution) throw resolution.reason;
        const { info, source } = resolution.result;
        const next = info.videoPlayResponseVoList.map((track) => playbackURL(track.rtmpUrlHdv, config.proxy_port, source));
        if (next.some((url) => url.startsWith("http://localhost:" + config.proxy_port + "/"))) {
          await preparePlaybackProxy(config.proxy_port);
        }
        if (cancelled) return;
        const savedVideos = cached.filter((entry) => entry.asset.kind === "video");
        const onlineCamera = next.findIndex(Boolean);
        if (onlineCamera < 0 && !savedVideos.length) throw new Error("暂无可播放机位");
        setMain((index) => next[index] || savedVideos.some((entry) => entry.asset.track === index + 1)
          ? index : onlineCamera >= 0 ? onlineCamera : Math.min(...savedVideos.map((entry) => entry.asset.track)) - 1);
        setOnlineUrls(next); setTracks(info.videoPlayResponseVoList);
      } catch (error) {
        if (cancelled) return;
        const videoFiles = cached.filter((entry) => entry.asset.kind === "video");
        if (error instanceof PlaybackProxyError || !videoFiles.length) {
          setError(videoErrorMessage(error)); setProxyError(error instanceof PlaybackProxyError ? error : undefined);
        } else if (!videoFiles.some((entry) => entry.asset.track === 1)) {
          setMain(Math.min(...videoFiles.map((entry) => entry.asset.track)) - 1);
        }
      } finally { if (!cancelled) setLoading(false); }
      if (cancelled) return;
      const availability = recordingMaterialAvailability(video, "subtitle");
      let failed = false;
      try {
        if (availability !== "legacy" && availability !== "pending") {
          try {
            const versions = await invoke<VideoSubtitleVersions>("get_video_subtitle_versions", { request: recordingRequest(video) });
            if (!Array.isArray(versions.tracks)) throw new Error("字幕版本响应无效");
            if (!cancelled) {
              setSubtitleVersions(versions.tracks);
              const selected = versions.tracks.find((track) => track.source === subtitleChoices.current.get(recordingKey(video))) ?? versions.tracks[0];
              if (selected) { setSubtitleSrt(selected.srt); setSubtitleSource(selected.source); return; }
            }
          } catch { failed = true; }
        }
        for (const source of ["local", "cloud"]) {
          const saved = cached.find((entry) => entry.target === source && entry.asset.kind === "subtitle");
          if (!saved || cancelled) continue;
          try {
            const response = await fetch(saved.url);
            if (!response.ok) { failed = true; continue; }
            const text = await response.text();
            if (!cancelled && text.trim()) { setSubtitleSrt(text); return; }
          } catch { failed = true; }
        }
        if (!cancelled) setSubtitleError(failed);
      } finally {
        if (!cancelled) setSubtitleLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // The initial source can also change within the same recording without reloading its metadata.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, retry, account]);

  // The proxy is shared with classroom live playback; App stops it when exiting.
  useEffect(() => {
    const primary = mainRef.current;
    if (!primary || (!visible && !floating)) return;
    const followers: { element: HTMLVideoElement; offset: number }[] = [];
    if (subRef.current && (sync || useSecondaryAudio)) followers.push({ element: subRef.current, offset: useSecondaryAudio ? offset : 0 });
    if (audioRef.current) followers.push({ element: audioRef.current, offset });
    return synchronizeMedia(primary, followers);
  }, [mainUrl, secondaryUrl, audioUrl, sync, useSecondaryAudio, offset, visible, floating, main, secondary, mainRef, subRef, audioRef]);

  useEffect(() => {
    const element = mainRef.current;
    if (element && probeSilence && mainUrl) {
      return observeSilentVideo(element, () => setQuietUrl(mainUrl));
    }
  }, [active, main, mainRef, mainUrl, probeSilence]);

  useEffect(() => () => cancelRateWatch.current?.(), [active, main, mainUrl, probeSilence, visible]);

  const changeRate = (next: number) => {
    if (!Number.isFinite(next) || next <= 0 || next === rateRef.current) return;
    cancelRateWatch.current?.();
    rateRef.current = next;
    localStorage.setItem("video-playback-rate", String(next));
    setRate(next);
    const primary = mainRef.current;
    if (primary && primary.playbackRate !== next) primary.playbackRate = next;
    for (const follower of [subRef.current, audioRef.current]) {
      const followerRate = Math.min(4, next);
      if (follower && follower.playbackRate !== followerRate) follower.playbackRate = followerRate;
    }
    if (primary) cancelRateWatch.current = watchPlaybackAfterRateChange(primary);
  };
  const remember = () => {
    for (const [index, element] of [[main, mainRef.current], [secondary, subRef.current]] as const) {
      if (element && index >= 0) playbackStates.current.set(index, { time: element.currentTime, paused: element.paused });
    }
  };
  const restore = (element: HTMLVideoElement | null, index: number) => {
    if (!element) return;
    const saved = playbackStates.current.get(index);
    seekElement(element, saved?.time ?? seek.current);
    element.playbackRate = rateRef.current;
    if ((!visible && !floating) || (saved ? saved.paused : compact)) element.pause();
    else void element.play().catch(() => {});
  };
  const changeMain = (next: number) => {
    remember(); seek.current = mainRef.current?.currentTime ?? 0;
    setError("");
    setSourceNotice("");
    setProxyError(undefined);
    if (next === secondary) setSecondary(main);
    setMain(next);
  };
  const switchVideo = useCallback((key: string) => {
    if (key === active) return;
    setPrompt(undefined);
    playbackStates.current.clear();
    seek.current = 0;
    setActive(key);
  }, [active]);
  const playable = (v: CanvasVideo) => canPlayRecording(v, syncStatus);
  const sectionIndex = session.videos.indexOf(video);
  const nextIndex = session.videos.findIndex((item, index) => index > sectionIndex && playable(item));
  const nextKey = nextIndex < 0 ? undefined : recordingKey(session.videos[nextIndex]);
  const edges = recordingEdges(selectedSubtitle, autoSkipEdges && !showChatter);
  const seekAll = (time: number) => {
    seekElement(mainRef.current, time);
    if (subRef.current && (sync || useSecondaryAudio)) {
      seekElement(subRef.current, alignedTime(time, useSecondaryAudio ? offset : 0, subRef.current.duration));
    }
    if (audioRef.current) seekElement(audioRef.current, alignedTime(time, offset, audioRef.current.duration));
  };
  const manualSeek = (time: number) => {
    const target = alignedTime(time, 0, mainRef.current?.duration ?? Infinity);
    manualSeeks.current.set(active, Math.min(target, manualSeeks.current.get(active) ?? Infinity));
    if (prompt?.kind === "trailing" && edges.end !== undefined && target < edges.end) trailingHandled.current.delete(active);
    setPrompt(undefined);
    seekAll(target);
    setPlayback((previous) => ({ ...previous, time: target }));
  };
  const startPrompt = (kind: PlaybackPrompt["kind"], seconds?: number, position?: number) => {
    const now = Date.now();
    setClock(now);
    setPrompt({ key: active, kind, until: seconds === undefined ? undefined : now + seconds * 1000, position });
  };
  const checkEdges = (element: HTMLVideoElement) => {
    if (!visible || element.paused || element.seeking) return;
    const { start, end } = edges;
    if (start !== undefined && element.currentTime < start - 1 && !citationKeys.current.has(active)
      && !leadingHandled.current.has(active) && (manualSeeks.current.get(active) ?? Infinity) >= start + 1) {
      leadingHandled.current.add(active);
      seekAll(start);
      startPrompt("leading", 4, start);
      return;
    }
    if (end !== undefined && element.currentTime >= end
      && (!Number.isFinite(element.duration) || element.duration - end >= 5) && !trailingHandled.current.has(active)
      && !advanceSuppressed.current.has(active)) {
      trailingHandled.current.add(active);
      if (continuous && nextKey) startPrompt("trailing", 4);
      else startPrompt("tail");
    }
  };
  const waiting = visible && !error && (loading || (!!mainUrl && (buffering || seekTarget !== undefined)));
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = window.setTimeout(() => setSlow(true), 9000);
    return () => window.clearTimeout(timer);
  }, [waiting, active, retry, seekRequest]);
  const updatePlayback = (element: HTMLVideoElement) => {
    if (element.readyState >= 1 && Number.isFinite(element.currentTime)) onProgressTime?.(active, element.currentTime);
    if (element.readyState >= 2 && !element.seeking) {
      setBuffering(false);
      if (!pendingSeeks.current.has(element)) setSeekTarget(undefined);
    }
    const ranges = element.buffered;
    setPlayback({
      paused: element.paused, time: element.currentTime,
      duration: Number.isFinite(element.duration) ? element.duration : 0,
      buffered: Array.from({ length: ranges.length }, (_, index) => ({ start: ranges.start(index), end: ranges.end(index) })),
    });
    checkEdges(element);
  };
  useEffect(() => {
    if (mainRef.current) checkEdges(mainRef.current);
    // Existing playback may already be running when the subtitle boundaries arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edges.start, edges.end, mainUrl, visible]);

  const nextPrompt = prompt?.kind === "trailing" || prompt?.kind === "ended";
  const currentPrompt = visible && prompt?.key === active && (!nextPrompt || continuous && nextKey)
    && (prompt.kind === "ended" || (prompt.kind === "leading" ? edges.start !== undefined : edges.end !== undefined)) ? prompt : undefined;
  useEffect(() => {
    if (!currentPrompt) {
      if (prompt) setPrompt(undefined);
      return;
    }
    if (currentPrompt.until === undefined) return;
    const until = currentPrompt.until;
    const tick = window.setInterval(() => setClock(Date.now()), 200);
    const finish = window.setTimeout(() => {
      setPrompt(undefined);
      if (nextPrompt && nextKey) switchVideo(nextKey);
    }, Math.max(0, until - Date.now()));
    return () => { window.clearInterval(tick); window.clearTimeout(finish); };
  }, [currentPrompt, nextPrompt, nextKey, prompt, switchVideo]);

  const ended = (element: HTMLVideoElement) => {
    updatePlayback(element);
    if (visible && continuous && nextKey && !advanceSuppressed.current.has(active) && !nextPrompt) startPrompt("ended", 3);
  };
  const wake = useCallback(() => {
    setControlsAwake(true);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setControlsAwake(false), 2500);
  }, []);
  useEffect(() => () => {
    window.clearTimeout(idleTimer.current);
    window.clearTimeout(clickTimer.current);
    stopResize.current?.();
  }, [active]);
  useEffect(() => { if (fullscreen) wake(); }, [fullscreen, wake]);

  const togglePlay = () => {
    wake();
    const element = mainRef.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  };
  const changeVolume = (next: number) => {
    const level = Math.round(Math.max(0, Math.min(1, next)) * 100) / 100;
    if (level > 0) lastAudibleVolume.current = level;
    setVolume(level);
    setMuted(false);
  };
  const toggleMute = () => {
    if (volume === 0) changeVolume(lastAudibleVolume.current);
    else setMuted((previous) => !previous);
  };
  useEffect(() => {
    for (const element of [mainRef.current, subRef.current, audioRef.current]) {
      if (element) element.volume = volume;
    }
  }, [volume, mainUrl, secondaryUrl, audioUrl, mainRef, subRef, audioRef]);

  useEffect(() => {
    if (!visible) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
          || document.querySelector(".MuiModal-root:not([aria-hidden=true])")) return;
      if (event.target instanceof Element) {
        if (event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox], [role=slider], [role=menu], [role=separator], [role=tablist], [role=tree], [role=dialog]")) return;
        if ((compact || event.target.closest("aside, header")) && !stageRef.current?.contains(event.target)) return;
      }
      const pane = mainRef.current?.closest("[data-pane]");
      if (pane && !pane.hasAttribute("data-active-pane")) return;
      const shortcut = event.code === "Space" ? " " : event.key.toLowerCase();
      if (shortcut === " " && event.target instanceof Element && event.target.closest("button, a, summary, [role=button]")) return;
      const element = mainRef.current;
      if (!element) return;
      switch (shortcut) {
        case " ": case "k": togglePlay(); break;
        case "arrowleft": manualSeek(element.currentTime - 5); break;
        case "arrowright": manualSeek(element.currentTime + 5); break;
        case "arrowup": changeVolume(volume + 0.1); break;
        case "arrowdown": changeVolume(volume - 0.1); break;
        case "[": case "]": {
          const next = shortcut === "]" ? videoRates.find((speed) => speed > rateRef.current) : [...videoRates].reverse().find((speed) => speed < rateRef.current);
          if (next !== undefined) changeRate(next);
          break;
        }
        case "f": if (!event.repeat) void toggleFullscreen(); break;
        case "m": toggleMute(); break;
        case "c": setCaptions((previous) => !previous); break;
        default: return;
      }
      wake();
      event.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const pictureInPicture = async () => {
    const element = mainRef.current;
    if (!element) return;
    try {
      if (isVideoInPictureInPicture(element)) await exitVideoPictureInPicture(element);
      else await restoreVideoPictureInPicture(element);
    } catch (error) { setSourceNotice(videoErrorMessage(error)); }
  };
  useEffect(() => {
    if (!downloadNotice) return;
    const timer = window.setTimeout(() => setDownloadNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [downloadNotice]);
  useEffect(() => {
    if (!sourceNotice) return;
    const timer = window.setTimeout(() => setSourceNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [sourceNotice]);
  useEffect(() => {
    if (mainUrl && preferredSource && primarySource && preferredSource !== primarySource) {
      setSourceNotice(`当前机位已切换至${sourceLabels[primarySource]}播放`);
    }
  }, [mainUrl, preferredSource, primarySource]);

  const switchSource = (source: PlaybackSource) => {
    remember();
    setFailedUrls((urls) => urls.filter((url) => url !== sourcesFor(main)[source]));
    setError("");
    setSourceNotice("");
    setPreferredSource(source);
  };
  const mediaError = (index: number, url: string) => {
    remember();
    setFailedUrls((previous) => [...previous, url]);
    if (index !== main) return;
    setProxyError(undefined);
    if (availableFor(index).some((source) => sourcesFor(index)[source] !== url)) {
      setError("");
      setSourceNotice("当前播放源暂不可用，已尝试切换");
    } else {
      setError("视频加载失败，请重试或切换机位");
    }
  };
  const controlsShown = controlsAwake || playback.paused || !!panel;
  const markedEdges = selectedSubtitle?.source === "local" && !showChatter ? selectedSubtitle : undefined;
  const popupContainer = () => fullscreen ? stageRef.current : document.body;
  const timeLabel = (item: CanvasVideo) => item.courseBeginTime.split(/[ T]/)[1]?.slice(0, 5) || item.videoName;
  const topic = recordingTopic(video, topics);
  const quietSuggestion = main > 0 && !!fallbackUrl && quietUrl === mainUrl && chosenAudio < 0 && audioChoices[choiceKey] === undefined;
  const choice = (label: string, selected: boolean, action: () => void, centered = false) =>
    <Button key={label} size="small" color="inherit" aria-pressed={selected} onClick={action} sx={{
      justifyContent: centered ? "center" : "flex-start", minWidth: 0, px: 1, py: 0.4, borderRadius: "6px",
      fontSize: 12.5, fontWeight: selected ? 600 : 500, fontVariantNumeric: "tabular-nums", textTransform: "none",
      bgcolor: selected ? "primary.main" : "rgba(255,255,255,.08)",
      color: selected ? "#fff" : "rgba(255,255,255,.88)",
      "&:hover": { bgcolor: selected ? "primary.dark" : "rgba(255,255,255,.16)" },
    }}>{label}</Button>;
  const listChoice = (label: string, selected: boolean, action: () => void) =>
    <Button key={label} size="small" color="inherit" fullWidth aria-pressed={selected} onClick={action} sx={{
      justifyContent: "space-between", minWidth: 0, px: 1, py: 0.5, borderRadius: "6px", fontSize: 12.5,
      fontWeight: selected ? 600 : 400, textTransform: "none",
      bgcolor: selected ? "rgba(255,255,255,.14)" : "transparent",
      color: selected ? "#fff" : "rgba(255,255,255,.82)",
      "&:hover": { bgcolor: "rgba(255,255,255,.12)" },
    }}>
      <span>{label}</span>
      {selected && <CheckRoundedIcon sx={{ fontSize: 15, ml: 1 }} />}
    </Button>;
  const subtleAction = (label: string, action: () => void, disabled = false, title?: string) =>
    <Button size="small" color="inherit" disabled={disabled} title={title} onClick={action} sx={{
      minWidth: 0, px: 1, py: 0.35, borderRadius: "6px", fontSize: 12, textTransform: "none",
      bgcolor: "rgba(255,255,255,.1)", color: "rgba(255,255,255,.92)",
      "&:hover": { bgcolor: "rgba(255,255,255,.18)" },
      "&.Mui-disabled": { color: "rgba(255,255,255,.38)", bgcolor: "rgba(255,255,255,.05)" },
    }}>{label}</Button>;
  const panelDivider = <Divider sx={{ borderColor: "rgba(255,255,255,.1)", my: 0.25 }} />;
  const panelHeading = (label: string) => <Typography sx={{ fontSize: 11.5, fontWeight: 600, color: "rgba(255,255,255,.58)", letterSpacing: "0.02em" }}>{label}</Typography>;
  const darkSliderSx = { color: "#fff", py: 0.75, "& .MuiSlider-rail": { opacity: 0.24 }, "& .MuiSlider-thumb": { width: 12, height: 12 } };
  const toggle = (label: string, checked: boolean, change: (checked: boolean) => void) =>
    <FormControlLabel label={label} labelPlacement="start" sx={{
      m: 0, width: "100%", justifyContent: "space-between", gap: 1,
      "& .MuiFormControlLabel-label": { fontSize: 12.5, color: "rgba(255,255,255,.9)" },
    }} control={<Switch size="small" checked={checked}
      slotProps={{ input: { role: "switch" } }} onChange={(_, value) => change(value)} />} />;
  const startSecondaryResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const stageWidth = stageRef.current?.getBoundingClientRect().width ?? 0;
    const overlayWidth = overlayRef.current?.getBoundingClientRect().width ?? 0;
    if (stageWidth <= 0) return;
    const startX = event.clientX;
    const startWidth = overlayWidth > 0 ? overlayWidth : stageWidth * (size / 100);
    stopResize.current?.();
    const onMove = (move: PointerEvent) => {
      const next = Math.round(Math.max(12, Math.min(60, ((startWidth + (move.clientX - startX)) / stageWidth) * 100)));
      setSize(next);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (stopResize.current === cleanup) stopResize.current = undefined;
    };
    stopResize.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };
  const changeSecondary = (index: number) => { remember(); setSecondary(index); };
  const borrowAudio = (index: number) => { chooseAudio(index); setPanel(undefined); };
  const promptButton = (text: string, action: () => void) =>
    <Button size="small" color="inherit" onClick={action} sx={{ px: 0.75, py: 0, minWidth: 0 }}>{text}</Button>;
  const stopAdvance = () => { advanceSuppressed.current.add(active); setPrompt(undefined); };
  const autoAdvance = () => { if (nextKey) switchVideo(nextKey); };
  const labels: Record<PlayerPanel, string> = { speed: "倍速", camera: "机位与播放源", subtitle: "字幕", settings: "播放设置", chapters: "视频分段" };
  const subtitleAvailability = recordingMaterialAvailability(video, "subtitle");
  const subtitleStatus = subtitleLoading ? "正在读取字幕" : subtitleError ? "字幕读取失败"
    : subtitleAvailability === "legacy" ? "旧版课堂视频来源不提供字幕"
    : subtitleAvailability === "pending" ? videoMaterialMessages.subtitlePending
    : "暂无播放字幕";
  const hideNativeCaptions = (track: HTMLTrackElement | null) => {
    if (track?.track) track.track.mode = "hidden";
  };
  const supportsProofread = !!subtitleSrt && !subtitleVersions.some(track => track.source === "canvasAi");
  const activeProofread = proofreading?.key === active ? proofreading : undefined;
  const proofreadBatch = activeProofread?.running && activeProofread.message.match(/(\d+\/\d+)\s*批/)?.[1];
  const alerts = <>
    {error && (proxyError
      ? <PlaybackProxyAlert error={proxyError} onRetry={() => setRetry((value) => value + 1)} />
      : <Alert severity="error" action={<Button onClick={() => setRetry((value) => value + 1)}>重试</Button>}>{error}</Alert>)}
  </>;
  const popoverContent: Record<PlayerPanel, ReactNode> = {
    chapters: chapters.map((chapter) => {
      const current = chapterAt(chapters, playback.time) === chapter;
      return <Button key={`${chapter.startSec}:${chapter.endSec}`} color="inherit" aria-current={current || undefined}
        onClick={() => { manualSeek(chapter.startSec); setPanel(undefined); wake(); }}
        sx={{ justifyContent: "flex-start", textAlign: "left", bgcolor: current ? "rgba(255,255,255,.16)" : undefined }}>
        <Stack minWidth={0}>
          <Typography variant="caption" color="inherit" sx={{ opacity: 0.75 }}>{playbackTime(chapter.startSec)}–{playbackTime(chapter.endSec)}</Typography>
          <Typography variant="body2" fontWeight={600}>{chapter.title}</Typography>
          {chapter.overview && <Typography variant="caption" sx={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", opacity: 0.75 }}>{chapter.overview}</Typography>}
        </Stack>
      </Button>;
    }),
    speed: <>
      {panelHeading("倍速")}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 0.5 }}>
        {[...new Set([...videoRates, rate])].sort((a, b) => a - b).map((speed) =>
          choice(`${Number.isInteger(speed) ? speed.toFixed(1) : speed}x`, rate === speed, () => { changeRate(speed); setPanel(undefined); }, true))}
      </Box>
    </>,
    camera: <>
      {panelHeading("主机位")}
      <Stack direction="row" flexWrap="wrap" gap={0.5}>{cameraIndices.map((index) =>
        choice(cameraLabel(index), main === index, () => { if (main !== index) changeMain(index); }))}</Stack>
      {cameraIndices.length > 1 && <>
        {panelDivider}
        {panelHeading("副屏")}
        <Stack direction="row" flexWrap="wrap" gap={0.5}>
          {choice("关闭副屏", secondary < 0, () => changeSecondary(-1))}
          {cameraIndices.filter((index) => main !== index).map((index) =>
            choice("副屏" + cameraLabel(index), secondary === index, () => changeSecondary(index)))}
        </Stack>
        {secondary >= 0 && subtleAction("交换主副屏", () => changeMain(secondary))}
      </>}
      {availableFor(main, true).length > 1 && <>
        {panelDivider}
        {panelHeading("播放源")}
        <Stack direction="row" flexWrap="wrap" gap={0.5}>{availableFor(main, true).map((source) =>
          choice(sourceLabels[source], primarySource === source, () => switchSource(source)))}</Stack>
      </>}
      {(audioUrl || quietSuggestion || (!audioUrl && main > 0 && fallbackUrl)) && panelDivider}
      {audioUrl && <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={0.5}>
        <Typography sx={{ fontSize: 12, color: "rgba(255,255,255,.72)" }}>已借用{cameraLabel(chosenAudio)} 声音</Typography>
        {subtleAction("恢复当前机位原声", () => borrowAudio(-1))}
      </Stack>}
      {quietSuggestion && subtleAction("检测到无声 · 借用机位 1 声音", () => borrowAudio(0))}
      {!quietSuggestion && !audioUrl && main > 0 && fallbackUrl &&
        subtleAction("借用机位 1 声音", () => borrowAudio(0))}
    </>,
    subtitle: <>
      {toggle("显示字幕", captions, setCaptions)}
      {subtitleVersions.length > 0 && <>
        {panelDivider}
        <Stack spacing={0.25}>
          {subtitleVersions.map((track) => listChoice(subtitleLabels[track.source], track.source === subtitleSource, () => chooseSubtitle(track.source)))}
        </Stack>
      </>}
      {!!selectedSubtitle?.chatterCount && <>
        {panelDivider}
        {toggle("显示课前课后字幕", showChatter, (checked) => {
          setShowChatter(checked);
          setSubtitleSrt(checked ? selectedSubtitle.fullSrt : selectedSubtitle.srt);
        })}
      </>}
      {!subtitleSrt && <Typography sx={{ fontSize: 12, color: "rgba(255,255,255,.58)" }}>
        {subtitleStatus}
      </Typography>}
      {supportsProofread && <>
        {panelDivider}
        {activeProofread?.running ? subtleAction("取消精校", () => {
          const requestId = proofreadRequest.current;
          if (requestId) void invoke("stop_canvas_agent", { requestId }).catch(() => {
            if (mounted.current && proofreadRequest.current === requestId) {
              setProofreading({ key: active, running: true, message: "未能取消精校，请重试" });
            }
          });
        }) : subtleAction(
            subtitleVersions.some((track) => track.source === "local") ? "重新精校字幕" : "AI 精校字幕",
            () => void proofread(), loading || !!proofreading?.running,
            "按需查阅本节幻灯片和本课讲义，精校后可切回原字幕。重新精校将再次调用模型。",
        )}
      </>}
    </>,
    settings: <>
      {cameraIndices.length > 1 && <>
        {panelHeading("伴音来源")}
        <Stack direction="row" flexWrap="wrap" gap={0.5}>
          {choice("当前机位原声", !audioUrl, () => chooseAudio(-1))}
          {cameraIndices.filter((index) => index !== main).map((index) =>
            choice("借用" + cameraLabel(index) + " 声音", !!audioUrl && chosenAudio === index, () => chooseAudio(index)))}
        </Stack>
      </>}
      {audioUrl && <>
        {toggle("保留当前机位原声（混音）", mix, setMix)}
        <Stack spacing={0.25}>
          <Typography sx={{ fontSize: 12, fontVariantNumeric: "tabular-nums", color: "rgba(255,255,255,.82)" }}>
            伴音偏移 {offset > 0 ? "+" : ""}{offset.toFixed(2)} 秒
          </Typography>
          <Box sx={{ px: "6px" }}>
            <Slider size="small" aria-label="伴音偏移" value={offset} min={-5} max={5} step={0.05} sx={darkSliderSx} onChange={(_, value) => changeOffset(value as number)} />
          </Box>
          <Stack direction="row" gap={0.5} flexWrap="wrap">
            {subtleAction("-0.5 秒", () => changeOffset(offset - 0.5))}
            {subtleAction("+0.5 秒", () => changeOffset(offset + 0.5))}
            {subtleAction("重置为 0", () => changeOffset(0))}
          </Stack>
        </Stack>
      </>}
      {cameraIndices.length > 1 && panelDivider}
      {panelHeading("播放衔接")}
      {toggle("自动跳过课前课后片段", autoSkipEdges, (checked) => {
        localStorage.setItem("video-auto-skip-edges", String(checked));
        setAutoSkipEdges(checked);
      })}
      {toggle("连续播放下一节", continuous, setContinuous)}
      {secondary >= 0 && <>
        {panelDivider}
        {panelHeading("副屏")}
        {toggle("双屏同步", sync, setSync)}
        <Stack spacing={0.25}>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <Typography sx={{ fontSize: 12, color: "rgba(255,255,255,.72)" }}>副屏大小</Typography>
            <Typography sx={{ fontSize: 12, fontVariantNumeric: "tabular-nums", color: "#fff" }}>{size}%</Typography>
          </Stack>
          <Box sx={{ px: "6px" }}>
            <Slider size="small" aria-label="副屏大小" value={size} min={0} max={60} sx={darkSliderSx} onChange={(_, value) => setSize(value as number)} />
          </Box>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <Typography sx={{ fontSize: 12, color: "rgba(255,255,255,.72)" }}>副屏透明度</Typography>
            <Typography sx={{ fontSize: 12, fontVariantNumeric: "tabular-nums", color: "#fff" }}>{Math.round(opacity * 100)}%</Typography>
          </Stack>
          <Box sx={{ px: "6px" }}>
            <Slider size="small" aria-label="副屏透明度" value={opacity} min={0.1} max={1} step={0.05} sx={darkSliderSx} onChange={(_, value) => setOpacity(value as number)} />
          </Box>
        </Stack>
      </>}
    </>,
  };

  return <Card sx={{ ...surfaceCardSx, minWidth: 0, p: 1 }}>
    <Stack spacing={0.75}>
      {!fullscreen && alerts}
      <Box ref={stageRef} data-player-stage="" aria-label="录像播放画面" onPointerMove={wake} onPointerDown={wake} onKeyDown={wake} sx={{
        bgcolor: "#000", aspectRatio: "16/9", position: "relative", overflow: "hidden", borderRadius: "8px", containerType: "inline-size",
        cursor: controlsShown ? undefined : "none", "&:fullscreen": { width: "100%", height: "100%", borderRadius: 0 },
      }}>
        {waiting && <Stack role="status" direction="row" alignItems="center" spacing={1} sx={{
          position: "absolute", zIndex: 3, top: "45%", left: "50%", transform: "translate(-50%, -50%)",
          px: 1.5, py: .9, bgcolor: "rgba(0,0,0,.72)", color: "white", borderRadius: 2, whiteSpace: "nowrap", pointerEvents: "none",
        }}>
          <CircularProgress size={16} color="inherit" />
          <Typography variant="body2">{loading ? "正在获取播放地址" : seekTarget !== undefined ? "正在定位" : "正在缓冲录像"}
            {seekTarget !== undefined && " · " + playbackTime(seekTarget)}</Typography>
          {slow && <Button size="small" color="inherit" sx={{ pointerEvents: "auto" }} onClick={() => {
            seek.current = seekTarget ?? mainRef.current?.currentTime ?? 0;
            playbackStates.current.clear();
            setRetry(value => value + 1);
          }}>重试</Button>}
        </Stack>}
        {mainUrl && <video key={`${active}:${main}:${mainUrl}:${probeSilence}`} ref={attachMain} src={mainUrl}
          crossOrigin={mainUrl.startsWith("http://localhost:") ? "anonymous" : undefined} playsInline autoPlay={!compact && visible} preload="auto"
          onLoadStart={() => setBuffering(true)}
          onWaiting={() => setBuffering(true)}
          onPlaying={event => updatePlayback(event.currentTarget)}
          onLoadedData={event => { applyPendingSeek(event.currentTarget); updatePlayback(event.currentTarget); }}
          onLoadedMetadata={(event) => { setError(""); setProxyError(undefined); restore(mainRef.current, main); updatePlayback(event.currentTarget); }}
          onCanPlay={(event) => { applyPendingSeek(event.currentTarget); updatePlayback(event.currentTarget); }}
          onProgress={(event) => { applyPendingSeek(event.currentTarget); updatePlayback(event.currentTarget); }}
          onSeeked={(event) => { applyPendingSeek(event.currentTarget, false); updatePlayback(event.currentTarget); }}
          onTimeUpdate={(event) => updatePlayback(event.currentTarget)}
          onPlay={(event) => { wake(); updatePlayback(event.currentTarget); }}
          onPause={(event) => updatePlayback(event.currentTarget)}
          onClick={(event) => {
            wake();
            if (event.detail > 1) return;
            window.clearTimeout(clickTimer.current);
            clickTimer.current = window.setTimeout(togglePlay, 230);
          }}
          onDoubleClick={() => { window.clearTimeout(clickTimer.current); void toggleFullscreen(); }}
          muted={muted || !!audioUrl && !mix} onRateChange={(event) => changeRate(event.currentTarget.playbackRate)}
          onEnded={(event) => ended(event.currentTarget)} onError={() => mediaError(main, mainUrl)}
          style={{ width: "100%", height: "100%", display: "block", objectFit: "contain" }}>
          {subtitle && <track ref={hideNativeCaptions} key={subtitle} kind="subtitles" label="中文字幕" srcLang="zh" src={subtitle} default
            onLoad={(event) => hideNativeCaptions(event.currentTarget)} />}
        </video>}
        {secondary >= 0 && secondaryUrl && <Draggable nodeRef={overlayRef} bounds="parent" cancel="button, .pip-resize-handle">
          <Box ref={overlayRef} sx={{
            position: "absolute", top: 12, left: 12, width: `${size}%`, opacity, visibility: size === 0 ? "hidden" : "visible",
            cursor: controlsShown ? "move" : "none", borderRadius: "6px", overflow: "hidden",
            boxShadow: "0 2px 12px rgba(0,0,0,.55)", border: "1px solid rgba(255,255,255,.22)",
            "&:hover .camera-controls, &:focus-within .camera-controls": { opacity: 1 },
          }}>
            <video key={`${active}:${secondary}:${secondaryUrl}`} ref={attachSub} src={secondaryUrl} playsInline
              crossOrigin={secondaryUrl.startsWith("http://localhost:") ? "anonymous" : undefined}
              onLoadedMetadata={() => restore(subRef.current, secondary)}
              onCanPlay={(event) => applyPendingSeek(event.currentTarget)}
              onProgress={(event) => applyPendingSeek(event.currentTarget)}
              onSeeked={(event) => applyPendingSeek(event.currentTarget, false)}
              muted={muted || !useSecondaryAudio} onError={() => mediaError(secondary, secondaryUrl)} style={{ width: "100%", display: "block" }} />
            <Stack className="camera-controls" direction="row" alignItems="center" sx={{
              position: "absolute", inset: "0 0 auto", color: "white", px: 0.5, opacity: 0,
              transition: "opacity 180ms", background: "linear-gradient(rgba(0,0,0,.85), transparent)",
            }}>
              <Typography variant="caption" noWrap sx={{ mr: "auto" }}>{cameraLabel(secondary)}</Typography>
              <PlayerIcon label="交换主副屏" onClick={() => changeMain(secondary)}><SwapHorizRoundedIcon /></PlayerIcon>
              <PlayerIcon label="关闭副屏" onClick={() => changeSecondary(-1)}><CloseRoundedIcon /></PlayerIcon>
            </Stack>
            <Box className="pip-resize-handle" role="separator" aria-label="调整副屏大小" title="拖动调整副屏大小"
              onPointerDown={startSecondaryResize} sx={{
                position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", touchAction: "none",
                "&::after": {
                  content: '""', position: "absolute", right: 3, bottom: 3, width: 7, height: 7,
                  borderRight: "2px solid rgba(255,255,255,.78)", borderBottom: "2px solid rgba(255,255,255,.78)",
                  borderBottomRightRadius: "1px",
                },
              }} />
          </Box>
        </Draggable>}
        {audioUrl && !useSecondaryAudio && <video key={audioUrl} ref={attachAudio} src={audioUrl} preload="auto" hidden muted={muted}
          onLoadedMetadata={(event) => { event.currentTarget.playbackRate = rateRef.current; }}
          onError={() => mediaError(chosenAudio, audioUrl)} />}
        {cueText && <Box aria-label="中文字幕" sx={{
          position: "absolute", bottom: 62, left: 0, right: 0, px: 2, textAlign: "center", pointerEvents: "none",
          "@container (width < 480px)": { bottom: 84 },
        }}><Typography component="span" sx={{
          whiteSpace: "pre-wrap", boxDecorationBreak: "clone", px: 0.75, py: 0.3, borderRadius: "4px",
          bgcolor: "rgba(0,0,0,.82)", color: "white", fontSize: "clamp(12px, 2.8cqi, 26px)", lineHeight: 1.5,
        }}>{cueText}</Typography></Box>}
        <Stack sx={{ position: "absolute", top: 8, right: 8, left: 8, pointerEvents: "none", alignItems: "flex-end" }} spacing={0.5}>
          {fullscreen && <Stack spacing={0.5} sx={{ pointerEvents: "auto" }}>{alerts}</Stack>}
          {sourceNotice && <PlayerPill onDismiss={() => setSourceNotice("")}>{sourceNotice}</PlayerPill>}
          {downloadNotice && <PlayerPill onDismiss={() => setDownloadNotice("")}>{downloadNotice}</PlayerPill>}
          {activeProofread && !activeProofread.running &&
            <PlayerPill onDismiss={() => setProofreading(undefined)}>{activeProofread.message}</PlayerPill>}
        </Stack>
        {currentPrompt && <Box sx={{
          position: "absolute", bottom: cueText ? 112 : 61, right: 8, left: 8, display: "flex", justifyContent: "flex-end", pointerEvents: "none",
          "@container (width < 480px)": { bottom: cueText ? 110 : 83 },
        }}>
          {currentPrompt.kind === "leading" ? <PlayerPill action={promptButton("回到开头", () => manualSeek(0))}>
            已跳过课前非授课片段（00:00–{playbackTime(currentPrompt.position ?? 0)}）
          </PlayerPill> : currentPrompt.kind === "tail" ? <PlayerPill action={promptButton("知道了", () => setPrompt(undefined))}>
            本节授课已结束（剩余为课后录像）
          </PlayerPill> : <PlayerPill action={<>
            {promptButton("立即播放", autoAdvance)}{promptButton("留在本节", stopAdvance)}
          </>}>
            {currentPrompt.kind === "trailing" ? "本节授课已结束" : "本节播放结束"} · {Math.max(1, Math.ceil(((currentPrompt.until ?? clock) - clock) / 1000))} 秒后播放第 {nextIndex + 1} 节
          </PlayerPill>}
        </Box>}
        {mainUrl && <VideoPlayerControls key={active} {...playback} chapters={chapters} shown={controlsShown} muted={muted || volume === 0} volume={volume}
          start={markedEdges?.hasLeadingExcluded && markedEdges.contentStartMs !== undefined ? markedEdges.contentStartMs / 1000 : undefined}
          end={markedEdges?.hasTrailingExcluded && markedEdges.contentEndMs !== undefined ? markedEdges.contentEndMs / 1000 : undefined}
          next={nextKey ? autoAdvance : undefined} rate={rate} camera={`${cameraLabel(main)}${secondary >= 0 ? " · 双屏" : ""}`}
          captions={captions} pictureInPicture={supportsVideoPictureInPicture(mainRef.current)
            ? () => void pictureInPicture() : undefined}
          fullscreen={fullscreen} toggleFullscreen={() => void toggleFullscreen()} togglePlay={togglePlay} toggleMute={toggleMute}
          changeVolume={changeVolume} seek={manualSeek} openPanel={(key, anchor) => setPanel({ key, anchor })} panel={panel?.key} wake={wake} />}
        <Popover open={visible && !!panel} anchorEl={panel?.anchor} onClose={() => { setPanel(undefined); wake(); }}
          container={popupContainer} disableScrollLock anchorOrigin={{ vertical: "top", horizontal: "right" }}
          transformOrigin={{ vertical: "bottom", horizontal: "right" }}
          slotProps={{
            paper: {
              role: "dialog",
              "aria-labelledby": panelId,
              sx: {
                mt: "-8px",
                overflow: "hidden",
                width: panel?.key === "chapters" ? 340 : panel?.key === "speed" ? 216 : panel?.key === "settings" ? 280 : 256,
                maxWidth: "calc(100% - 16px)",
                bgcolor: "rgba(20, 22, 26, 0.94)",
                backdropFilter: "blur(14px)",
                color: "#f3f4f6",
                border: "1px solid rgba(255,255,255,.14)",
                borderRadius: "10px",
                boxShadow: "0 10px 30px rgba(0,0,0,.45)",
              },
            },
          }}>
          {panel && <>
            <Box id={panelId} sx={{ position: "absolute", top: 0, left: 0, width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>{labels[panel.key]}</Box>
            <Box sx={{ maxHeight: "min(75vh, 480px)", overflowY: "auto", overflowX: "hidden", scrollbarWidth: "thin" }}>
              <Stack sx={{ gap: "7px", p: "10px" }}>
                {popoverContent[panel.key]}
              </Stack>
            </Box>
          </>}
        </Popover>
      </Box>
      <Stack direction="row" alignItems="center" gap={0.75} flexWrap="wrap" sx={{ px: 0.25 }}>
        <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap" sx={{ minWidth: 0, flex: "1 1 200px" }}>
          {(!compact || session.videos.length > 1) && <Stack direction="row" gap={0.5} aria-label="播放列表"
            sx={{ overflowX: "auto", minWidth: 0, maxWidth: "100%" }}>
            {session.videos.map((item, index) => <Button key={recordingKey(item)} size="small" variant={recordingKey(item) === active ? "contained" : "outlined"}
              aria-current={recordingKey(item) === active || undefined} disabled={!playable(item)} onClick={() => switchVideo(recordingKey(item))}
              sx={{ whiteSpace: "nowrap", flexShrink: 0, borderRadius: "6px", py: 0.2, px: 1, minHeight: 26 }}>第 {index + 1} 节 · {timeLabel(item)}</Button>)}
          </Stack>}
          {topic && <Typography variant="caption" noWrap title={topic} sx={{ minWidth: 0, color: "text.secondary" }}>{topic}</Typography>}
          {primarySource && primarySource !== "online" && <Chip size="small" label={sourceLabels[primarySource]} sx={{ height: 22 }} />}
          {audioUrl && <Typography variant="caption" color="text.secondary" noWrap>已借用{cameraLabel(chosenAudio)} 声音</Typography>}
          {quietSuggestion && <Button size="small" onClick={() => chooseAudio(0)}>检测到无声 · 借用机位 1 声音</Button>}
        </Stack>
        <Stack direction="row" alignItems="center" gap={0.25} flexWrap="wrap" sx={{ ml: "auto" }}>
          {onAsk && <Button size="small" startIcon={<ChatBubbleOutlineRoundedIcon />} onClick={() => askAtCurrentTime()}
            disabled={loading || !mainUrl || !!error} title="引用当前位置并提问" aria-label="问 Agents">提问</Button>}
          {onSummarize && <Button size="small" startIcon={<AutoAwesomeRoundedIcon />} disabled={!canSummarizeRecording(video)} title="总结当前小节" aria-label="总结当前小节" onClick={() => onSummarize(video)}>总结</Button>}
          <Stack direction="row" alignItems="center">
          {(proofreadId || supportsProofread) && <Button size="small"
            startIcon={activeProofread?.running ? <CircularProgress size={14} color="inherit" /> : <SubtitlesOutlinedIcon />}
            disabled={!proofreadId && (loading || !!proofreading?.running)}
            title={activeProofread?.running ? activeProofread.message : proofreadId ? "查看精校过程或继续提问" : "用本课资料精校当前小节字幕"}
            onClick={proofreadId ? openProofread : () => void proofread()}>
            {activeProofread?.running ? proofreadBatch ? "精校 " + proofreadBatch : "精校中" : proofreadId ? "精校记录" : "精校"}
          </Button>}
          {supportsProofread && onOpenProofread && recordingReference?.(video)?.kind === "video" && <>
            <IconButton size="small" aria-label="选择字幕精校 Agent" title="选择字幕精校 Agent"
              disabled={loading || !!proofreading?.running} color="primary" sx={{ p: 0 }}
              onClick={event => setProofreadMenu(event.currentTarget)}><ArrowDropDownRoundedIcon fontSize="small" /></IconButton>
            <Menu anchorEl={proofreadMenu} open={!!proofreadMenu} container={popupContainer} onClose={() => setProofreadMenu(null)}>
              <MenuItem dense sx={{ gap: 1 }} onClick={() => { setProofreadMenu(null); void proofread(); }}>
                <AgentProviderIcon provider="canvas" size={16} /> Canvas Agent
              </MenuItem>
              <Divider />
              <Typography variant="caption" color="text.secondary" sx={{ px: 2 }}>
                {providers?.length ? "外部 Agent · 确认后更新本地字幕" : providers ? "未检测到已启用的外部 Agent" : "正在检查可用 Agent…"}
              </Typography>
              {providers?.map(provider => <MenuItem key={provider} dense sx={{ gap: 1 }} onClick={() => void proofreadExternally(provider)}>
                <AgentProviderIcon provider={provider} size={16} /> {EXTERNAL_AGENT_NAMES[provider]}
              </MenuItem>)}
            </Menu></>}
          </Stack>
          {tracks[main] && <Button size="small" startIcon={<DownloadIcon size={16} />}
            onClick={() => setDownload({ video, track: tracks[main], index: main })} title="下载当前小节" aria-label="下载当前小节">下载</Button>}
          {primarySource === "cloud" && cloudFile && <Button size="small" onClick={() => {
            void openVideoCloudFile(cloudFile.path).catch((error) => setSourceNotice(`打开云盘文件失败：${videoErrorMessage(error)}`));
          }}>在浏览器打开云盘视频</Button>}
          <IconButton size="small" aria-label="关闭播放" title="关闭播放" onClick={onClose}><CloseRoundedIcon fontSize="small" /></IconButton>
        </Stack>
      </Stack>
    </Stack>
    <Dialog open={visible && !!download} container={popupContainer} onClose={() => setDownload(undefined)}
      fullWidth maxWidth="xs" aria-labelledby={downloadTitleId}>
      <DialogTitle id={downloadTitleId}>下载当前小节</DialogTitle>
      {download && <>
        <DialogContent>{download.video.videoName} · 机位 {download.index + 1}</DialogContent>
        <DialogActions>
          {onDownload && <Button sx={{ mr: "auto" }} onClick={() => {
            setDownload(undefined);
            onDownload(download.video, download.index + 1);
          }}>更多下载选项</Button>}
          <Button onClick={() => setDownload(undefined)}>取消</Button>
          <Button variant="contained" onClick={() => {
            enqueueVideoTrack(download.video, download.track, download.index, course);
            setDownloadNotice(`机位 ${download.index + 1} 已加入下载任务`);
            setDownload(undefined);
          }}>确认下载</Button>
        </DialogActions>
      </>}
    </Dialog>
  </Card>;
}
