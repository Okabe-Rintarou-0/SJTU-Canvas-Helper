import PageActivity from "../components/page_activity";
import { courseTitle } from "../lib/course_terms";
import { VideoCourseBridge, PaneCourse, SplitDock, type OpenRecording } from "../lib/split_context";
import WorkspaceSelect from "../components/workspace_select";
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Link as RouterLink } from "react-router-dom";
import { useMediaQuery, useTheme, Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, MenuItem, Stack, Typography } from "@mui/material";
import CourseDirectory from "../components/course_directory";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import VideoProcessingOptions from "../components/video_dubbing_option";
import VideoMaterialCard, { VideoMaterialReadiness } from "../components/video_material_card";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import BasicLayout from "../components/layout";
import CanvasAgentDock from "../components/canvas_agent_dock";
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
import { canPlayRecording, subscribeVideoSync, videoSyncKeys, type PlaybackSource, type VideoSyncStatus, type VideoSyncTarget } from "../lib/video_sync";
import VideoLivePanel from "../components/video_live_panel";
import VideoLearningWorkspace from "../components/video_learning_workspace";
import VideoSummaryScope from "../components/video_summary_scope";
import { useCourses, useConfigSelector } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import { compareVideoCourses, loadVideoCourse, mergeVideoCourses, shouldShowLivePanel, standardVideoTerm, videoCourseKey, type VideoCourseOption } from "../lib/video_courses";
import { canSummarizeRecording, formatVideoTimestamp, groupVideoSessions, groupSessionsByDate, readyRecordingMaterials, recordingKey, recordingMaterialAvailability, recordingTime, recordingTrackLabel, selectedSessionScopes, toggleRecordings, type VideoExportOptions, type VideoSession } from "../lib/video_library";
import { videoErrorMessage } from "../lib/video_errors";
import { enqueueVideoExports, saveRecordingMaterial } from "../lib/video_library_tasks";
import { readSummaryCache, summaryAccount, summaryCourseKey, type VideoSummaryCache } from "../lib/video_summary_cache";
import type { AccountInfo, CanvasVideo, Course } from "../lib/model";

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
  const [liveLink, setLiveLink] = useState<string>();
  const [playback, setPlayback] = useState<"live" | "recording">("recording");
  const workspaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => { let cancelled = false; void invoke<AccountInfo>("read_account_info").then((info) => { if (!cancelled) setAccount(info.current_account); }).catch(() => {}); return () => { cancelled = true; }; }, [refresh]);
  const [space, setSpace] = useState<Course[]>([]);
  const courses = useMemo(() => mergeVideoCourses(canvas.data, space), [canvas.data, space]);
  const bridge = useContext(VideoCourseBridge);
  const companion = useContext(PaneCourse);
  const [courseKey, setCourseKey] = useState<string | undefined>(() =>
    companion && companion.selectedCourseId > 0 ? videoCourseKey(companion.selectedCourseId) : undefined);
  const selectedCourse = courseKey ? courses.find((course) => videoCourseKey(course.canvasId, course.teachingClassId) === courseKey
    || videoCourseKey(undefined, course.teachingClassId) === courseKey) : undefined;
  const courseId = selectedCourse?.id;
  useEffect(() => {
    if (active && bridge && !companion) bridge.current = selectedCourse?.canvasId;
  }, [active, bridge, companion, selectedCourse?.canvasId]);
  const canvasCourseKey = videoCourseKey(selectedCourse?.canvasId);
  const spaceCourseKey = videoCourseKey(undefined, selectedCourse?.teachingClassId);
  const isCurrentCourseSummary = useCallback((namespace: string) => {
    const key = summaryCourseKey(namespace);
    return !!account && summaryAccount(namespace) === account && !!key && (key === canvasCourseKey || key === spaceCourseKey);
  }, [account, canvasCourseKey, spaceCourseKey]);
  const courseSummaries = useMemo(() => cachedSummaries.filter((entry) => isCurrentCourseSummary(entry.namespace)), [cachedSummaries, isCurrentCourseSummary]);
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
  const liveOpen = !!showLive && playback === "live";
  const scopes = useMemo(() => selectedSessionScopes(sessions, selected), [sessions, selected]);
  const visible = useMemo(() => sessions.flatMap((session) => {
    const matching = session.videos.filter((video) => {
      const matchesQuery = `${session.title} ${video.videoName} ${video.courseBeginTime} ${recordingTopic(video, topics) ?? ""}`.toLowerCase().includes(query.trim().toLowerCase());
      return matchesQuery && (status === "all" || (status === "ready" ? canPlayRecording(video, syncStatus) : !canPlayRecording(video, syncStatus)));
    });
    return matching.length ? [{ session, matching }] : [];
  }), [sessions, query, status, topics, syncStatus]);
  const visibleVideos = visible.flatMap((item) => item.matching);
  const visibleKeys = new Set(visibleVideos.map(recordingKey));
  const hiddenSelected = [...selected].filter((key) => !visibleKeys.has(key)).length;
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

  useEffect(() => {
    if (active && player?.nonce) workspaceRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, player?.nonce]);

  const changeCourse = useCallback((id: number) => {
    const next = id === -1 ? undefined : id;
    if (next === courseId) return;
    const course = courses.find((option) => option.id === next);
    recordingRequests.current = undefined;
    setCourseKey(videoCourseKey(course?.canvasId, course?.teachingClassId)); setVideos([]); setSelected(new Set()); setExpanded(new Map());
    setQuery(""); setStatus("all"); setPlayer(undefined); setLiveLink(undefined); setPlayback("recording"); setLoadError("");
    setCacheListOpen(false);
  }, [courses, courseId]);
  useEffect(() => {
    if (!active || pathname !== "/video" || !linkedCourseKey || linkedRecording || linkedLesson || !locationKey ||
        openedReference.current === locationKey) return;
    const course = courses.find(item => linkedCanvasId ? item.canvasId === linkedCanvasId : item.teachingClassId === linkedSpaceId);
    if (!course) return;
    openedReference.current = locationKey;
    changeCourse(course.id);
    if (params.get("live") === "1") {
      setPlayer(undefined);
      setLiveLink(locationKey);
      setPlayback("live");
    } else setPlayback("recording");
  }, [active, pathname, linkedCourseKey, linkedCanvasId, linkedSpaceId, params, linkedRecording, linkedLesson, locationKey, courses, changeCourse]);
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
  const split = !!useContext(SplitDock);
  const floatingDock = useMediaQuery(useTheme().breakpoints.down("lg"));
  const seekAgentCitation = useCallback<OpenRecording>((reference) => {
    // A floating drawer can obscure the main player. Use the in-drawer reader
    // there, or when the recording belongs to another course.
    const timeMs = reference.kind === "video" ? reference.timeMs : undefined;
    if (!active || (floatingDock && !split && timeMs == null)) return false;
    const targets = reference.kind === "videoLesson" ? reference.recordings : [reference];
    const matches = targets.filter(({ scope, recordingKey: key }) => {
      const currentId = scope.source === "canvas" ? selectedCourse?.canvasId : selectedCourse?.teachingClassId;
      return currentId === scope.id || linkedLesson?.some(target =>
        target.recordingKey === key && courseScopeKey(target.scope) === courseScopeKey(scope))
        || (linkedRecording === key && (scope.source === "canvas" ? linkedCanvasId : linkedSpaceId) === scope.id);
    });
    const referenced = (video: CanvasVideo) => matches.some(target => videoSyncKeys(video).includes(target.recordingKey));
    const current = player?.session.videos.find(video => recordingKey(video) === (activeRecordingKey || player.key));
    if (player && current && referenced(current) && timeMs == null) {
      setPlayback("recording");
      workspaceRef.current?.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    const inSession = player?.session.videos.find(referenced);
    if (player && inSession) {
      setPlayback("recording");
      setPlayer({ ...player, key: recordingKey(inSession), seconds: (timeMs ?? 0) / 1000, nonce: crypto.randomUUID() });
      return true;
    }
    const target = sessions.find(session => session.videos.some(referenced));
    const recording = target?.videos.find(referenced);
    if (!target || !recording) return false;
    play(target, recordingKey(recording), (timeMs ?? 0) / 1000);
    return true;
  }, [active, floatingDock, split, activeRecordingKey, linkedCanvasId, linkedLesson, linkedRecording, linkedSpaceId, play, player, selectedCourse, sessions]);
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
  const toggleExpanded = (id: string, currentlyExpanded: boolean) => setExpanded((previous) => new Map(previous).set(id, !currentlyExpanded));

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
      label: [selectedCourse && courseTitle(selectedCourse.name), lesson.title].filter(Boolean).join(" · ") };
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
    agentDock.showVideoSummaryForRecordings(references, selectedCourse?.canvasId, {
      draftInstruction: summaryPrompt.trim() || undefined, draftGenerateVideoTopics: generateTopics,
    });
  };
  const learningPanels = <Box ref={workspaceRef} sx={{ scrollMarginTop: "64px", minWidth: 0 }}>
        {player && <VideoLibraryPlayer course={player.course} account={account} syncStatus={syncStatus} initialSource={player.source} visible={active} onTopicChange={updateTopic}
          onActiveChange={setActiveRecordingKey} session={player.session} initialKey={player.key} seconds={player.seconds}
          seekRequest={player.nonce} onClose={() => setPlayer(undefined)} onAsk={askAtPlaybackPoint}
          recordingReference={recordingReference} onOpenProofread={agentDock.selectConversation}
          onDownload={player.course ? (video, track) => download([{ id: recordingKey(video), title: video.videoName, videos: [video] }], undefined, track, player.course) : undefined}
          onSummarize={(video) => summarize([{ ...player.session, id: recordingKey(video), title: `${player.session.title} · ${video.courseBeginTime?.slice(11, 16) || video.videoName}`, videos: [video] }])} />}
      </Box>;
  const syncCourse = selectedCourse ? downloadCourseContext(selectedCourse) : undefined;
  const activeKey = player ? activeRecordingKey || player.key : undefined;
  const activeVideo = player?.session.videos.find((video) => recordingKey(video) === activeRecordingKey)
    ?? player?.session.videos.find((video) => recordingKey(video) === player.key);
  const showSyncError = (error: unknown) => messageApi.error(videoErrorMessage(error));
  const onRefresh = () => { setRefresh((value) => value + 1); void canvas.mutate(); };
  const refreshing = loading || courseLoading || login === "checking";
  const canSync = !!account && !!syncCourse;
  const syncButton = <Button size="small" variant="contained" disabled={!canSync || !videos.length}
    onClick={() => openSync(videos.filter((video) => selected.has(recordingKey(video))))}>同步</Button>;
  const renderSyncBadges = (video: CanvasVideo, scope: VideoSession) =>
    <VideoSyncBadges assets={syncStatus[recordingKey(video)]} play={(source) => play(scope, recordingKey(video), 0, source)} onError={showSyncError} />;
  return <BasicLayout contentKey="video-workspace" scrollKey={liveOpen ? courseKey + ":live" : courseKey ?? "directory"}>
    <CanvasAgentDock {...agentDock} courses={canvas.data} onVideoCitation={seekAgentCitation}
    priorityCourseId={selectedCourse?.canvasId}>
    {contextHolder}
    {(linkedRecording || linkedLesson) && linkedCourseKey && openedReference.current !== locationKey &&
      (linkedVideo?.error || linkedLessonResult?.error ? <Alert severity="error">无法打开引用录像。{linkedVideo?.error ?? linkedLessonResult?.error}</Alert>
        : <LinearProgress aria-label="正在打开引用录像" />)}
    {!!linkedLessonResult?.data?.unavailable && <Alert severity="warning">有 {linkedLessonResult.data.unavailable} 个小节暂时无法打开。</Alert>}
    <Stack spacing={2}>
      <VideoLearningWorkspace
        onBackToCourses={() => changeCourse(-1)}
        timeline={modernWorkspace}
        directory={!selectedCourse && login === "ready" && !!courses.length &&
          <CourseDirectory courses={courses} onSelect={changeCourse} getCourseKeys={videoFavoriteKeys} />}
        course={selectedCourse}
        resolveWeek={resolveWeek}
        courseSelect={<CourseSelect asTitle courses={courses} value={courseId} onChange={changeCourse}
          compareCourses={compareVideoCourses} getCourseKeys={videoFavoriteKeys} disabled={login !== "ready"} />}
        topics={topics} sessions={sessions} visible={visible} selected={selected} scopes={scopes} hiddenSelected={hiddenSelected} expanded={expanded}
        query={query} status={status} loading={loading} refreshing={refreshing}
        onQuery={setQuery} onStatus={setStatus} onRefresh={onRefresh}
        onToggle={(items) => setSelected((previous) => toggleRecordings(previous, items))} onExpand={toggleExpanded}
        onClear={() => setSelected(new Set())} onKeepVisible={() => setSelected((previous) => new Set([...previous].filter((key) => visibleKeys.has(key))))}
        syncBadges={renderSyncBadges} syncStatus={syncStatus} canSync={canSync}
        onPlay={play} onSync={openSync} onUploadCloud={(videos) => setCloudUploadScopes(selectedSessionScopes(sessions, new Set(videos.map(recordingKey))))} onDownload={download} onSummarize={summarize}
        referenceDock={agentDock} recordingReference={recordingReference} lessonReference={lessonReference}
        workspace={player ? learningPanels : null} playbackSections={player?.session.videos.length ?? 0} activeKey={activeKey} activeVideo={activeVideo}
        activeSection={player && activeVideo && player.session.videos.length > 1 ? player.session.videos.indexOf(activeVideo) + 1 : undefined}
        alerts={<>
          {refreshing && <PageActivity label={loading ? "正在读取录像" : login === "checking" ? "检查视频登录" : "正在同步视频课程"} />}
          {login === "required" && <Alert severity="info" action={<Button component={RouterLink} to="/settings">前往设置</Button>}>Canvas Token 登录失败，额外登录态也不可用。请检查 Token，或前往设置扫码登录后刷新重试。</Alert>}
          {courseError && <Alert severity="warning">视频空间课程读取失败：{courseError}。其他来源仍可使用。</Alert>}
          {!liveOpen && loadError && <Alert severity="error">读取录像失败：{loadError}</Alert>}
          {!liveOpen && historyError && <Alert severity="warning">{historyError}</Alert>}
          {!liveOpen && topicError && <Alert severity="warning">{topicError}</Alert>}
        </>}
        sync={selectedCourse && syncButton}
        tools={courseSummaries.length ? <Button size="small" onClick={() => setCacheListOpen(true)}>
          课堂总结 · {courseSummaries.length}
        </Button> : null}
        liveOpen={liveOpen}
        live={showLive && selectedCourse && <VideoLivePanel key={selectedCourse.id} enabled={login === "ready"} visible={active}
          canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh}
          playback={playback} joinKey={liveLink} onModeChange={mode => {
            setLiveLink(undefined);
            if (mode === "live") setPlayer(undefined);
            setPlayback(mode);
          }} />}
      />
      {!centerOnly && <Box><VideoLibraryTaskQueue /></Box>}
    </Stack>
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
        <Button color="inherit" disabled={exporting} sx={{ mr: "auto" }} onClick={() => {
          setDownloadScopes(undefined);
          setAggregator(true);
        }}>合成已有视频</Button>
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
