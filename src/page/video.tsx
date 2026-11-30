import WorkspaceSelect from "../components/workspace_select";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Link as RouterLink } from "react-router-dom";
import { Alert, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, LinearProgress, Menu, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography } from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import { WorkspaceHero } from "../components/workspace_hero";
import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import { alpha } from "@mui/material/styles";
import BasicLayout from "../components/layout";
import CanvasAgentDock, { CanvasAgentReferenceButton } from "../components/canvas_agent_dock";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import CourseSelect from "../components/course_select";
import { VideoLibraryTaskQueue } from "../components/video_library_tasks";
import VideoAggregator from "../components/video_aggregator";
import VideoLibraryPlayer from "../components/video_library_player";
import VideoLivePanel from "../components/video_live_panel";
import VideoLearningWorkspace from "../components/video_learning_workspace";
import VideoSummaryScope from "../components/video_summary_scope";
import { useCourses, useConfigSelector } from "../lib/hooks";
import { useAISession } from "../lib/ai_session_store";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { useAppMessage } from "../lib/message";
import { compareVideoCourses, loadVideoCourse, mergeVideoCourses, videoCourseKey } from "../lib/video_courses";
import { canSummarizeRecording, groupVideoSessions, groupSessionsByDate, recordingKey, recordingTime, recordingTrackLabel, selectedSessionScopes, toggleRecordings, type VideoExportOptions, type VideoSession } from "../lib/video_library";
import { enqueueVideoExports, resolveRecording, saveRecordingMaterial } from "../lib/video_library_tasks";
import { readSummaryCache, summaryAccount, summaryCacheKey, summaryCourseKey, PPT_CLEANUP_POLICY, type VideoSummaryCache } from "../lib/video_summary_cache";
import type { AccountInfo, CanvasVideo, Course } from "../lib/model";
import { clearVideoSummaryMaterials } from "../lib/video_summary_task";
import { videoSummaryModelIdentity, videoSummaryOptions } from "../lib/video_summary_config";
import { surfaceCardSx } from "../lib/styles";
import { subscribeAppData } from "../lib/app_data";
import { inspectSummaryScope, type SummaryPreflight } from "../lib/video_summary_preflight";
import { readVideoTopics, recordingTopic, validVideoTopic } from "../lib/video_topics";
import { downloadCourseContext, downloadDirectory, type DownloadCourse } from "../lib/downloads";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { useReferencedLesson, useReferencedVideo } from "../lib/agent_reference_resources";
import { courseScopeKey, parseLessonRecordings, positiveReferenceId, type AgentReference, type VideoReferenceTarget } from "../lib/agent_references";
import { videoSummaryFallbackTitle } from "../lib/agent_summaries";

const isPlayable = (video: CanvasVideo) => video.playable || !!video.alternatives?.some((v) => v.playable);
const hasSubtitleSource = (video: CanvasVideo) => [video, ...(video.alternatives ?? [])].some((v) => v.source !== "legacy");
function withTimeout<T>(promise: Promise<T>, timeout = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时，请刷新重试")), timeout);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

export default function VideoPage({ active = true }: { active?: boolean }) {
  const agentDock = useCanvasAgentDock(active);
  const hideAgentDock = agentDock.hide;
  const { conversations, runningIds } = useAISession(canvasAgentSession);
  const { params, locationKey, pathname } = useReferenceLocation();
  const linkedRecording = active && pathname === "/video" ? params.get("recording") ?? undefined : undefined;
  const lessonParameter = active && pathname === "/video" ? params.get("lesson") : null;
  const linkedLesson = useMemo(() => parseLessonRecordings(lessonParameter), [lessonParameter]);
  const linkedCanvasId = positiveReferenceId(params.get("courseId"));
  const linkedSpaceId = positiveReferenceId(params.get("teachingClassId"));
  const linkedCourseKey = videoCourseKey(linkedCanvasId, linkedSpaceId);
  const linkedMilliseconds = positiveReferenceId(params.get("timeMs")) ?? 0;
  const linkedVideo = useReferencedVideo(linkedCanvasId ? "canvas" : "videoSpace", linkedCanvasId ?? linkedSpaceId, linkedLesson ? undefined : linkedRecording);
  const linkedLessonResult = useReferencedLesson(linkedLesson);
  const linkedTitle = linkedLesson ? params.get("lessonTitle") : null;
  const openedReference = useRef<string>();
  const canvas = useCourses();
  const modernWorkspace = useConfigSelector((state) => state.config.data?.video_workspace_v2 === true);
  const centerOnly = useConfigSelector((state) => state.config.data?.experimental_task_center_only === true);
  const pptCleanupEnabled = useConfigSelector((state) => state.config.data?.experimental_ppt_cleanup === true);
  const generateTopics = useConfigSelector((state) => state.config.data?.experimental_video_topics === true);
  const [refresh, setRefresh] = useState(0);
  const [account, setAccount] = useState<string>();
  const [topicState, setTopicState] = useState<{ owner?: string; values: Record<string, string> }>({ values: {} });
  const [topicError, setTopicError] = useState("");
  const topics = useMemo(() => topicState.owner === account ? topicState.values : {}, [topicState, account]);
  const updateTopic = useCallback((key: string, topic: string) => {
    if (account && validVideoTopic(topic)) setTopicState((previous) => ({ owner: account, values: { ...(previous.owner === account ? previous.values : {}), [key]: topic } }));
  }, [account]);
  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const values = await readVideoTopics(account);
        if (!cancelled && current === revision) { setTopicState({ owner: account, values }); setTopicError(""); }
      } catch { if (!cancelled && current === revision) setTopicError("课程主题读取失败，可刷新重试"); }
    };
    void load();
    const unsubscribe = subscribeAppData((change) => {
      if (change.account === account && (!change.collection || change.collection === "video-recording-topics")) void load();
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [account, refresh]);
  const aiConfig = useConfigSelector((state) => state.config.data);
  const summaryOptions = videoSummaryOptions(aiConfig ?? undefined);
  const modelProfile = useSyncExternalStore(canvasAgentSession.subscribe, canvasAgentSession.preferredCanvasModelProfile);
  const loadingAgentPreferences = useSyncExternalStore(canvasAgentSession.subscribe, () => canvasAgentSession.getSnapshot().historyLoading);
  const modelIdentity = videoSummaryModelIdentity(aiConfig, modelProfile);
  const [cachedSummaries, setCachedSummaries] = useState<VideoSummaryCache[]>([]);
  const [historyError, setHistoryError] = useState("");
  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const entries = await readSummaryCache(account);
        if (!cancelled && current === revision) { setCachedSummaries(entries); setHistoryError(""); }
      } catch (error) {
        if (!cancelled && current === revision) { setCachedSummaries([]); setHistoryError(`读取视频总结历史失败：${error}`); }
      }
    };
    void load();
    const unsubscribe = subscribeAppData((change) => {
      if (change.account === account && (!change.collection || change.collection === "video-summaries")) void load();
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [account]);
  const [cacheListOpen, setCacheListOpen] = useState(false);
  const [playerMini, setPlayerMini] = useState(false);
  const [activeRecordingKey, setActiveRecordingKey] = useState<string>();
  const [playback, setPlayback] = useState<"live" | "recording">("recording");
  const workspaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => { let cancelled = false; void invoke<AccountInfo>("read_account_info").then((info) => { if (!cancelled) setAccount(info.current_account); }).catch(() => {}); return () => { cancelled = true; }; }, [refresh]);
  const [space, setSpace] = useState<Course[]>([]);
  const courses = useMemo(() => mergeVideoCourses(canvas.data, space), [canvas.data, space]);
  const [courseKey, setCourseKey] = useState<string>();
  const selectedCourse = courseKey ? courses.find((course) => videoCourseKey(course.canvasId, course.teachingClassId) === courseKey
    || videoCourseKey(undefined, course.teachingClassId) === courseKey) : undefined;
  const courseId = selectedCourse?.id;
  const cacheNamespace = account && selectedCourse ? `${JSON.stringify([account, selectedCourse.canvasId, selectedCourse.teachingClassId, selectedCourse.name, selectedCourse.term.name, modelIdentity])}:${PPT_CLEANUP_POLICY}=${Number(pptCleanupEnabled)}` : "";
  const canvasCourseKey = videoCourseKey(selectedCourse?.canvasId);
  const spaceCourseKey = videoCourseKey(undefined, selectedCourse?.teachingClassId);
  const isCurrentCourseSummary = useCallback((namespace: string) => {
    const key = summaryCourseKey(namespace);
    return !!account && summaryAccount(namespace) === account && !!key && (key === canvasCourseKey || key === spaceCourseKey);
  }, [account, canvasCourseKey, spaceCourseKey]);
  const courseSummaries = useMemo(() => cachedSummaries.filter((entry) => isCurrentCourseSummary(entry.namespace)), [cachedSummaries, isCurrentCourseSummary]);
  const latestSummary = conversations.find((chat) => chat.videoSummaryNamespace && isCurrentCourseSummary(chat.videoSummaryNamespace));
  const [login, setLogin] = useState<"checking" | "ready" | "required">("checking");
  const [courseLoading, setCourseLoading] = useState(false);
  const [courseError, setCourseError] = useState("");
  const [videos, setVideos] = useState<CanvasVideo[]>([]);
  const recordingRequests = useRef<{ courseId: number; refresh: number; requests: Map<string, Promise<CanvasVideo[]>> }>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [expanded, setExpanded] = useState(new Map<string, boolean>());
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [toolsAnchor, setToolsAnchor] = useState<HTMLElement | null>(null);
  const [aggregator, setAggregator] = useState(false);
  const [downloadScopes, setDownloadScopes] = useState<VideoSession[]>();
  const [downloadCourse, setDownloadCourse] = useState<DownloadCourse>();
  const [exporting, setExporting] = useState(false);
  const [exportOptions, setExportOptions] = useState<VideoExportOptions>({ video: true, ppt: false, subtitle: false, pptPerSession: true, tracks: "all" });
  const [trackAvailability, setTrackAvailability] = useState<{ count: number; failed: number }>();
  const [trackRetry, setTrackRetry] = useState(0);
  const trackScopes = exportOptions.video ? downloadScopes : undefined;
  useEffect(() => {
    setTrackAvailability(undefined);
    if (!trackScopes) return;
    let cancelled = false;
    const recordings = trackScopes.flatMap((scope) => scope.videos).filter(isPlayable);
    const load = async () => {
      let count = 0;
      let failed = 0;
      for (let i = 0; i < recordings.length && !cancelled; i += 4) {
        const results = await Promise.allSettled(recordings.slice(i, i + 4).map((video) => withTimeout(resolveRecording(video))));
        for (const result of results) {
          if (result.status === "fulfilled") count = Math.max(count, result.value.info.videoPlayResponseVoList.length);
          else failed++;
        }
      }
      if (!cancelled) setTrackAvailability({ count, failed });
    };
    void load();
    return () => { cancelled = true; };
  }, [trackScopes, trackRetry]);
  const [player, setPlayer] = useState<{ session: VideoSession; key: string; seconds: number; nonce: string; course?: DownloadCourse }>();
  const [aiScopes, setAiScopes] = useState<VideoSession[]>();
  const [aiOrganization, setAiOrganization] = useState("sessions");
  const [aiTranscribe, setAiTranscribe] = useState(true);
  const [preflight, setPreflight] = useState<SummaryPreflight>();
  const [preflightRevision, setPreflightRevision] = useState(0);
  useEffect(() => {
    if (!aiScopes) return;
    let cancelled = false;
    setPreflight(undefined);
    void inspectSummaryScope(aiScopes).then((status) => { if (!cancelled) setPreflight(status); });
    return () => { cancelled = true; };
  }, [aiScopes, preflightRevision]);
  const offerTranscription = !!preflight?.needsTranscription && !preflight.unknown;

  const summaryDialogCache = aiScopes && cachedSummaries.find((entry) => entry.key === summaryCacheKey(cacheNamespace, aiScopes, aiOrganization, summaryOptions, aiTranscribe));
  useEffect(() => {
    if (!active) {
      setToolsAnchor(null);
      setDownloadScopes(undefined); setAiScopes(undefined);
      setCacheListOpen(false); setAggregator(false);
    }
  }, [active]);
  const [messageApi, contextHolder] = useAppMessage();
  const sessions = useMemo(() => groupVideoSessions(videos), [videos]);
  const dateGroups = useMemo(() => groupSessionsByDate(sessions.map((session) => ({ session }))), [sessions]);
  const scopes = useMemo(() => selectedSessionScopes(sessions, selected), [sessions, selected]);
  const visible = useMemo(() => sessions.flatMap((session) => {
    const matching = session.videos.filter((video) => {
      const matchesQuery = `${session.title} ${video.videoName} ${video.courseBeginTime} ${recordingTopic(video, topics) ?? ""}`.toLowerCase().includes(query.trim().toLowerCase());
      return matchesQuery && (status === "all" || (status === "ready" ? isPlayable(video) : !isPlayable(video)));
    });
    return matching.length ? [{ session, matching }] : [];
  }), [sessions, query, status, topics]);
  const visibleDates = useMemo(() => groupSessionsByDate(visible), [visible]);
  const recordingPanelRef = useRef<HTMLDivElement>(null);
  const recordingTableRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = recordingPanelRef.current;
    const table = recordingTableRef.current;
    if (!active || !panel || !table) return;

    let disposed = false;
    let measuredWidth = -1;
    const measure = () => {
      measuredWidth = table.clientWidth;
      // Measure the table with labels before choosing the final layout.
      panel.setAttribute("data-action-labels", "");
      const dateHeadings = table.querySelectorAll<HTMLElement>("[data-date-heading]");
      const fits = table.scrollWidth <= measuredWidth + 1 && [...dateHeadings].every((row) => {
        const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
        const width = [...row.children].reduce((sum, child) => sum + (child as HTMLElement).offsetWidth, 0);
        return width + gap * (row.children.length - 1) <= row.clientWidth + 1;
      });
      panel.toggleAttribute("data-action-labels", measuredWidth > 0 && fits);
    };

    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      if (table.clientWidth !== measuredWidth) measure();
    });
    observer?.observe(table);
    void document.fonts?.ready.then(() => {
      if (!disposed) measure();
    });
    return () => {
      disposed = true;
      observer?.disconnect();
    };
  }, [active, expanded, generateTopics, topics, visibleDates]);
  const visibleVideos = visible.flatMap((item) => item.matching);
  const visibleKeys = new Set(visibleVideos.map(recordingKey));
  const hiddenSelected = [...selected].filter((key) => !visibleKeys.has(key)).length;

  useEffect(() => {
    let cancelled = false;
    setLogin("checking");
    void withTimeout(invoke("login_canvas_website"), 90_000).then(() => { if (!cancelled) setLogin("ready"); })
      .catch(() => { if (!cancelled) setLogin("required"); });
    return () => { cancelled = true; };
  }, [refresh]);

  useEffect(() => {
    if (login !== "ready") {
      setCourseLoading(false);
      return;
    }
    let cancelled = false;
    setCourseLoading(true); setCourseError("");
    void withTimeout(invoke<Course[]>("list_video_space_courses")).then((next) => { if (!cancelled) setSpace(next); })
      .catch((e) => { if (!cancelled) setCourseError(String(e)); })
      .finally(() => { if (!cancelled) setCourseLoading(false); });
    return () => { cancelled = true; };
  }, [login, refresh]);

  useEffect(() => {
    if (!selectedCourse || login !== "ready") {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true); setLoadError("");
    if (recordingRequests.current?.courseId !== selectedCourse.id || recordingRequests.current.refresh !== refresh) {
      recordingRequests.current = { courseId: selectedCourse.id, refresh, requests: new Map() };
    }
    // The course catalog can add a source while the existing requests are still running.
    const { requests } = recordingRequests.current;
    const load = (command: string, args: Record<string, unknown>) => {
      const key = JSON.stringify([command, args]);
      const existing = requests.get(key);
      if (existing) return existing;
      const request = withTimeout(invoke<CanvasVideo[]>(command, args));
      requests.set(key, request);
      return request;
    };
    const show = (next: CanvasVideo[], complete: boolean) => {
      if (cancelled) return;
      setVideos(next);
      setSelected((previous) => {
        if (!previous.size) return previous;
        const selection = new Set(previous);
        const keys = new Set<string>();
        for (const video of next) {
          const key = recordingKey(video);
          keys.add(key);
          // A later response may promote another source for a selected recording.
          for (const alternative of video.alternatives ?? []) {
            if (selection.delete(recordingKey(alternative))) selection.add(key);
          }
        }
        return complete ? new Set([...selection].filter((key) => keys.has(key))) : selection;
      });
    };
    void loadVideoCourse(selectedCourse,
      (id) => load("get_canvas_videos", { courseId: id }),
      (id) => load("get_video_space_videos", { teachingClassId: id }),
      (id) => load("get_legacy_videos", { courseId: id, courseName: selectedCourse.name, termName: selectedCourse.term.name, teacherNames: selectedCourse.teachers.map((t) => t.display_name) }),
      (next) => show(next, false),
    ).then((next) => show(next, true)).catch((e) => { if (!cancelled) setLoadError(String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedCourse, login, refresh]);

  useEffect(() => { if (!modernWorkspace && active && !playerMini) workspaceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, [modernWorkspace, active, player?.nonce, playerMini]);

  const changeCourse = useCallback((id: number) => {
    const next = id === -1 ? undefined : id;
    if (next === courseId) return;
    const course = courses.find((option) => option.id === next);
    recordingRequests.current = undefined;
    setCourseKey(videoCourseKey(course?.canvasId, course?.teachingClassId)); setVideos([]); setSelected(new Set()); setExpanded(new Map());
    setQuery(""); setStatus("all"); setPlayer(undefined); setLoadError("");
    setAiScopes(undefined); setCacheListOpen(false);
    hideAgentDock();
    clearVideoSummaryMaterials();
  }, [courses, courseId, hideAgentDock]);
  useEffect(() => {
    const recordings = linkedLessonResult?.data?.videos ?? (linkedVideo?.data ? [linkedVideo.data] : undefined);
    if (!locationKey || openedReference.current === locationKey || !linkedCourseKey || !recordings?.length) return;
    const first = recordings.find(isPlayable) ?? recordings[0];
    const key = recordingKey(first);
    openedReference.current = locationKey;
    const course = courses.find((option) => videoCourseKey(option.canvasId) === linkedCourseKey ||
      videoCourseKey(undefined, option.teachingClassId) === linkedCourseKey);
    if (course && course.id !== courseId) changeCourse(course.id);
    else if (courseKey !== linkedCourseKey) {
      recordingRequests.current = undefined;
      setVideos([]); setSelected(new Set()); setExpanded(new Map()); setQuery(""); setStatus("all");
    }
    setCourseKey(linkedCourseKey);
    setPlayback("recording");
    setPlayerMini(false);
    setPlayer({
      session: { id: key, title: linkedTitle || first.videoName, videos: recordings },
      key, seconds: linkedMilliseconds / 1000, nonce: crypto.randomUUID(),
      course: course ? downloadCourseContext(course) : undefined,
    });
  }, [changeCourse, courseId, courseKey, courses, linkedCourseKey, linkedMilliseconds, linkedTitle, linkedLessonResult?.data, linkedVideo?.data, locationKey]);
  const play = useCallback((session: VideoSession, key?: string, seconds = 0) => {
    if (!player) setPlayerMini(false);
    const video = key ? session.videos.find((v) => recordingKey(v) === key) : session.videos.find(isPlayable);
    if (!video) { messageApi.info("本堂课暂无可播放录像"); return; }
    setPlayback("recording");
    setPlayer({ session, key: recordingKey(video), seconds, nonce: crypto.randomUUID(), course: selectedCourse ? downloadCourseContext(selectedCourse) : undefined });
  }, [messageApi, player, selectedCourse]);
  const seekAgentCitation = useCallback((reference: Extract<AgentReference, { kind: "video" }>) => {
    const { scope, recordingKey: key, timeMs } = reference;
    if ((scope.source === "canvas" ? selectedCourse?.canvasId : selectedCourse?.teachingClassId) !== scope.id) return false;
    const target = sessions.find((session) => session.videos.some((video) => recordingKey(video) === key));
    if (!target) return false;
    setPlayerMini(false);
    play(target, key, (timeMs ?? 0) / 1000);
    return true;
  }, [play, selectedCourse, sessions]);
  const download = (next: VideoSession[], kind?: "ppt" | "subtitle") => {
    setDownloadScopes(next); setDownloadCourse(selectedCourse ? downloadCourseContext(selectedCourse) : undefined);
    setTrackAvailability(undefined);
    setExportOptions((previous) => ({
      ...previous, tracks: "all",
      ...(kind ? { video: false, ppt: kind === "ppt", subtitle: kind === "subtitle" } : {}),
    }));
  };
  const downloadCount = downloadScopes?.reduce((count, scope) => count + scope.videos.length, 0) ?? 0;
  const singleDownload = downloadCount === 1 ? downloadScopes?.[0].videos[0] : undefined;
  const canMergePpt = downloadScopes?.some((scope) => scope.videos.length > 1) ?? false;
  const trackCount = trackAvailability?.count ?? 0;
  const trackNumbers = Array.from({ length: trackCount }, (_, index) => index + 1);
  const selectedTracks = exportOptions.tracks === "all" ? trackNumbers : exportOptions.tracks.filter((number) => number <= trackCount);
  const canDownload = (exportOptions.video || exportOptions.ppt || exportOptions.subtitle)
    && (!exportOptions.video || selectedTracks.length > 0);
  const submitDownload = async (saveAs = false) => {
    if (!downloadScopes || !downloadCourse || exporting || !canDownload) return;
    setExporting(true);
    try {
      const defaultPath = saveAs ? await downloadDirectory("root").catch(() => undefined) : await downloadDirectory("root");
      const directory = saveAs ? await open({ directory: true, multiple: false, title: "选择本次下载根目录（其下按学期、课程和资料类型归档）", defaultPath }) : defaultPath;
      if (!directory || Array.isArray(directory)) return;
      const options: VideoExportOptions = { ...exportOptions, tracks: selectedTracks.length === trackCount ? "all" : selectedTracks };
      const count = await enqueueVideoExports(downloadScopes, options, directory, downloadCourse);
      messageApi.success(`已加入 ${count} 个导出任务，可在${centerOnly ? "任务中心" : "下方下载任务列表"}查看进度`); setDownloadScopes(undefined);
    } catch (e) { messageApi.error(`创建任务失败：${e}`); }
    finally { setExporting(false); }
  };
  const saveSingle = async (video: CanvasVideo, kind: "ppt" | "subtitle") => {
    if (exporting) return;
    setExporting(true);
    try { if (await saveRecordingMaterial(video, kind, downloadCourse)) { messageApi.success("已加入下载任务"); setDownloadScopes(undefined); } }
    catch (e) { messageApi.error(`创建任务失败：${e}`); }
    finally { setExporting(false); }
  };
  const saveAsDownload = () => {
    if (singleDownload && !exportOptions.video && exportOptions.ppt !== exportOptions.subtitle) {
      void saveSingle(singleDownload, exportOptions.ppt ? "ppt" : "subtitle");
    } else void submitDownload(true);
  };
  const restoreSummary = (entry: VideoSummaryCache) => {
    if (!account) return;
    agentDock.restoreVideoSummary(entry, account);
    setAiOrganization(entry.organization); setAiTranscribe(entry.transcribeMissing !== false); setAiScopes(undefined); setCacheListOpen(false);
  };
  const summarize = (next: VideoSession[]) => {
    if (!cacheNamespace) { messageApi.info("当前账号信息不可用，请刷新后重试"); return; }
    void canvasAgentSession.loadHistory();
    const organization = next.length > 1 ? "sessions" : "combined";
    setAiScopes(next); setAiOrganization(organization); setAiTranscribe(true);
  };
  const startSummary = (force: boolean, transcribeMissing: boolean) => {
    if (!aiScopes || !account) return;
    if (summaryDialogCache && !force) { restoreSummary(summaryDialogCache); return; }
    setAiScopes(undefined);
    agentDock.showVideoSummary({ scopes: aiScopes, organization: aiOrganization, namespace: cacheNamespace, force,
      cleanUpPpt: pptCleanupEnabled, summaryOptions, transcribeMissing, generateTopics, canvasModelProfile: modelProfile,
      title: videoSummaryFallbackTitle(aiScopes) }, account);
  };
  const check = (items: CanvasVideo[], label: string) => {
    const count = items.filter((v) => selected.has(recordingKey(v))).length;
    return <Checkbox size="small" inputProps={{ "aria-label": label }} checked={!!items.length && count === items.length} indeterminate={count > 0 && count < items.length}
      disabled={!items.length} onChange={() => setSelected((previous) => toggleRecordings(previous, items))} />;
  };
  const toggleExpanded = (id: string, currentlyExpanded: boolean) => setExpanded((previous) => new Map(previous).set(id, !currentlyExpanded));

  const sourceNames = (items: CanvasVideo[]) => [...new Set(items.flatMap((v) => [v, ...(v.alternatives ?? [])]).map((v) => ({ canvas: "Canvas", videoSpace: "视频空间", legacy: "旧版" })[v.source]))].join(" / ");
  const recordingTarget = (video: CanvasVideo): VideoReferenceTarget | undefined => {
    const source = video.source === "videoSpace" ? "videoSpace" : "canvas";
    const id = source === "videoSpace" ? selectedCourse?.teachingClassId : selectedCourse?.canvasId;
    if (id === undefined) return;
    return { scope: { source, id }, recordingKey: recordingKey(video) };
  };
  const recordingReference = (video: CanvasVideo): AgentReference | undefined => {
    const target = recordingTarget(video);
    if (!target) return;
    return { ...target, id: `ui-video-${target.recordingKey}`, kind: "video", label: video.videoName || video.courseBeginTime,
      ...(target.scope.source === "videoSpace" && selectedCourse?.canvasId && { canvasCourseId: selectedCourse.canvasId }) };
  };
  const lessonReference = (lesson: VideoSession): AgentReference | undefined => {
    const recordings = lesson.videos.map(recordingTarget);
    if (!recordings.every((recording) => recording !== undefined) || !recordings.length) return;
    const scope = selectedCourse?.canvasId ? { source: "canvas" as const, id: selectedCourse.canvasId } : recordings[0].scope;
    return { id: `ui-video-lesson-${courseScopeKey(scope)}-${lesson.id}`, kind: "videoLesson", scope, lessonId: lesson.id, recordings,
      label: [selectedCourse?.name, lesson.title].filter(Boolean).join(" · ") };
  };
  const videoAction = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
    <Tooltip title={label} describeChild>
      <span>
        <Button
          size="small"
          aria-label={label}
          startIcon={icon}
          onClick={onClick}
          disabled={disabled}
          sx={{ minWidth: 30, px: 0.5, whiteSpace: "nowrap", "& .MuiButton-startIcon": { m: 0 } }}
        >
          <Box component="span" data-video-action-label>
            {label}
          </Box>
        </Button>
      </span>
    </Tooltip>
  );

  const rowActions = (scope: VideoSession, playbackScope = scope, key?: string, reference?: AgentReference) => (
    <TableCell align="right">
      <Stack direction="row" gap={0.25} justifyContent="flex-end">
        {videoAction("播放", <PlayArrowRoundedIcon fontSize="small" />, () => play(playbackScope, key), !scope.videos.some(isPlayable))}
        {videoAction("下载", <DownloadRoundedIcon fontSize="small" />, () => download([scope]))}
        {videoAction("AI 总结", <AutoAwesomeRoundedIcon fontSize="small" />, () => summarize([scope]), !scope.videos.some(canSummarizeRecording))}
        {reference && <CanvasAgentReferenceButton label={reference.kind === "videoLesson" ? "引用整堂课到 Agents" : undefined}
          onClick={() => agentDock.show(reference)} />}
      </Stack>
    </TableCell>
  );
  const learningPanels = <Box ref={workspaceRef} sx={{ scrollMarginTop: 16, minWidth: 0 }}>
        {player && <VideoLibraryPlayer course={player.course} topics={topics} onTopicChange={updateTopic} onMiniChange={setPlayerMini} onActiveChange={setActiveRecordingKey} session={player.session} initialKey={player.key} seconds={player.seconds} seekRequest={player.nonce} onClose={() => setPlayer(undefined)} onSummarize={(video) => summarize([{ ...player.session, id: recordingKey(video), title: `${player.session.title} · ${video.courseBeginTime?.slice(11, 16) || video.videoName}`, videos: [video] }])} />}
      </Box>;
  const latestSummaryButton = latestSummary && <Button size="small" onClick={() => agentDock.selectConversation(latestSummary.id)}>
    {runningIds.includes(latestSummary.id) ? "AI 处理中" : "上次总结"}
  </Button>;

  return <BasicLayout contentKey="video-workspace"><CanvasAgentDock {...agentDock} onVideoCitation={seekAgentCitation}>
    {contextHolder}
    {(linkedRecording || linkedLesson) && linkedCourseKey && openedReference.current !== locationKey &&
      (linkedVideo?.error || linkedLessonResult?.error ? <Alert severity="error">无法打开引用录像。{linkedVideo?.error ?? linkedLessonResult?.error}</Alert>
        : <LinearProgress aria-label="正在打开引用录像" />)}
    {!!linkedLessonResult?.data?.unavailable && <Alert severity="warning">有 {linkedLessonResult.data.unavailable} 个小节暂时无法打开。</Alert>}
    {modernWorkspace ? <Stack spacing={2}>
      <VideoLearningWorkspace
        course={selectedCourse}
        courseSelect={<CourseSelect courses={courses} value={courseId} onChange={changeCourse} compareCourses={compareVideoCourses} disabled={login !== "ready"} />}
        topics={topics} sessions={sessions} visible={visible} selected={selected} scopes={scopes} hiddenSelected={hiddenSelected} expanded={expanded}
        query={query} status={status} loading={loading} refreshing={loading || courseLoading || login === "checking"}
        onQuery={setQuery} onStatus={setStatus}
        onRefresh={() => { clearVideoSummaryMaterials(); setRefresh((value) => value + 1); void canvas.mutate(); }}
        onToggle={(items) => setSelected((previous) => toggleRecordings(previous, items))} onExpand={toggleExpanded}
        onClear={() => setSelected(new Set())} onKeepVisible={() => setSelected((previous) => new Set([...previous].filter((key) => visibleKeys.has(key))))}
        onPlay={play} onDownload={download} onSummarize={summarize}
        referenceDock={agentDock} recordingReference={recordingReference} lessonReference={lessonReference}
        workspace={player ? learningPanels : null} workspaceOpen={!!player && !playerMini} activeKey={player ? activeRecordingKey || player.key : undefined}
        alerts={<>
          {login === "checking" && <LinearProgress aria-label="检查视频登录" />}
          {login === "required" && <Alert severity="info" action={<Button component={RouterLink} to="/settings">前往设置</Button>}>Canvas Token 登录失败，额外登录态也不可用。请检查 Token，或前往设置扫码登录后刷新重试。</Alert>}
          {courseLoading && <Typography variant="caption" color="text.secondary">正在同步视频空间课程，已有课程可直接选择。</Typography>}
          {courseError && <Alert severity="warning">视频空间课程读取失败：{courseError}。其他来源仍可使用。</Alert>}
          {loadError && <Alert severity="error">读取录像失败：{loadError}</Alert>}
          {historyError && <Alert severity="warning">{historyError}</Alert>}
          {topicError && <Alert severity="warning">{topicError}</Alert>}
        </>}
        tools={<>
          {latestSummaryButton}
          {!!courseSummaries.length && <Button size="small" onClick={() => setCacheListOpen(true)}>已保存总结 · {courseSummaries.length}</Button>}
          <Button size="small" startIcon={<MoreHorizRoundedIcon />} onClick={(event) => setToolsAnchor(event.currentTarget)}>更多工具</Button>
        </>}
        live={selectedCourse && login === "ready" && <VideoLivePanel compact visible={active} key={selectedCourse.id} canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh} playback={playback} onPlay={() => { setPlayer(undefined); setPlayback("live"); }} />}
      />
      {!centerOnly && <Box><VideoLibraryTaskQueue /></Box>}
    </Stack> :
    <Stack spacing={2} sx={{ width: "100%" }}>
      <WorkspaceHero
        chipLabel="视频管理"
        chipIcon={<SmartDisplayRoundedIcon />}
        title="视频中心"
        description="观看课堂直播，按课堂浏览录像，批量下载视频、PPT 和字幕，或总结课堂内容。"
        aside={
          <Box sx={{ width: { xs: "100%", lg: agentDock.open ? 340 : 640 } }}>
            <CourseSelect
              courses={courses}
              value={courseId}
              onChange={changeCourse}
              compareCourses={compareVideoCourses}
              disabled={login !== "ready"}
            />
          </Box>
        }
      />
      {selectedCourse && <VideoLivePanel enabled={login === "ready"} visible={active} key={selectedCourse.id} canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh} playback={playback} onPlay={() => { setPlayer(undefined); setPlayback("live"); }} />}
      {historyError && <Alert severity="warning">{historyError}</Alert>}
          {topicError && <Alert severity="warning">{topicError}</Alert>}
      {player && learningPanels}
      <Card sx={{ ...surfaceCardSx, overflow: "visible" }}>
        <CardContent
          ref={recordingPanelRef}
          sx={{
            p: { xs: 2, md: 2.5 },
            "& [data-video-action-label]": { display: "none", ml: 0.5 },
            "&[data-action-labels] [data-video-action-label]": { display: "inline" },
          }}
        >
          <Stack spacing={2}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="space-between" alignItems={{ sm: "center" }}>
              <Box>
                <Typography variant="h6" sx={{ fontWeight: 700 }}>课堂录像</Typography>
                <Typography variant="body2" color="text.secondary">
                  {selectedCourse ? `${sessions.length} 堂课 · ${videos.length} 小节` : "选择课程后，展开课堂查看小节录像。"}
                </Typography>
              </Box>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {latestSummaryButton}
                {!!courseSummaries.length && <Button onClick={() => setCacheListOpen(true)}>已保存总结 · {courseSummaries.length}</Button>}
                <Button variant="outlined" startIcon={<MoreHorizRoundedIcon />} onClick={(e) => setToolsAnchor(e.currentTarget)}>更多工具</Button>
              </Stack>
            </Stack>
            {login === "checking" && <LinearProgress aria-label="检查视频登录" />}
            {login === "required" && <Alert severity="info" action={<Button component={RouterLink} to="/settings">前往设置</Button>}>Canvas Token 登录失败，额外登录态也不可用。请检查 Token，或前往设置扫码登录后刷新重试。</Alert>}
            {courseLoading && <Typography variant="caption" color="text.secondary">正在同步视频空间课程，已有课程可直接选择。</Typography>}
            {courseError && <Alert severity="warning">视频空间课程读取失败：{courseError}。其他来源仍可使用。</Alert>}
            <Stack direction="row" gap={1} flexWrap="wrap">
              <TextField size="small" placeholder="搜索日期或课程主题" inputProps={{ "aria-label": "搜索课堂" }} value={query} onChange={(e) => setQuery(e.target.value)} sx={{ flex: 1, minWidth: 180 }} />
              <WorkspaceSelect size="small" label="录像状态" value={status} onChange={(e) => setStatus(e.target.value)} sx={{ minWidth: 140 }}>
                <MenuItem value="all">全部状态</MenuItem><MenuItem value="ready">可播放</MenuItem><MenuItem value="unavailable">暂不可播放</MenuItem>
              </WorkspaceSelect>
              <Button disabled={loading || courseLoading || login === "checking"} onClick={() => { clearVideoSummaryMaterials(); setRefresh((value) => value + 1); void canvas.mutate(); }}>刷新</Button>
            </Stack>
            {loadError && <Alert severity="error">读取录像失败：{loadError}</Alert>}
            <Box ref={recordingTableRef} sx={{ border: "1px solid", borderColor: "divider", borderRadius: "8px", overflow: "auto" }}>
              {loading && <LinearProgress aria-label="正在读取录像" />}
              <Table size="small" sx={{ "& .MuiTableCell-root": { px: { xs: 0.75, sm: 2 } }, "& .MuiTableCell-paddingCheckbox": { px: 0 } }} aria-label="课堂资料库">
                <TableHead><TableRow sx={{ bgcolor: (theme) => alpha(theme.palette.primary.main, 0.05) }}>
                  <TableCell padding="checkbox">{check(visibleVideos, "全选当前筛选结果")}</TableCell>
                  <TableCell>日期 / 小节</TableCell>{generateTopics && <TableCell>课堂主题</TableCell>}<TableCell align="right">操作</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {visibleDates.map((day) => {
                    const dayVideos = day.items.flatMap(({ matching }) => matching).sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity) - (recordingTime(b.courseBeginTime) ?? Infinity));
                    const lessons = dateGroups.find((group) => group.id === day.id)!.items;
                    const allDayVideos = lessons.flatMap(({ session }) => session.videos).sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity) - (recordingTime(b.courseBeginTime) ?? Infinity));
                    const dayLesson = lessons.length === 1 ? lessonReference(lessons[0].session) : undefined;
                    const lessonHeadings = new Map(lessons.length > 1 ? day.items.map(({ session, matching }) => [recordingKey(matching[0]), session]) : []);
                    const [dateLabel, weekday] = day.title.split(" · ");
                    const dayScope: VideoSession = { id: `date:${day.id}`, title: day.title, videos: allDayVideos };
                    const weeks = [...new Set(allDayVideos.flatMap((video) => [video, ...(video.alternatives ?? [])])
                      .map((video) => video.weekNumber).filter((week) => week > 0))];
                    const weekLabel = weeks.map((week) => `第 ${week} 周`).join(" / ") || "周次待确认";
                    const dayExpanded = expanded.get(dayScope.id) ?? (!!query || status !== "all" || day.id === visibleDates[0]?.id);
                    return <Fragment key={day.id}>
                      <TableRow data-level="date" selected={allDayVideos.every((v) => selected.has(recordingKey(v)))} sx={{ bgcolor: "action.hover" }}>
                        <TableCell colSpan={2}>
                          <Stack direction="row" alignItems="center" gap={0.5}>
                            {check(allDayVideos, `选择日期 ${day.title}`)}
                            <IconButton size="small" aria-label={`${dayExpanded ? "收起" : "展开"}日期 ${day.title}`} aria-expanded={dayExpanded} onClick={() => toggleExpanded(dayScope.id, dayExpanded)}>{dayExpanded ? <ExpandMoreRoundedIcon /> : <ChevronRightRoundedIcon />}</IconButton>
                            <Box>
                              <Stack data-date-heading direction="row" gap={1} alignItems="center" flexWrap="wrap" sx={{ whiteSpace: "nowrap" }}>
                                <Button
                                  color="inherit"
                                  size="small"
                                  {...agentDock.referenceDragProps(dayLesson)}
                                  sx={{ p: 0, fontSize: "1rem", fontWeight: 700, color: "text.primary", textAlign: "left" }}
                                  onClick={(event) => {
                                    if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget)) toggleExpanded(dayScope.id, dayExpanded);
                                  }}
                                >
                                  {weekLabel}{weekday ? ` · ${weekday}` : ""}
                                </Button>
                                <Chip size="small" variant="outlined" label={`${allDayVideos.length} 小节`} />
                                {dayVideos.length < allDayVideos.length && (
                                  <Typography variant="caption" color="text.secondary">筛选命中 {dayVideos.length} 小节</Typography>
                                )}
                              </Stack>
                              <Typography display="block" variant="caption" color="text.secondary">{dateLabel}</Typography>
                            </Box>
                          </Stack>
                        </TableCell>
                        {generateTopics && <TableCell><Typography variant="body2">{dayExpanded ? "" : [...new Set(allDayVideos.map((video) => recordingTopic(video, topics)).filter(Boolean))].join("；") || "—"}</Typography></TableCell>}
                        {rowActions(dayScope, dayScope, undefined, dayLesson)}
                      </TableRow>
                      {dayExpanded && dayVideos.map((video) => {
                        const key = recordingKey(video);
                        const lesson = lessonHeadings.get(key);
                        const wholeLesson = lesson && lessonReference(lesson);
                        const sectionRef = recordingReference(video);
                        const section = allDayVideos.indexOf(video) + 1;
                        const start = video.courseBeginTime.split(/[ T]/)[1]?.slice(0, 5);
                        const end = video.courseEndTime.split(/[ T]/)[1]?.slice(0, 5);
                        const timeRange = start ? [start, end].filter(Boolean).join("–") : "时间待确认";
                        const videoInfo = [video.videoName, video.classroomName, `来源 ${sourceNames([video])}`].filter(Boolean).join(" · ");
                        return <Fragment key={key}>
                          {lesson && <TableRow data-level="lesson">
                            <TableCell colSpan={generateTopics ? 4 : 3}>
                              <Stack direction="row" alignItems="center" gap={0.75} sx={{ ml: { xs: 2, sm: 4 } }}>
                                <Typography variant="body2" fontWeight={700} {...agentDock.referenceDragProps(wholeLesson)}>
                                  {lesson.title} · {lesson.videos.length} 小节
                                </Typography>
                                {wholeLesson && <CanvasAgentReferenceButton label="引用整堂课到 Agents" onClick={() => agentDock.show(wholeLesson)} />}
                              </Stack>
                            </TableCell>
                          </TableRow>}
                          <TableRow data-level="recording" hover selected={selected.has(key)}>
                            <TableCell colSpan={2}>
                              <Stack direction="row" alignItems="center" gap={1} sx={{ ml: { xs: 2, sm: 4 }, pl: 1, borderLeft: "2px solid", borderColor: "divider" }}>
                                {check([video], `选择小节 ${video.videoName}`)}
                                <Box sx={{ minWidth: 0 }}>
                                  <Typography variant="body2" {...agentDock.referenceDragProps(sectionRef)}>
                                    第 {section} 小节{video.userName ? ` · ${video.userName}` : ""}
                                  </Typography>
                                  <Tooltip title={videoInfo} describeChild>
                                    <Typography tabIndex={0} display="block" variant="caption" color="text.secondary">{timeRange}</Typography>
                                  </Tooltip>
                                </Box>
                              </Stack>
                            </TableCell>
                            {generateTopics && <TableCell><Typography variant="body2">{recordingTopic(video, topics) || "—"}</Typography></TableCell>}
                            {rowActions({ ...dayScope, title: `${day.title}（第 ${section} 小节）`, videos: [video] }, dayScope, key, sectionRef)}
                          </TableRow>
                        </Fragment>;
                      })}
                    </Fragment>;
                  })}
                  {!visible.length && <TableRow><TableCell colSpan={generateTopics ? 4 : 3} sx={{ textAlign: "center", py: 7, color: "text.secondary" }}>{loading ? "正在读取课堂录像…" : !selectedCourse ? "选择课程，查看课堂录像和资料" : videos.length ? "没有匹配的课堂，请调整搜索或筛选" : "本课程暂无课堂录像"}</TableCell></TableRow>}
                </TableBody>
              </Table>
            </Box>
            {!!selected.size && <Stack direction={{ xs: "column", sm: "row" }} alignItems={{ sm: "center" }} gap={1} sx={{ position: "sticky", bottom: 0, zIndex: 5, pt: 2, pb: 0.5, bgcolor: "background.paper", borderTop: "1px solid", borderColor: "divider" }}>
              <Box sx={{ flex: 1 }}><Typography variant="body2">已选 {scopes.length} 堂课 · {selected.size} 小节</Typography>{hiddenSelected > 0 && <Typography variant="caption" color="text.secondary">其中 {hiddenSelected} 小节不在当前筛选结果中</Typography>}</Box>
              <Stack direction="row" gap={0.5} alignItems="center">
                <Button size="small" onClick={() => setSelected(new Set())}>清空选择</Button>
                {videoAction("播放", <PlayArrowRoundedIcon fontSize="small" />, () => play({
                  id: "selected", title: "所选录像", videos: scopes.flatMap((scope) => scope.videos),
                }), !scopes.some((scope) => scope.videos.some(isPlayable)))}
                {videoAction("下载…", <DownloadRoundedIcon fontSize="small" />, () => download(scopes))}
                {videoAction("AI 总结…", <AutoAwesomeRoundedIcon fontSize="small" />, () => summarize(scopes), !scopes.some((scope) => scope.videos.some(canSummarizeRecording)))}
              </Stack>
            </Stack>}
          </Stack>
        </CardContent>
      </Card>
      {!centerOnly && <Box><VideoLibraryTaskQueue /></Box>}
    </Stack>}
    <Menu anchorEl={toolsAnchor} open={active && !!toolsAnchor} onClose={() => setToolsAnchor(null)}><MenuItem onClick={() => { setAggregator(true); setToolsAnchor(null); }}>视频合成工具</MenuItem></Menu>
    <Dialog open={active && !!downloadScopes} onClose={() => { if (!exporting) setDownloadScopes(undefined); }} fullWidth maxWidth="sm">
      <DialogTitle>{singleDownload ? "下载小节资料" : `下载 ${downloadScopes?.length} 堂课 · ${downloadCount} 小节`}</DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2" color="text.secondary">{downloadScopes?.map((s) => s.title).join("；")}</Typography>
        <Stack direction="row" flexWrap="wrap">{([ ["video", "视频"], ["ppt", "PPT PDF"], ["subtitle", "字幕"] ] as const).map(([key, label]) => <FormControlLabel key={key} label={label} control={<Checkbox checked={exportOptions[key]} onChange={(_, checked) => setExportOptions((previous) => ({ ...previous, [key]: checked }))} />} />)}</Stack>
        {exportOptions.video && <Stack spacing={1}>
          <Typography variant="subtitle2">视频机位</Typography>
          {!trackAvailability && <LinearProgress aria-label="正在读取可用机位" />}
          {!!trackAvailability?.failed && <Alert severity="warning" action={<Button onClick={() => setTrackRetry((value) => value + 1)}>重试</Button>}>
            {trackAvailability.failed} 小节的机位读取失败。
          </Alert>}
          {trackAvailability && !trackCount && !trackAvailability.failed && <Typography variant="body2">所选录像暂无可用机位。</Typography>}
          {trackCount > 0 && <>
            <Stack direction="row" flexWrap="wrap" role="group" aria-label="选择下载机位">
              {trackNumbers.map((number) => <FormControlLabel
                key={number} label={recordingTrackLabel(number)}
                control={<Checkbox checked={selectedTracks.includes(number)} onChange={(_, checked) => {
                  const tracks = checked ? [...selectedTracks, number] : selectedTracks.filter((track) => track !== number);
                  setExportOptions((previous) => ({ ...previous, tracks }));
                }} />}
              />)}
            </Stack>
            <Typography variant="caption" color="text.secondary">
              教师和屏幕为常见机位标注，以实际画面为准。每个机位保存为独立视频文件。
              {downloadCount > 1 && "批量下载按编号选择，缺失机位会在任务结果中提示。"}
            </Typography>
          </>}
        </Stack>}
        {exportOptions.ppt && <Stack spacing={1}>
          <Typography variant="subtitle2">PPT PDF</Typography>
          {canMergePpt ? <WorkspaceSelect label="PPT 输出" size="small" value={exportOptions.pptPerSession ? "session" : "section"} onChange={(e) => setExportOptions((p) => ({ ...p, pptPerSession: e.target.value === "session" }))}><MenuItem value="session">每堂课一个 PDF</MenuItem><MenuItem value="section">每小节一个 PDF</MenuItem></WorkspaceSelect> : <Typography variant="body2">{singleDownload ? "一个 PDF。" : "每小节一个 PDF。"}</Typography>}
          {pptCleanupEnabled && <Alert
            severity="info"
            sx={{ alignItems: "center", "& .MuiAlert-action": { pt: 0 } }}
            action={<Button size="small" color="inherit" component={RouterLink} to="/settings?focus=ppt-cleanup" sx={{ whiteSpace: "nowrap" }}>前往设置</Button>}
          >已开启 PPT 页面清理，可在设置中关闭。</Alert>}
        </Stack>}
        {exportOptions.subtitle && <Stack spacing={1}>
          <Typography variant="subtitle2">字幕</Typography>
          <Typography variant="body2">{singleDownload ? "SRT 字幕和阅读文本。" : "每小节一个 SRT，每堂课一份阅读文本。"}</Typography>
          {singleDownload && <Typography variant="caption" color="text.secondary">另存为仅保存 SRT，可自定义文件名和位置。</Typography>}
        </Stack>}
        <Typography variant="caption" color="text.secondary">所选根目录下按“学期 → 课程 → 资料类型 → 课堂”归档，同名文件自动编号。缺失资料见任务结果。</Typography>
        {(exportOptions.ppt || exportOptions.subtitle) && downloadScopes?.some((s) => s.videos.some((v) => !hasSubtitleSource(v))) && <Alert severity="info">部分来源仅提供视频，PPT 和字幕可能不可用；其他资料会继续导出。</Alert>}
      </Stack></DialogContent>
      <DialogActions sx={{ flexWrap: "wrap", gap: 1 }}>
        <Button disabled={exporting} onClick={() => setDownloadScopes(undefined)}>取消</Button>
        <Button variant="outlined" disabled={exporting || !canDownload} onClick={saveAsDownload}>另存为</Button>
        <Button variant="contained" disabled={exporting || !canDownload} onClick={() => void submitDownload()}>{exporting ? "正在加入队列…" : "下载"}</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={active && !!aiScopes} onClose={() => setAiScopes(undefined)} fullWidth maxWidth="sm">
      <DialogTitle>总结所选 {aiScopes?.reduce((n, s) => n + s.videos.length, 0)} 小节</DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2">{aiScopes?.map((s) => s.title).join("；")}</Typography>
        {!preflight && <Stack direction="row" gap={1} alignItems="center"><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">正在检查字幕…</Typography></Stack>}
        {preflight && preflight.missing > 0 && <Alert severity="info">
          {preflight.missing} 小节暂无字幕。{offerTranscription ? "可将课堂音频转成文字后总结。" : preflight.savedTranscripts ? "总结将使用已保存的转录文字。" : "将使用已有资料总结。"}
          {offerTranscription && <Typography variant="caption" display="block">转录文字仅用于总结，不添加播放字幕。</Typography>}
        </Alert>}
        {!!preflight?.unknown && <Alert severity="warning" action={<Button onClick={() => setPreflightRevision((value) => value + 1)}>重试</Button>}>{preflight.unknown} 小节的字幕状态检查失败。</Alert>}
        {offerTranscription && <Box component="details" sx={{ fontSize: 13, color: "text.secondary", "& summary": { cursor: "pointer" } }}><summary>音频转录要求</summary>需在设置中扫码登录，并在电脑上安装 FFmpeg。</Box>}
        {(aiScopes?.length ?? 0) > 1 && <WorkspaceSelect size="small" label="结果组织" value={aiOrganization} onChange={(e) => setAiOrganization(e.target.value)}><MenuItem value="sessions">逐堂总结</MenuItem><MenuItem value="combined">合并总结</MenuItem></WorkspaceSelect>}
        {summaryDialogCache && <Typography variant="caption" color="text.secondary">已有总结 · {new Date(summaryDialogCache.savedAt).toLocaleString("zh-CN")}</Typography>}
      </Stack></DialogContent>
      <DialogActions sx={{ flexWrap: "wrap", gap: 1 }}>
        <Button onClick={() => setAiScopes(undefined)}>取消</Button>
        {summaryDialogCache && <Button disabled={loadingAgentPreferences || !preflight} onClick={() => startSummary(true, offerTranscription || !preflight?.unknown)}>{offerTranscription ? "转录音频后重新总结" : "重新生成"}</Button>}
        {offerTranscription && !summaryDialogCache && <Button disabled={loadingAgentPreferences} onClick={() => startSummary(false, false)}>仅用现有资料总结</Button>}
        <Button variant="contained" disabled={loadingAgentPreferences || (!preflight && !summaryDialogCache)} onClick={() => startSummary(false, !preflight?.unknown)}>{summaryDialogCache ? "查看总结" : offerTranscription ? "转录音频后总结" : "开始总结"}</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={active && cacheListOpen} onClose={() => setCacheListOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle>本课程的已保存总结</DialogTitle>
      <DialogContent><Stack spacing={2}>
        <Typography variant="caption" color="text.secondary">每条记录列出当时选择的小节；重新生成可采用最新资料。</Typography>
        {courseSummaries.map((entry) => <Box key={entry.key} sx={{ borderBottom: 1, borderColor: "divider", pb: 2 }}>
          <Typography variant="subtitle2" sx={{ overflowWrap: "anywhere" }}>{entry.title}</Typography>
          <Typography variant="caption" color="text.secondary">{entry.organization === "combined" ? "综合总结" : "逐堂总结"} · 保存于 {new Date(entry.savedAt).toLocaleString("zh-CN")}</Typography>
          <VideoSummaryScope scopes={entry.scopes} />
          <Button onClick={() => restoreSummary(entry)}>查看总结</Button>
        </Box>)}
      </Stack></DialogContent>
      <DialogActions><Button onClick={() => setCacheListOpen(false)}>关闭</Button></DialogActions>
    </Dialog>
    <Dialog open={active && aggregator} onClose={() => setAggregator(false)} maxWidth="lg" fullWidth><DialogTitle><Stack direction="row" justifyContent="space-between">视频合成工具<Button onClick={() => setAggregator(false)}>关闭</Button></Stack></DialogTitle><DialogContent>{active && aggregator && <VideoAggregator course={selectedCourse ? downloadCourseContext(selectedCourse) : undefined} />}</DialogContent></Dialog>
  </CanvasAgentDock></BasicLayout>;
}
