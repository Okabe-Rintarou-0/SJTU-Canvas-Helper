import WorkspaceSelect from "../components/workspace_select";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Link as RouterLink } from "react-router-dom";
import { Alert, Box, Button, Card, CardContent, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, LinearProgress, Link as MuiLink, Menu, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography } from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import { WorkspaceHero } from "../components/workspace_hero";
import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import CloudUploadRoundedIcon from "@mui/icons-material/CloudUploadRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import VideoProcessingOptions from "../components/video_dubbing_option";
import VideoMaterialCard, { VideoMaterialReadiness } from "../components/video_material_card";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import { alpha } from "@mui/material/styles";
import BasicLayout from "../components/layout";
import CanvasAgentDock, { CanvasAgentReferenceButton } from "../components/canvas_agent_dock";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import { EXTERNAL_AGENT_NAMES } from "../lib/external_agents";
import CourseSelect from "../components/course_select";
import { VideoLibraryTaskQueue } from "../components/video_library_tasks";
import VideoAggregator from "../components/video_aggregator";
import VideoLibraryPlayer from "../components/video_library_player";
import { loadAcademicCalendar, type AcademicCalendar } from "../lib/academic_calendar";
import { videoDateHeading, videoTermYear, videoWeekResolver } from "../lib/video_weeks";
import VideoSyncDialog from "../components/video_sync_dialog";
import VideoCloudUploadDialog from "../components/video_cloud_upload_dialog";
import { useVideoTrackAvailability, withTimeout } from "../lib/use_video_track_availability";
import VideoSyncBadges from "../components/video_sync_badges";
import { canPlayRecording, openVideoSyncDestination, subscribeVideoSync, videoSyncKeys, type PlaybackSource, type VideoSyncSettings, type VideoSyncStatus, type VideoSyncTarget } from "../lib/video_sync";
import VideoLivePanel from "../components/video_live_panel";
import VideoLearningWorkspace from "../components/video_learning_workspace";
import VideoSummaryScope from "../components/video_summary_scope";
import { useCourses, useConfigSelector } from "../lib/hooks";
import { useAISession } from "../lib/ai_session_store";
import { VIDEO_SUMMARY_REQUEST } from "../lib/agent_summaries";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { useAppMessage } from "../lib/message";
import { compareVideoCourses, loadVideoCourse, mergeVideoCourses, shouldShowLivePanel, standardVideoTerm, videoCourseKey, type VideoCourseOption } from "../lib/video_courses";
import { canSummarizeRecording, formatVideoTimestamp, groupVideoSessions, groupSessionsByDate, readyRecordingMaterials, recordingKey, recordingMaterialAvailability, recordingTime, recordingTrackLabel, selectedSessionScopes, toggleRecordings, type VideoExportOptions, type VideoSession } from "../lib/video_library";
import { videoErrorMessage } from "../lib/video_errors";
import { enqueueVideoExports, saveRecordingMaterial } from "../lib/video_library_tasks";
import { readSummaryCache, summaryAccount, summaryCourseKey, type VideoSummaryCache } from "../lib/video_summary_cache";
import type { AccountInfo, CanvasVideo, Course } from "../lib/model";

import { surfaceCardSx } from "../lib/styles";
import { subscribeAppData } from "../lib/app_data";
import { readVideoTopics, recordingTopic, validVideoTopic } from "../lib/video_topics";
import { DEFAULT_VIDEO_SUMMARY_PROMPT } from "../lib/video_summary_prompt";
import { downloadCourseContext, downloadDirectory, type DownloadCourse } from "../lib/downloads";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { useReferencedLesson, useReferencedVideo } from "../lib/agent_reference_resources";
import { courseScopeKey, parseLessonRecordings, positiveReferenceId, type AgentReference, type VideoReferenceTarget } from "../lib/agent_references";

const isPlayable = (video: CanvasVideo) => video.playable || !!video.alternatives?.some((v) => v.playable);

function videoFavoriteKeys({ canvasId, teachingClassId }: Course & Pick<VideoCourseOption, "canvasId" | "teachingClassId">) {
  // A video-space course can later merge into a Canvas course.
  return [videoCourseKey(canvasId), videoCourseKey(undefined, teachingClassId)]
    .filter((key): key is string => key !== undefined);
}

export default function VideoPage({ active = true }: { active?: boolean }) {
  const agentDock = useCanvasAgentDock(active);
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
  const summaryPrompt = useConfigSelector((state) => state.config.data?.video_summary_prompt ?? DEFAULT_VIDEO_SUMMARY_PROMPT);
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
        if (!cancelled && current === revision) { setCachedSummaries([]); setHistoryError(`读取视频总结历史失败：${videoErrorMessage(error)}`); }
      }
    };
    void load();
    const unsubscribe = subscribeAppData((change) => {
      if (change.account === account && (!change.collection || change.collection === "video-summaries")) void load();
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [account]);
  const [cacheListOpen, setCacheListOpen] = useState(false);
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
  const [syncStatusState, setSyncStatus] = useState<{ account: string; status: VideoSyncStatus }>();
  const syncStatus = useMemo(() => account && syncStatusState?.account === account ? syncStatusState.status : {}, [account, syncStatusState]);
  const [syncSelection, setSyncSelection] = useState<{ videos: CanvasVideo[]; target: VideoSyncTarget }>();
  const openSync = (videos: CanvasVideo[], target: VideoSyncTarget = "local") => setSyncSelection({ videos, target });
  useEffect(() => {
    if (!account || !videos.length) return;
    let cancelled = false;
    let revision = 0;
    const load = () => {
      const current = ++revision;
      void invoke<VideoSyncStatus>("get_video_sync_status", { account, keys: [...new Set(videos.flatMap(videoSyncKeys))] }).then((status) => {
        if (cancelled || current !== revision || !status) return;
        const merged: VideoSyncStatus = {};
        for (const video of videos) {
          const files = videoSyncKeys(video).flatMap((key) => status[key] ?? []);
          if (files.length) merged[recordingKey(video)] = files;
        }
        setSyncStatus({ account, status: merged });
      }).catch(() => {});
    };
    load();
    const unsubscribe = subscribeVideoSync(load);
    return () => { cancelled = true; unsubscribe(); };
  }, [account, videos, refresh]);
  const [selected, setSelected] = useState(new Set<string>());
  const [expanded, setExpanded] = useState(new Map<string, boolean>());
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [toolsAnchor, setToolsAnchor] = useState<HTMLElement | null>(null);
  const [aggregator, setAggregator] = useState(false);
  const [downloadScopes, setDownloadScopes] = useState<VideoSession[]>();
  const ffmpeg = useVideoFfmpeg(active && !!downloadScopes);
  const [downloadCourse, setDownloadCourse] = useState<DownloadCourse>();
  const [exporting, setExporting] = useState(false);
  const [exportOptions, setExportOptions] = useState<VideoExportOptions>({ video: true, ppt: false, subtitle: false, pptPerSession: true, tracks: "all" });
  const { availability: trackAvailability, retry: retryTracks } = useVideoTrackAvailability(exportOptions.video ? downloadScopes : undefined);
  const [cloudUploadScopes, setCloudUploadScopes] = useState<VideoSession[]>();
  const [player, setPlayer] = useState<{ session: VideoSession; key: string; seconds: number; nonce: string; course?: DownloadCourse; source?: PlaybackSource }>();
  useEffect(() => {
    if (!active) {
      setToolsAnchor(null);
      setDownloadScopes(undefined);
      setCloudUploadScopes(undefined);
      setCacheListOpen(false); setAggregator(false);
    }
  }, [active]);
  const [messageApi, contextHolder] = useAppMessage();
  const sessions = useMemo(() => groupVideoSessions(videos), [videos]);
  const dateGroups = useMemo(() => groupSessionsByDate(sessions.map((session) => ({ session }))), [sessions]);
  const termName = selectedCourse?.term.name;
  const calendarYear = standardVideoTerm(termName ?? "")?.startYear;
  const [loadedCalendar, setLoadedCalendar] = useState<AcademicCalendar | null>(null);
  useEffect(() => {
    if (!active || calendarYear === undefined) return;
    let cancelled = false;
    void loadAcademicCalendar(calendarYear).then((calendar) => {
      if (!cancelled && calendar) setLoadedCalendar(calendar);
    });
    return () => { cancelled = true; };
  }, [active, calendarYear, courseKey, refresh]);
  const calendar = loadedCalendar?.startYear === calendarYear ? loadedCalendar : null;
  const resolveWeek = useMemo(() => videoWeekResolver(videos, termName, calendar), [videos, termName, calendar]);
  const showLive = selectedCourse && shouldShowLivePanel(selectedCourse, courses);
  const scopes = useMemo(() => selectedSessionScopes(sessions, selected), [sessions, selected]);
  const visible = useMemo(() => sessions.flatMap((session) => {
    const matching = session.videos.filter((video) => {
      const matchesQuery = `${session.title} ${video.videoName} ${video.courseBeginTime} ${recordingTopic(video, topics) ?? ""}`.toLowerCase().includes(query.trim().toLowerCase());
      return matchesQuery && (status === "all" || (status === "ready" ? canPlayRecording(video, syncStatus) : !canPlayRecording(video, syncStatus)));
    });
    return matching.length ? [{ session, matching }] : [];
  }), [sessions, query, status, topics, syncStatus]);
  const visibleDates = useMemo(() => groupSessionsByDate(visible), [visible]);
  const visibleVideos = visible.flatMap((item) => item.matching);
  const visibleKeys = new Set(visibleVideos.map(recordingKey));
  const hiddenSelected = [...selected].filter((key) => !visibleKeys.has(key)).length;
  const showTeacher = useMemo(() => new Set(videos.map((video) => video.userName?.trim()).filter(Boolean)).size > 1, [videos]);
  const termYear = videoTermYear(selectedCourse?.term.name);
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
      .catch((e) => { if (!cancelled) setCourseError(videoErrorMessage(e)); })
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
    ).then((next) => show(next, true)).catch((e) => { if (!cancelled) setLoadError(videoErrorMessage(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedCourse, login, refresh]);

  useEffect(() => { if (!modernWorkspace && active) workspaceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, [modernWorkspace, active, player?.nonce]);

  const changeCourse = useCallback((id: number) => {
    const next = id === -1 ? undefined : id;
    if (next === courseId) return;
    const course = courses.find((option) => option.id === next);
    recordingRequests.current = undefined;
    setCourseKey(videoCourseKey(course?.canvasId, course?.teachingClassId)); setVideos([]); setSelected(new Set()); setExpanded(new Map());
    setQuery(""); setStatus("all"); setPlayer(undefined); setLoadError("");
    setCacheListOpen(false);
  }, [courses, courseId]);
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
    setPlayer({
      session: { id: key, title: linkedTitle || first.videoName, videos: recordings },
      key, seconds: linkedMilliseconds / 1000, nonce: crypto.randomUUID(),
      course: course ? downloadCourseContext(course) : undefined,
    });
  }, [changeCourse, courseId, courseKey, courses, linkedCourseKey, linkedMilliseconds, linkedTitle, linkedLessonResult?.data, linkedVideo?.data, locationKey]);
  const play = useCallback((session: VideoSession, key?: string, seconds = 0, source?: PlaybackSource) => {
    const video = key ? session.videos.find((v) => recordingKey(v) === key) : session.videos.find((video) => canPlayRecording(video, syncStatus));
    if (!video) { messageApi.info("本堂课暂无可播放录像"); return; }
    setPlayback("recording");
    setPlayer({ session, key: recordingKey(video), seconds, source, nonce: crypto.randomUUID(), course: selectedCourse ? downloadCourseContext(selectedCourse) : undefined });
  }, [messageApi, selectedCourse, syncStatus]);
  const seekAgentCitation = useCallback((reference: Extract<AgentReference, { kind: "video" }>) => {
    const { scope, recordingKey: key, timeMs } = reference;
    const currentCourseId = scope.source === "canvas" ? selectedCourse?.canvasId : selectedCourse?.teachingClassId;
    const linkedTarget = linkedLesson?.some((target) => target.recordingKey === key && courseScopeKey(target.scope) === courseScopeKey(scope))
      || (linkedRecording === key && (scope.source === "canvas" ? linkedCanvasId : linkedSpaceId) === scope.id);
    if (currentCourseId !== scope.id && !linkedTarget) return false;
    const referenced = (video: CanvasVideo) => videoSyncKeys(video).includes(key);
    const current = player?.session.videos.find(referenced);
    if (player && current) {
      setPlayer({ ...player, key: recordingKey(current), seconds: (timeMs ?? 0) / 1000, nonce: crypto.randomUUID() });
      return true;
    }
    const target = sessions.find((session) => session.videos.some(referenced));
    const recording = target?.videos.find(referenced);
    if (!target || !recording) return false;
    play(target, recordingKey(recording), (timeMs ?? 0) / 1000);
    return true;
  }, [linkedCanvasId, linkedLesson, linkedRecording, linkedSpaceId, play, player, selectedCourse, sessions]);
  const download = (next: VideoSession[], kind?: "ppt" | "subtitle", track?: number, course = selectedCourse ? downloadCourseContext(selectedCourse) : undefined) => {
    setDownloadScopes(next); setDownloadCourse(course);
    setExportOptions((previous) => ({
      ...previous, tracks: track ? [track] : "all", dubSilentTracks: false, subtitleEmbed: "none",
      ...(!next.some((scope) => scope.videos.some(isPlayable)) && {
        video: false,
        ppt: next.some((scope) => scope.videos.some((v) => recordingMaterialAvailability(v, "ppt") === "ready")) || previous.ppt,
        subtitle: next.some((scope) => scope.videos.some((v) => recordingMaterialAvailability(v, "subtitle") === "ready")) || previous.subtitle,
      }),
      ...(kind ? { video: false, ppt: kind === "ppt", subtitle: kind === "subtitle" } : {}),
      ...(track ? { video: true, ppt: false, subtitle: false } : {}),
    }));
  };
  const downloadRecordings = downloadScopes?.flatMap((scope) => scope.videos) ?? [];
  const downloadCount = downloadRecordings.length;
  const singleDownload = downloadCount === 1 ? downloadScopes?.[0].videos[0] : undefined;
  const canMergePpt = downloadScopes?.some((scope) => scope.videos.length > 1) ?? false;
  const trackCount = trackAvailability?.count ?? 0;
  const trackNumbers = Array.from({ length: trackCount }, (_, index) => index + 1);
  const selectedTracks = exportOptions.tracks === "all" ? trackNumbers : exportOptions.tracks.filter((number) => number <= trackCount);
  const offerDubbing = exportOptions.video && selectedTracks.some((track) => track > 1);
  const canDownload = (exportOptions.video || exportOptions.ppt || exportOptions.subtitle)
    && (!exportOptions.video || selectedTracks.length > 0);
  const submitDownload = async (saveAs = false) => {
    if (!downloadScopes || !downloadCourse || exporting || !canDownload) return;
    setExporting(true);
    try {
      const defaultPath = saveAs ? await downloadDirectory("root").catch(() => undefined) : await downloadDirectory("root");
      const directory = saveAs ? await open({ directory: true, multiple: false, title: "选择本次下载根目录（其下按学期、课程和资料类型归档）", defaultPath }) : defaultPath;
      if (!directory || Array.isArray(directory)) return;
      const options: VideoExportOptions = {
        ...exportOptions,
        tracks: selectedTracks.length === trackCount ? "all" : selectedTracks,
        dubSilentTracks: offerDubbing && ffmpeg.available === true && !!exportOptions.dubSilentTracks,
        subtitleEmbed: exportOptions.video && ffmpeg.available === true ? exportOptions.subtitleEmbed : "none",
      };
      const count = await enqueueVideoExports(downloadScopes, options, directory, downloadCourse);
      messageApi.success(`已加入 ${count} 个导出任务，可在${centerOnly ? "任务中心" : "下方下载任务列表"}查看进度`); setDownloadScopes(undefined);
    } catch (e) { messageApi.error(`创建任务失败：${videoErrorMessage(e)}`); }
    finally { setExporting(false); }
  };
  const saveSingle = async (video: CanvasVideo, kind: "ppt" | "subtitle") => {
    if (exporting) return;
    setExporting(true);
    try { if (await saveRecordingMaterial(video, kind, downloadCourse)) { messageApi.success("已加入下载任务"); setDownloadScopes(undefined); } }
    catch (e) { messageApi.error(`创建任务失败：${videoErrorMessage(e)}`); }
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
    setCacheListOpen(false);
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
  const askAtPlaybackPoint = (video: CanvasVideo, timeMs: number) => {
    const key = recordingKey(video);
    const source = video.source === "videoSpace" ? "videoSpace" : "canvas";
    const linkedId = linkedRecording === key ? (source === "canvas" ? linkedCanvasId : linkedSpaceId) : undefined;
    const target = recordingTarget(video) ?? linkedLesson?.find((recording) => recording.recordingKey === key)
      ?? (linkedId ? { scope: { source, id: linkedId }, recordingKey: key } : undefined);
    if (!target) return false;
    return agentDock.askAboutVideo({ ...target, kind: "video", timeMs,
      id: `ui-video-point-${courseScopeKey(target.scope)}-${key}-${timeMs}`,
      label: `${video.videoName || video.courseBeginTime || "课堂录像"} · ${formatVideoTimestamp(Math.floor(timeMs / 1000))}`,
      ...(target.scope.source === "videoSpace" && selectedCourse?.canvasId && { canvasCourseId: selectedCourse.canvasId }),
    });
  };
  const lessonReference = (lesson: VideoSession): AgentReference | undefined => {
    const recordings = lesson.videos.map(recordingTarget);
    if (!recordings.every((recording) => recording !== undefined) || !recordings.length) return;
    const scope = selectedCourse?.canvasId ? { source: "canvas" as const, id: selectedCourse.canvasId } : recordings[0].scope;
    return { id: `ui-video-lesson-${courseScopeKey(scope)}-${lesson.id}`, kind: "videoLesson", scope, lessonId: lesson.id, recordings,
      label: [selectedCourse?.name, lesson.title].filter(Boolean).join(" · ") };
  };
  const summarize = (selection: VideoSession[]) => {
    const references = selection.flatMap((scope) => {
      const videos = scope.videos.map((video) => video.playable ? video : (
        video.alternatives?.find((candidate) => readyRecordingMaterials(candidate) && recordingTarget(candidate))
        ?? video.alternatives?.find((candidate) => canSummarizeRecording(candidate) && !canSummarizeRecording({ ...video, alternatives: undefined }) && recordingTarget(candidate))
        ?? video
      ));
      const lesson = videos.length > 1 ? lessonReference({ ...scope, videos }) : undefined;
      return lesson ? [lesson] : videos.flatMap((video) => {
        const reference = recordingReference(video);
        return reference ? [reference] : [];
      });
    });
    if (!references.length) { messageApi.info("当前选择没有可引用的录像"); return; }
    agentDock.showPrefilledDraft(VIDEO_SUMMARY_REQUEST, references, selectedCourse?.canvasId, {
      summaryKind: "videoSummary", draftInstruction: summaryPrompt.trim() || undefined, draftGenerateVideoTopics: generateTopics,
    });
  };
  const videoAction = (label: string, icon: ReactNode, onClick: () => void, disabled = false, iconOnly = false) => (
    <Tooltip title={label} describeChild>
      <span>
        <Button
          size="small"
          aria-label={label}
          startIcon={icon}
          onClick={onClick}
          disabled={disabled}
          sx={{ minWidth: 28, px: 0.5, py: 0.2, minHeight: 24, lineHeight: 1.3, whiteSpace: "nowrap", "& .MuiButton-startIcon": { m: 0 } }}
        >
          {!iconOnly && <Box component="span" data-video-action-label>
            {label}
          </Box>}
        </Button>
      </span>
    </Tooltip>
  );

  const rowActions = (scope: VideoSession, playbackScope = scope, key?: string, reference?: AgentReference) => (
    <TableCell align="right">
      <Stack direction="row" gap={0.25} justifyContent="flex-end">
        {videoAction("播放", <PlayArrowRoundedIcon fontSize="small" />, () => play(playbackScope, key), !scope.videos.some((video) => canPlayRecording(video, syncStatus)), true)}
        {videoAction("下载", <DownloadRoundedIcon fontSize="small" />, () => download([scope]), false, true)}
        {videoAction("上传云盘", <CloudUploadRoundedIcon fontSize="small" />, () => setCloudUploadScopes(scope.videos.length === 1 ? [scope]
          : selectedSessionScopes(sessions, new Set(scope.videos.map(recordingKey)))), !canSync, true)}
        {videoAction("AI 总结", <AutoAwesomeRoundedIcon fontSize="small" />, () => summarize([scope]), !scope.videos.some(canSummarizeRecording))}
        {reference && <CanvasAgentReferenceButton label={reference.kind === "videoLesson" ? "引用整堂课到 Agents" : undefined}
          onClick={() => agentDock.show(reference)} />}
      </Stack>
    </TableCell>
  );
  const learningPanels = <Box ref={workspaceRef} sx={{ scrollMarginTop: 16, minWidth: 0 }}>
        {player && <VideoLibraryPlayer course={player.course} account={account} syncStatus={syncStatus} initialSource={player.source} visible={active} topics={topics} onTopicChange={updateTopic}
          onActiveChange={setActiveRecordingKey} session={player.session} initialKey={player.key} seconds={player.seconds}
          seekRequest={player.nonce} onClose={() => setPlayer(undefined)} onAsk={askAtPlaybackPoint}
          onDownload={player.course ? (video, track) => download([{ id: recordingKey(video), title: video.videoName, videos: [video] }], undefined, track, player.course) : undefined}
          onSummarize={(video) => summarize([{ ...player.session, id: recordingKey(video), title: `${player.session.title} · ${video.courseBeginTime?.slice(11, 16) || video.videoName}`, videos: [video] }])} />}
      </Box>;
  const syncCourse = selectedCourse ? downloadCourseContext(selectedCourse) : undefined;
  const activeKey = player ? activeRecordingKey || player.key : undefined;
  const activeVideo = player?.session.videos.find((video) => recordingKey(video) === activeRecordingKey)
    ?? player?.session.videos.find((video) => recordingKey(video) === player.key);
  const showSyncError = (error: unknown) => messageApi.error(videoErrorMessage(error));
  const openSyncTarget = async (target: VideoSyncTarget) => {
    setToolsAnchor(null);
    if (!account || !syncCourse) return;
    try {
      const settings = await invoke<VideoSyncSettings>("get_video_sync_settings", { account, course: syncCourse });
      await openVideoSyncDestination(target, target === "local" ? settings.localDir : settings.cloudDir);
    } catch (error) { showSyncError(error); }
  };
  const onRefresh = () => { setRefresh((value) => value + 1); void canvas.mutate(); };
  const refreshing = loading || courseLoading || login === "checking";
  const canSync = !!account && !!syncCourse;
  const syncButton = <Button size="small" variant="contained" disabled={!canSync || !videos.length}
    onClick={() => openSync(videos.filter((video) => selected.has(recordingKey(video))))}>同步</Button>;
  const renderSyncBadges = (video: CanvasVideo, scope: VideoSession) =>
    <VideoSyncBadges assets={syncStatus[recordingKey(video)]} play={(source) => play(scope, recordingKey(video), 0, source)} onError={showSyncError} />;
  const latestSummaryButton = latestSummary && <Button size="small" onClick={() => agentDock.selectConversation(latestSummary.id)}>
    {runningIds.includes(latestSummary.id) ? "追问处理中" : "上次总结"}
  </Button>;

  return <BasicLayout contentKey="video-workspace"><CanvasAgentDock {...agentDock} courses={canvas.data} onVideoCitation={seekAgentCitation}
    priorityCourseId={selectedCourse?.canvasId}>
    {contextHolder}
    {(linkedRecording || linkedLesson) && linkedCourseKey && openedReference.current !== locationKey &&
      (linkedVideo?.error || linkedLessonResult?.error ? <Alert severity="error">无法打开引用录像。{linkedVideo?.error ?? linkedLessonResult?.error}</Alert>
        : <LinearProgress aria-label="正在打开引用录像" />)}
    {!!linkedLessonResult?.data?.unavailable && <Alert severity="warning">有 {linkedLessonResult.data.unavailable} 个小节暂时无法打开。</Alert>}
    {modernWorkspace ? <Stack spacing={2}>
      <VideoLearningWorkspace
        course={selectedCourse}
        resolveWeek={resolveWeek}
        courseSelect={<CourseSelect courses={courses} value={courseId} onChange={changeCourse}
          compareCourses={compareVideoCourses} getCourseKeys={videoFavoriteKeys} disabled={login !== "ready"} />}
        topics={topics} sessions={sessions} visible={visible} selected={selected} scopes={scopes} hiddenSelected={hiddenSelected} expanded={expanded}
        query={query} status={status} loading={loading} refreshing={refreshing}
        onQuery={setQuery} onStatus={setStatus} onRefresh={onRefresh}
        onToggle={(items) => setSelected((previous) => toggleRecordings(previous, items))} onExpand={toggleExpanded}
        onClear={() => setSelected(new Set())} onKeepVisible={() => setSelected((previous) => new Set([...previous].filter((key) => visibleKeys.has(key))))}
        syncBadges={renderSyncBadges} syncStatus={syncStatus} canSync={canSync}
        onPlay={play} onSync={openSync} onUploadCloud={(videos) => setCloudUploadScopes(selectedSessionScopes(sessions, new Set(videos.map(recordingKey))))} onDownload={download} onSummarize={summarize}
        referenceDock={agentDock} recordingReference={recordingReference} lessonReference={lessonReference}
        workspace={player ? learningPanels : null} workspaceOpen={!!player} activeKey={activeKey}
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
          {syncButton}
          {latestSummaryButton}
          {!!courseSummaries.length && <Button size="small" onClick={() => setCacheListOpen(true)}>历史总结 · {courseSummaries.length}</Button>}
          <Button size="small" startIcon={<MoreHorizRoundedIcon />} onClick={(event) => setToolsAnchor(event.currentTarget)}>更多工具</Button>
        </>}
        live={showLive && selectedCourse && login === "ready" && <VideoLivePanel compact visible={active} key={selectedCourse.id} canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh} playback={playback} onPlay={() => { setPlayer(undefined); setPlayback("live"); }} />}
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
              getCourseKeys={videoFavoriteKeys}
              disabled={login !== "ready"}
            />
          </Box>
        }
      />
      {showLive && selectedCourse && <VideoLivePanel enabled={login === "ready"} visible={active} key={selectedCourse.id} canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh} playback={playback} onPlay={() => { setPlayer(undefined); setPlayback("live"); }} />}
      {historyError && <Alert severity="warning">{historyError}</Alert>}
      {topicError && <Alert severity="warning">{topicError}</Alert>}
      {player && learningPanels}
      <Card sx={{ ...surfaceCardSx, overflow: "visible" }}>
        <CardContent sx={{ p: { xs: 2, md: 2.5 } }}>
          <Stack spacing={2}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} justifyContent="space-between" alignItems={{ sm: "center" }}>
              <Box>
                <Typography variant="h6" sx={{ fontWeight: 700 }}>课堂录像</Typography>
                <Typography variant="body2" color="text.secondary">
                  {selectedCourse ? `${sessions.length} 堂课 · ${videos.length} 小节` : "选择课程后，展开课堂查看小节录像。"}
                </Typography>
              </Box>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {syncButton}
                {latestSummaryButton}
                {!!courseSummaries.length && <Button onClick={() => setCacheListOpen(true)}>历史总结 · {courseSummaries.length}</Button>}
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
              <Button disabled={refreshing} onClick={onRefresh}>刷新</Button>
            </Stack>
            {loadError && <Alert severity="error">读取录像失败：{loadError}</Alert>}
            <Box sx={{
              border: "1px solid", borderColor: "divider", borderRadius: "8px", overflow: "auto", containerType: "inline-size",
              "& [data-video-action-label]": { display: "inline", ml: 0.5 },
              "& .section-indent": { ml: 3.5 },
              "@container (max-width: 760px)": {
                "& [data-video-action-label]": { display: "none" },
                "& .MuiTableCell-root": { px: 1 },
                "& .MuiTableCell-paddingCheckbox": { px: 0 },
              },
              "@container (max-width: 560px)": {
                "& .MuiTableCell-root": { px: 0.75 },
                "& .section-indent": { ml: 1.5 },
                "& .section-teacher": { display: "none" },
              },
            }}>
              {loading && <LinearProgress aria-label="正在读取录像" />}
              <Table size="small" sx={{
                "& .MuiTableCell-root": { py: 0.45, px: { xs: 0.75, sm: 1.5 } },
                "& .MuiTableHead-root .MuiTableCell-root": { py: 0.75 },
                "& .MuiTableCell-paddingCheckbox": { px: 0 },
                "& .MuiCheckbox-root": { p: 0.35 },
                "& .MuiIconButton-root": { p: 0.35 },
              }} aria-label="课堂资料库">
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
                    const dayScope: VideoSession = { id: `date:${day.id}`, title: day.title, videos: allDayVideos };
                    const { heading, date, fullDate } = videoDateHeading(day.title, allDayVideos, resolveWeek, termYear);
                    const dayExpanded = expanded.get(dayScope.id) ?? (!!query || status !== "all" || day.id === visibleDates[0]?.id || allDayVideos.some((video) => recordingKey(video) === activeKey));
                    return <Fragment key={day.id}>
                      <TableRow data-level="date" selected={dayVideos.length > 0 && dayVideos.every((v) => selected.has(recordingKey(v)))} sx={{ bgcolor: "action.hover" }}>
                        <TableCell colSpan={2}>
                          <Stack direction="row" alignItems="center" gap={0.5}>
                            {check(dayVideos, `选择日期 ${fullDate}`)}
                            <IconButton size="small" aria-label={`${dayExpanded ? "收起" : "展开"}日期 ${fullDate}`} aria-expanded={dayExpanded} onClick={() => toggleExpanded(dayScope.id, dayExpanded)}>{dayExpanded ? <ExpandMoreRoundedIcon /> : <ChevronRightRoundedIcon />}</IconButton>
                            <Box sx={{ minWidth: 0 }}>
                              <Stack direction="row" gap={0.75} alignItems="baseline" flexWrap="wrap">
                                <Button
                                  color="inherit"
                                  size="small"
                                  aria-expanded={dayExpanded}
                                  {...agentDock.referenceDragProps(dayLesson)}
                                  sx={{ p: 0, minWidth: 0, minHeight: 22, lineHeight: 1.3, fontSize: "0.9rem", fontWeight: 700, color: "text.primary", textAlign: "left", whiteSpace: "nowrap" }}
                                  onClick={(event) => {
                                    if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget)) toggleExpanded(dayScope.id, dayExpanded);
                                  }}
                                >
                                  {heading}
                                </Button>
                                <Typography variant="caption" color="text.secondary" title={fullDate} sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                                  {date && `${date} · `}{allDayVideos.length} 节
                                </Typography>
                                {dayVideos.length < allDayVideos.length && (
                                  <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>筛选命中 {dayVideos.length} 节</Typography>
                                )}
                              </Stack>
                            </Box>
                          </Stack>
                        </TableCell>
                        {generateTopics && <TableCell sx={{ maxWidth: 260 }}><Typography variant="body2" noWrap title={dayExpanded ? undefined : [...new Set(allDayVideos.map((video) => recordingTopic(video, topics)).filter(Boolean))].join("；") || undefined}>{dayExpanded ? "" : [...new Set(allDayVideos.map((video) => recordingTopic(video, topics)).filter(Boolean))].join("；") || "—"}</Typography></TableCell>}
                        {rowActions(dayScope, dayScope, undefined, dayLesson)}
                      </TableRow>
                      {dayExpanded && dayVideos.map((video) => {
                        const key = recordingKey(video);
                        const lesson = lessonHeadings.get(key);
                        const wholeLesson = lesson && lessonReference(lesson);
                        const sectionRef = recordingReference(video);
                        const section = allDayVideos.indexOf(video) + 1;
                        const isPlaying = key === activeKey;
                        const available = canPlayRecording(video, syncStatus);
                        const start = video.courseBeginTime.split(/[ T]/)[1]?.slice(0, 5);
                        const end = video.courseEndTime.split(/[ T]/)[1]?.slice(0, 5);
                        const timeRange = start ? [start, end].filter(Boolean).join("–") : "时间待确认";
                        const teacher = showTeacher ? video.userName?.trim() : undefined;
                        const materials = readyRecordingMaterials(video);
                        const videoInfo = [video.videoName, teacher, video.classroomName, `来源 ${sourceNames([video])}`, materials].filter(Boolean).join(" · ");
                        const topic = recordingTopic(video, topics);
                        return <Fragment key={key}>
                          {lesson && <TableRow data-level="lesson">
                            <TableCell colSpan={generateTopics ? 4 : 3}>
                              <Stack direction="row" alignItems="center" gap={0.75} className="section-indent">
                                <Typography variant="body2" fontWeight={700} {...agentDock.referenceDragProps(wholeLesson)}>
                                  {lesson.title} · {lesson.videos.length} 小节
                                </Typography>
                                {wholeLesson && <CanvasAgentReferenceButton label="引用整堂课到 Agents" onClick={() => agentDock.show(wholeLesson)} />}
                              </Stack>
                            </TableCell>
                          </TableRow>}
                          <TableRow data-level="recording" hover selected={isPlaying || selected.has(key)} aria-current={isPlaying || undefined}
                            sx={isPlaying ? { boxShadow: (theme) => `inset 3px 0 ${theme.palette.primary.main}` } : undefined}>
                            <TableCell colSpan={2}>
                              <Stack direction="row" alignItems="center" gap={0.75} className="section-indent" sx={{ pl: 1, borderLeft: "2px solid", borderColor: "divider" }}>
                                {check([video], `选择小节 ${video.videoName}`)}
                                <Box sx={{ minWidth: 0 }}>
                                  <Stack direction="row" alignItems="center" gap={0.75} flexWrap="wrap">
                                    <MuiLink
                                      component="button"
                                      type="button"
                                      underline={available ? "hover" : "none"}
                                      color={isPlaying ? "primary.main" : "inherit"}
                                      {...agentDock.referenceDragProps(sectionRef)}
                                      onClick={(event) => {
                                        if (!available) return;
                                        if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget)) play(dayScope, key);
                                      }}
                                      sx={{ fontSize: "0.875rem", fontWeight: isPlaying ? 700 : 500, textAlign: "left", whiteSpace: "nowrap", cursor: available ? "pointer" : "default" }}
                                    >
                                      第 {section} 节
                                    </MuiLink>
                                    {teacher && <Typography className="section-teacher" variant="caption" color="text.secondary" noWrap>{teacher}</Typography>}
                                    <Tooltip title={videoInfo} describeChild>
                                      <Typography tabIndex={0} variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{timeRange}</Typography>
                                    </Tooltip>
                                    {renderSyncBadges(video, dayScope)}
                                    {isPlaying && <Typography variant="caption" color="primary.main" fontWeight={600} sx={{ whiteSpace: "nowrap" }}>播放中</Typography>}
                                    {!available && <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>{[video.availabilityLabel || "暂不可播放", materials].filter(Boolean).join(" · ")}</Typography>}
                                  </Stack>
                                </Box>
                              </Stack>
                            </TableCell>
                            {generateTopics && <TableCell sx={{ maxWidth: 260 }}><Typography variant="body2" noWrap title={topic || undefined}>{topic || "—"}</Typography></TableCell>}
                            {rowActions({ ...dayScope, title: `${day.title}（第 ${section} 节）`, videos: [video] }, dayScope, key, sectionRef)}
                          </TableRow>
                        </Fragment>;
                      })}
                    </Fragment>;
                  })}
                  {!visible.length && <TableRow><TableCell colSpan={generateTopics ? 4 : 3}>
                    <Stack alignItems="center" justifyContent="center" spacing={1.25} sx={{ py: 7, minHeight: 200, textAlign: "center" }}>
                      <Box sx={{ width: 52, height: 52, borderRadius: "16px", display: "grid", placeItems: "center", color: "text.secondary", bgcolor: (theme) => alpha(theme.palette.primary.main, 0.06), "& svg": { fontSize: 26 } }}>
                        <SmartDisplayRoundedIcon />
                      </Box>
                      <Typography variant="body2" color="text.secondary">
                        {loading ? "正在读取课堂录像…" : !selectedCourse ? "选择课程，查看课堂录像和资料" : videos.length ? "没有匹配的课堂，请调整搜索或筛选" : "本课程暂无课堂录像"}
                      </Typography>
                      {!loading && <Typography variant="caption" color="text.disabled">
                        {!selectedCourse ? "可在上方课程下拉框中按学期选择课程。" : videos.length ? "可尝试清空搜索词或切换录像状态筛选。" : "若老师关闭了课程点播或课程未安排直录播，此处会保持为空。"}
                      </Typography>}
                      {!loading && !!videos.length && (query || status !== "all") && (
                        <Button size="small" onClick={() => { setQuery(""); setStatus("all"); }}>清除搜索和筛选</Button>
                      )}
                    </Stack>
                  </TableCell></TableRow>}
                </TableBody>
              </Table>
            </Box>
            {!!selected.size && <Stack direction={{ xs: "column", sm: "row" }} alignItems={{ sm: "center" }} gap={1} sx={{ position: "sticky", bottom: 0, zIndex: 5, pt: 2, pb: 0.5, bgcolor: "background.paper", borderTop: "1px solid", borderColor: "divider" }}>
              <Box sx={{ flex: 1 }}><Typography variant="body2">已选 {scopes.length} 堂课 · {selected.size} 小节</Typography>{hiddenSelected > 0 && <Typography variant="caption" color="text.secondary">其中 {hiddenSelected} 小节不在当前筛选结果中</Typography>}</Box>
              <Stack direction="row" gap={0.5} alignItems="center" flexWrap="wrap">
                <Button size="small" onClick={() => setSelected(new Set())}>清空选择</Button>
                {videoAction("播放", <PlayArrowRoundedIcon fontSize="small" />, () => play({
                  id: "selected", title: "所选录像", videos: scopes.flatMap((scope) => scope.videos),
                }), !scopes.some((scope) => scope.videos.some((video) => canPlayRecording(video, syncStatus))))}
                {videoAction("同步所选", <SyncRoundedIcon fontSize="small" />, () => openSync(
                  scopes.flatMap((scope) => scope.videos),
                ), !canSync)}
                {videoAction("下载…", <DownloadRoundedIcon fontSize="small" />, () => download(scopes))}
                {videoAction("AI 总结…", <AutoAwesomeRoundedIcon fontSize="small" />, () => summarize(scopes), !scopes.some((scope) => scope.videos.some(canSummarizeRecording)))}
              </Stack>
            </Stack>}
          </Stack>
        </CardContent>
      </Card>
      {!centerOnly && <Box><VideoLibraryTaskQueue /></Box>}
    </Stack>}
    {syncSelection && account && syncCourse && <VideoSyncDialog key={account + ":" + syncCourse.id} account={account} course={syncCourse}
      selected={syncSelection.videos} initialTarget={syncSelection.target} recordings={videos} activeVideo={activeVideo} topics={topics} dates={dateGroups.map(({ id, title, items }) => {
        const recordings = items.flatMap(({ session }) => session.videos)
          .sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity) - (recordingTime(b.courseBeginTime) ?? Infinity));
        const { heading, date } = videoDateHeading(title, recordings, resolveWeek, termYear);
        return { id, label: date ? `${heading} · ${date}` : heading, recordings };
      })} close={() => setSyncSelection(undefined)} visible={active} />}
    {active && cloudUploadScopes?.length && account && syncCourse ? <VideoCloudUploadDialog
      key={account + ":" + syncCourse.id} account={account} course={syncCourse} scopes={cloudUploadScopes} syncStatus={syncStatus}
      close={() => setCloudUploadScopes(undefined)} batchSync={(recordings) => openSync(recordings, "cloud")}
      onQueued={(count) => messageApi.success(`已加入 ${count} 个云盘上传任务，可在${centerOnly ? "任务中心" : "任务中心或下方任务列表"}查看进度`)} /> : null}
    <Menu disableScrollLock anchorEl={toolsAnchor} open={active && !!toolsAnchor} onClose={() => setToolsAnchor(null)}>
      <MenuItem onClick={() => { setAggregator(true); setToolsAnchor(null); }}>视频合成工具</MenuItem>
      <MenuItem disabled={!account || !syncCourse} onClick={() => void openSyncTarget("local")}>打开本地目录</MenuItem>
      <MenuItem disabled={!account || !syncCourse} onClick={() => void openSyncTarget("cloud")}>打开云盘</MenuItem>
    </Menu>
    <Dialog open={active && !!downloadScopes} onClose={() => { if (!exporting) setDownloadScopes(undefined); }} fullWidth maxWidth="sm">
      <DialogTitle>{singleDownload ? "下载小节资料" : `下载 ${downloadScopes?.length} 堂课 · ${downloadCount} 小节`}</DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2" color="text.secondary">{downloadScopes?.map((s) => s.title).join("；")}</Typography>
        <VideoMaterialCard kind="video" checked={exportOptions.video} onChange={(video) => setExportOptions((previous) => ({ ...previous, video }))}
          summary={exportOptions.video && selectedTracks.length ? `已选 ${selectedTracks.length} 个机位` : "按机位保存 MP4"}>
          {!trackAvailability && <LinearProgress aria-label="正在读取可用机位" />}
          {!!trackAvailability?.failed && <Alert severity="warning" action={<Button onClick={retryTracks}>重试</Button>}>
            {trackAvailability.failed} 小节的机位读取失败。{trackCount ? "可重试，或继续导出已选机位。" : "可重试，或取消勾选视频以导出其他资料。"}
          </Alert>}
          {trackAvailability && !trackCount && !trackAvailability.failed && <Typography variant="body2">所选录像暂无可用机位，可取消勾选视频以导出其他资料。</Typography>}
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
          <VideoProcessingOptions {...ffmpeg} offerDubbing={offerDubbing} dub={!!exportOptions.dubSilentTracks}
            onDub={(dubSilentTracks) => setExportOptions((previous) => ({ ...previous, dubSilentTracks }))}
            subtitleEmbed={exportOptions.subtitleEmbed ?? "none"} onSubtitleEmbed={(subtitleEmbed) => setExportOptions((previous) => ({ ...previous, subtitleEmbed }))} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="ppt" checked={exportOptions.ppt} onChange={(ppt) => setExportOptions((previous) => ({ ...previous, ppt }))}
          summary={canMergePpt && exportOptions.pptPerSession ? "每堂课一个 PDF" : "每小节一个 PDF"}>
          {canMergePpt && <WorkspaceSelect label="PPT 输出" size="small" value={exportOptions.pptPerSession ? "session" : "section"} onChange={(e) => setExportOptions((p) => ({ ...p, pptPerSession: e.target.value === "session" }))}><MenuItem value="session">每堂课一个 PDF</MenuItem><MenuItem value="section">每小节一个 PDF</MenuItem></WorkspaceSelect>}
          <VideoMaterialReadiness kind="ppt" recordings={downloadRecordings} />
          {singleDownload && !exportOptions.video && !exportOptions.subtitle && <Typography variant="caption" color="text.secondary">另存为可自定义 PDF 文件名和位置。</Typography>}
          {pptCleanupEnabled && <Alert
            severity="info"
            sx={{ alignItems: "center", "& .MuiAlert-action": { pt: 0 } }}
            action={<Button size="small" color="inherit" component={RouterLink} to="/settings?focus=ppt-cleanup" sx={{ whiteSpace: "nowrap" }}>前往设置</Button>}
          >已开启 PPT 页面清理，可在设置中关闭。</Alert>}
        </VideoMaterialCard>
        <VideoMaterialCard kind="subtitle" checked={exportOptions.subtitle} onChange={(subtitle) => setExportOptions((previous) => ({ ...previous, subtitle }))}
          summary="SRT 和阅读文本">
          <Typography variant="body2">{singleDownload ? "SRT 字幕和阅读文本。" : "每小节一个 SRT，每堂课一份阅读文本。"}</Typography>
          <VideoMaterialReadiness kind="subtitle" recordings={downloadRecordings} />
          {singleDownload && !exportOptions.video && !exportOptions.ppt && <Typography variant="caption" color="text.secondary">另存为仅保存 SRT，可自定义文件名和位置。</Typography>}
        </VideoMaterialCard>
        <Typography variant="caption" color="text.secondary">所选根目录下按“学期 → 课程 → 资料类型 → 课堂”归档，同名文件自动编号。缺失资料见任务结果。</Typography>
      </Stack></DialogContent>
      <DialogActions sx={{ flexWrap: "wrap", gap: 1 }}>
        <Button startIcon={<SyncRoundedIcon />} endIcon={<ArrowForwardRoundedIcon sx={{ fontSize: 15 }} />} sx={{ mr: "auto" }} disabled={exporting || !account || !syncCourse} onClick={() => {
          openSync(downloadScopes?.flatMap((scope) => scope.videos) ?? []);
          setDownloadScopes(undefined);
        }}>同步到本地或云盘</Button>
        <Button disabled={exporting} onClick={() => setDownloadScopes(undefined)}>取消</Button>
        <Button variant="outlined" disabled={exporting || !canDownload} onClick={saveAsDownload}>另存为</Button>
        <Button variant="contained" disabled={exporting || !canDownload} onClick={() => void submitDownload()}>{exporting ? "正在加入队列…" : "下载"}</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={active && cacheListOpen} onClose={() => setCacheListOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle>本课程的已保存总结</DialogTitle>
      <DialogContent><Stack spacing={2}>
        <Typography variant="caption" color="text.secondary">每条记录列出当时选择的小节；重新生成可采用最新资料。</Typography>
        {courseSummaries.map((entry) => <Box key={entry.key} sx={{ borderBottom: 1, borderColor: "divider", pb: 2 }}>
          <Typography variant="subtitle2" sx={{ overflowWrap: "anywhere" }}>{entry.title}</Typography>
          <Typography variant="caption" color="text.secondary">{entry.provider ? EXTERNAL_AGENT_NAMES[entry.provider] : "Canvas Agent"} · {entry.organization === "combined" ? "综合总结" : "逐堂总结"} · 保存于 {new Date(entry.savedAt).toLocaleString("zh-CN")}</Typography>
          <VideoSummaryScope scopes={entry.scopes} />
          <Button onClick={() => restoreSummary(entry)}>查看总结</Button>
        </Box>)}
      </Stack></DialogContent>
      <DialogActions><Button onClick={() => setCacheListOpen(false)}>关闭</Button></DialogActions>
    </Dialog>
    <Dialog open={active && aggregator} onClose={() => setAggregator(false)} maxWidth="lg" fullWidth><DialogTitle><Stack direction="row" justifyContent="space-between">视频合成工具<Button onClick={() => setAggregator(false)}>关闭</Button></Stack></DialogTitle><DialogContent>{active && aggregator && <VideoAggregator course={selectedCourse ? downloadCourseContext(selectedCourse) : undefined} />}</DialogContent></Dialog>
  </CanvasAgentDock></BasicLayout>;
}
