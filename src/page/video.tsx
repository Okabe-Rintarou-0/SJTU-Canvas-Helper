import { usePageContext } from "../lib/page_agent_context";
import type { ClassClip } from "../lib/class_audio";
import { DownloadIcon, SyncIcon } from "../lib/action_icons";
import PageActivity from "../components/page_activity";
import { courseTitle } from "../lib/course_terms";
import { PaneCourse, type OpenRecording } from "../lib/split_context";
import WorkspaceSelect from "../components/workspace_select";
import { useSyncExternalStore, useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Link as RouterLink } from "react-router-dom";
import { Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, MenuItem, Stack, Typography } from "@mui/material";
import CourseDirectory from "../components/course_directory";
import { Film } from "lucide-react";
import { lastMaterials, rememberMaterials } from "../lib/video_export_preferences";
import VideoProcessingOptions from "../components/video_dubbing_option";
import { useExportScope } from "../lib/use_export_scope";
import VideoTransferDialog from "../components/video_export_scope";
import VideoMaterialCard, { TrackCheck, VideoMaterialReadiness } from "../components/video_material_card";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import BasicLayout from "../components/layout";
import CanvasAgentDock from "../components/canvas_agent_dock";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import { EXTERNAL_AGENT_NAMES } from "../lib/external_agents";
import CourseSelect from "../components/course_select";
import { CompositionTrack } from "../components/video_composition";
import { NotebookText } from "lucide-react";
import VideoAggregator from "../components/video_aggregator";
import VideoLibraryPlayer from "../components/video_library_player";
import { loadAcademicCalendar, type AcademicCalendar } from "../lib/academic_calendar";
import { videoDateHeading, videoTermYear, videoWeekResolver } from "../lib/video_weeks";
import VideoSyncDialog from "../components/video_sync_dialog";
import VideoCloudUploadDialog from "../components/video_cloud_upload_dialog";
import { useVideoTrackAvailability, withTimeout } from "../lib/use_video_track_availability";
import VideoSyncBadges from "../components/video_sync_badges";
import { canPlayRecording, subscribeVideoSync, videoSyncKeys, type PlaybackSource, type VideoSyncStatus } from "../lib/video_sync";
import VideoLivePanel from "../components/video_live_panel";
import VideoLearningWorkspace from "../components/video_learning_workspace";
import { canvasAgentSession, summarizedRecordings, type AgentConversation } from "../lib/canvas_agent_session";
import { useCourses, useConfigSelector } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import { compareVideoCourses, loadVideoCourse, mergeVideoCourses, shouldShowLivePanel, standardVideoTerm, videoCourseKey, type VideoCourseOption } from "../lib/video_courses";
import { canSummarizeRecording, groupVideoSessions, groupSessionsByDate, readyRecordingMaterials, recordingKey, recordingMaterialAvailability, recordingTime, recordingTrackLabel, selectedSessionScopes, toggleRecordings, type VideoExportOptions, type VideoSession } from "../lib/video_library";
import { videoErrorMessage } from "../lib/video_errors";
import { enqueueVideoExports, saveRecordingMaterial } from "../lib/video_library_tasks";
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
  const pptCleanupEnabled = useConfigSelector((state) => state.config.data?.experimental_ppt_cleanup === true);
  const attendance = useConfigSelector(state => state.config.data?.experimental_attendance);
  const generateTopics = useConfigSelector((state) => state.config.data?.experimental_video_topics ?? true);
  const defaults = useConfigSelector(state => state.config.data?.video_composition ?? undefined);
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
  const conversations = useSyncExternalStore(canvasAgentSession.subscribe, () => canvasAgentSession.getSnapshot().conversations);
  const historyError = useSyncExternalStore(canvasAgentSession.subscribe, () => canvasAgentSession.getSnapshot().historyError);
  useEffect(() => { if (active && account) void canvasAgentSession.loadHistory(); }, [active, account]);
  const [cacheListOpen, setCacheListOpen] = useState(false);
  const [summaryFilter, setSummaryFilter] = useState<Set<string>>();
  const [activeRecordingKey, setActiveRecordingKey] = useState<string>();
  const [liveLink, setLiveLink] = useState<string>();
  const [playback, setPlayback] = useState<"live" | "recording">("recording");
  const workspaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => { let cancelled = false; void invoke<AccountInfo>("read_account_info").then((info) => { if (!cancelled) setAccount(info.current_account); }).catch(() => {}); return () => { cancelled = true; }; }, [refresh]);
  const [space, setSpace] = useState<Course[]>([]);
  const courses = useMemo(() => mergeVideoCourses(canvas.data, space), [canvas.data, space]);

  const companion = useContext(PaneCourse);
  const [courseKey, setCourseKey] = useState<string | undefined>(() =>
    companion && companion.selectedCourseId > 0 ? videoCourseKey(companion.selectedCourseId) : undefined);
  const selectedCourse = courseKey ? courses.find((course) => videoCourseKey(course.canvasId, course.teachingClassId) === courseKey
    || videoCourseKey(undefined, course.teachingClassId) === courseKey) : undefined;
  const courseId = selectedCourse?.id;
  const selectCourse = companion?.setSelectedCourseId;
  useEffect(() => {
    if (active && (!courseKey || selectedCourse)) selectCourse?.(selectedCourse?.canvasId ?? -1);
  }, [active, selectCourse, courseKey, selectedCourse]);
  const { courseSummaries, summariesByRecording } = useMemo(() => {
    const index = new Map<string, Set<AgentConversation>>();
    const entries = conversations.flatMap(chat => {
      if (!selectedCourse) return [];
      const keys = new Set(summarizedRecordings(chat).filter(({ scope }) =>
        scope.id === (scope.source === "videoSpace" ? selectedCourse.teachingClassId : selectedCourse.canvasId)
      ).map(({ recordingKey }) => recordingKey));
      if (!keys.size) return [];
      for (const key of keys) {
        const matches = index.get(key) ?? new Set<AgentConversation>();
        matches.add(chat);
        index.set(key, matches);
      }
      return [{ chat, count: keys.size }];
    });
    return { courseSummaries: entries, summariesByRecording: index };
  }, [conversations, selectedCourse]);
  const [login, setLogin] = useState<"checking" | "ready" | "required">("checking");
  const [courseLoading, setCourseLoading] = useState(false);
  const [courseError, setCourseError] = useState("");
  const [videos, setVideos] = useState<CanvasVideo[]>([]);
  const recordingRequests = useRef<{ courseId: number; refresh: number; requests: Map<string, Promise<CanvasVideo[]>> }>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [syncStatusState, setSyncStatus] = useState<{ account: string; status: VideoSyncStatus }>();
  const syncStatus = useMemo(() => account && syncStatusState?.account === account ? syncStatusState.status : {}, [account, syncStatusState]);
  const [syncSelection, setSyncSelection] = useState<CanvasVideo[]>();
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
  const [downloadSource, setDownloadScopes] = useState<VideoSession[]>();
  const { scopes: downloadScopes, excluded, setExcluded } = useExportScope(downloadSource);
  const ffmpeg = useVideoFfmpeg(active && !!downloadScopes);
  const [downloadCourse, setDownloadCourse] = useState<DownloadCourse>();
  const [exporting, setExporting] = useState(false);
  const [downloadRoot, setDownloadRoot] = useState<string>();
  const [coursePath, setCoursePath] = useState<string>();
  useEffect(() => {
    setCoursePath(undefined);
    if (!downloadRoot || !downloadCourse || !downloadSource) return;
    let current = true;
    void downloadDirectory("course", downloadCourse, downloadRoot).then(path => {
      if (current) setCoursePath(path);
    }).catch(() => { if (current) setCoursePath(downloadRoot); });
    return () => { current = false; };
  }, [downloadCourse, downloadRoot, downloadSource]);
  const [directoryError, setDirectoryError] = useState("");
  useEffect(() => {
    if (!downloadSource) return;
    let current = true;
    void downloadDirectory("root").then(path => {
      if (current) setDownloadRoot(previous => previous ?? path);
    }, error => { if (current) setDirectoryError(videoErrorMessage(error)); });
    return () => { current = false; };
  }, [downloadSource]);
  const [exportOptions, setExportOptions] = useState<VideoExportOptions>({ video: true, ppt: false, subtitle: false, pptPerSession: true, tracks: "all" });
  const probe = useVideoTrackAvailability(exportOptions.video ? downloadScopes : undefined);
  const trackAvailability = probe.availability;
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
  const transferDates = useMemo(() => dateGroups.map(({ id, title, items }) => {
    const recordings = items.flatMap(({ session }) => session.videos)
      .sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity) - (recordingTime(b.courseBeginTime) ?? Infinity));
    const { heading, date } = videoDateHeading(title, recordings, resolveWeek, termYear);
    return { id, label: date ? heading + " · " + date : heading, recordings };
  }), [dateGroups, resolveWeek, termYear]);
  const labels = useMemo(() => new Map(transferDates.flatMap(({ label, recordings }) =>
    recordings.map((video, i) => [recordingKey(video), { day: label, section: i + 1 }] as const))), [transferDates]);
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
    const first = recordings.find(item => recordingKey(item) === linkedRecording) ?? recordings.find(isPlayable) ?? recordings[0];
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
  }, [changeCourse, courseId, courseKey, courses, linkedCourseKey, linkedRecording, linkedMilliseconds, linkedTitle, linkedLessonResult?.data, linkedVideo?.data, locationKey]);
  const play = useCallback((session: VideoSession, key?: string, seconds = 0, source?: PlaybackSource) => {
    const video = key ? session.videos.find((v) => recordingKey(v) === key) : session.videos.find((video) => canPlayRecording(video, syncStatus));
    if (!video) { messageApi.info("本堂课暂无可播放录像"); return; }
    setPlayback("recording");
    setPlayer({ session, key: recordingKey(video), seconds, source, nonce: crypto.randomUUID(), course: selectedCourse ? downloadCourseContext(selectedCourse) : undefined });
  }, [messageApi, selectedCourse, syncStatus]);
  const seekAgentCitation = useCallback<OpenRecording>((reference) => {
    const timeMs = reference.kind === "video" ? reference.timeMs : undefined;
    if (!active) return false;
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
  }, [active, activeRecordingKey, linkedCanvasId, linkedLesson, linkedRecording, linkedSpaceId, play, player, selectedCourse, sessions]);
  const download = (next: VideoSession[], kind?: "ppt" | "subtitle", track?: number, course = selectedCourse ? downloadCourseContext(selectedCourse) : undefined) => {
    setExcluded(new Set());
    setDownloadRoot(undefined);
    setDirectoryError("");
    setDownloadScopes(next); setDownloadCourse(course);
    const saved = lastMaterials("local");
    setExportOptions((previous) => ({
      ...previous, ...saved, composition: undefined, transcribeMissing: false, tracks: track ? [track] : "all", dubSilentTracks: false, subtitleEmbed: "none",
      ...(!next.some((scope) => scope.videos.some(isPlayable)) && {
        video: false,
        ppt: next.some((scope) => scope.videos.some((v) => recordingMaterialAvailability(v, "ppt") === "ready")) || saved.ppt,
        subtitle: next.some((scope) => scope.videos.some((v) => recordingMaterialAvailability(v, "subtitle") === "ready")) || saved.subtitle,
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
  const allUnconfirmed = !!trackAvailability?.failed && !trackCount && exportOptions.tracks === "all";
  const canDownload = downloadCount > 0 && (exportOptions.video || exportOptions.ppt || exportOptions.subtitle || !!exportOptions.composition)
    && (!exportOptions.composition || ffmpeg.available === true)
    && (!exportOptions.video || (!!trackAvailability && !trackAvailability.loading && (allUnconfirmed || selectedTracks.length > 0 || !!exportOptions.composition)));
  const chooseRoot = async () => {
    const directory = await open({ directory: true, multiple: false, title: "选择本次下载根目录", defaultPath: downloadRoot });
    if (typeof directory === "string" && directory) {
      setDownloadRoot(directory);
      setDirectoryError("");
    }
  };
  const submitDownload = async () => {
    if (!downloadScopes || !downloadCourse || exporting || !canDownload || !downloadRoot) return;
    setExporting(true);
    try {
      const options: VideoExportOptions = {
        ...exportOptions,
        video: exportOptions.video && (selectedTracks.length > 0 || allUnconfirmed),
        tracks: exportOptions.tracks === "all" ? "all" : selectedTracks,
        dubSilentTracks: offerDubbing && ffmpeg.available === true && !!exportOptions.dubSilentTracks,
        subtitleEmbed: exportOptions.video && ffmpeg.available === true ? exportOptions.subtitleEmbed : "none",
      };
      const count = await enqueueVideoExports(downloadScopes, options, downloadRoot, downloadCourse);
      if (options.video || options.ppt || options.subtitle) rememberMaterials("local", options);
      messageApi.success(`已加入 ${count} 个导出任务，可在任务中心查看进度`); setDownloadScopes(undefined);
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
  const canNameSingle = singleDownload && !exportOptions.composition && !exportOptions.video && exportOptions.ppt !== exportOptions.subtitle
    && !(exportOptions.subtitle && exportOptions.transcribeMissing);
  const restoreSummary = (entry: AgentConversation) => {
    agentDock.selectConversation(entry.id);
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
  const askAtPlaybackPoint = (video: CanvasVideo, timeMs: number, clip?: ClassClip) => {
    const key = recordingKey(video);
    const source = video.source === "videoSpace" ? "videoSpace" : "canvas";
    const linkedId = linkedRecording === key ? (source === "canvas" ? linkedCanvasId : linkedSpaceId) : undefined;
    const target = recordingTarget(video) ?? linkedLesson?.find((recording) => recording.recordingKey === key)
      ?? (linkedId ? { scope: { source, id: linkedId }, recordingKey: key } : undefined);
    if (!target) return false;
    return agentDock.askAboutVideo({ ...target, kind: "video", timeMs,
      id: `ui-video-point-${courseScopeKey(target.scope)}-${key}-${timeMs}`,
      label: video.videoName || video.courseBeginTime || "课堂录像",
      ...(target.scope.source === "videoSpace" && selectedCourse?.canvasId && { canvasCourseId: selectedCourse.canvasId }),
    }, clip);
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
  usePageContext(selectedCourse ? { courseId: selectedCourse.canvasId } : undefined);
  const activeKey = player ? activeRecordingKey || player.key : undefined;
  const activeVideo = player?.session.videos.find((video) => recordingKey(video) === activeRecordingKey)
    ?? player?.session.videos.find((video) => recordingKey(video) === player.key);
  const showSyncError = (error: unknown) => messageApi.error(videoErrorMessage(error));
  const onRefresh = () => { setRefresh((value) => value + 1); void canvas.mutate(); };
  const refreshing = loading || courseLoading || login === "checking";
  const canSync = !!account && !!syncCourse;
  const syncButton = <Button startIcon={<SyncIcon size={16} />} size="small" variant="contained" disabled={!canSync || !videos.length}
    onClick={() => setSyncSelection(videos.filter((video) => selected.has(recordingKey(video))))}>同步</Button>;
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

        summaryMarker={(recordings, collapsed) => {
          const matches = new Set(recordings.flatMap(video => videoSyncKeys(video).flatMap(key => [...(summariesByRecording.get(key) ?? [])])));
          if (!matches.size) return null;
          const entries = [...matches];
          const title = entries.length === 1 ? entries[0].title : entries.length + " 份相关总结";
          return <Button size="small" title={title} aria-label={"查看总结 · " + title}
            sx={{ minWidth: 0, px: .75, py: .25, gap: .5, bgcolor: "action.selected", fontSize: 12 }}
            onClick={() => {
              if (entries.length === 1) restoreSummary(entries[0]);
              else { setSummaryFilter(new Set(entries.map(entry => entry.id))); setCacheListOpen(true); }
            }}>
            <NotebookText size={14}/>{collapsed && "总结"}{entries.length > 1 && entries.length}
          </Button>;
        }}
        syncBadges={renderSyncBadges} syncStatus={syncStatus} canSync={canSync}
        onPlay={play} onUploadCloud={(videos) => setCloudUploadScopes(selectedSessionScopes(sessions, new Set(videos.map(recordingKey))))} onDownload={download} onSummarize={summarize}
        referenceDock={agentDock} recordingReference={recordingReference} lessonReference={lessonReference}
        workspace={player ? learningPanels : null} playbackSections={player?.session.videos.length ?? 0} activeKey={activeKey} activeVideo={activeVideo}
        activeSection={player && activeVideo && player.session.videos.length > 1 ? player.session.videos.indexOf(activeVideo) + 1 : undefined}
        alerts={<>
          {refreshing && <PageActivity label={loading ? "正在读取录像" : login === "checking" ? "检查视频登录" : "正在同步视频课程"} />}
          {login === "required" && <Alert severity="info" action={<Button component={RouterLink} to="/settings?focus=login">扫码登录</Button>}>Canvas Token 登录失败，额外登录态也不可用。请检查 Token 或扫码登录后刷新。</Alert>}
          {courseError && <Alert severity="warning">视频空间课程读取失败：{courseError}。其他来源仍可使用。</Alert>}
          {!liveOpen && loadError && <Alert severity="error">读取录像失败：{loadError}</Alert>}
          {!liveOpen && historyError && <Alert severity="warning">{historyError}</Alert>}
          {!liveOpen && topicError && <Alert severity="warning">{topicError}</Alert>}
        </>}
        sync={selectedCourse && syncButton}
        tools={selectedCourse && <>
          <Button size="small" color="inherit" startIcon={<Film size={15} />} onClick={() => setAggregator(true)}>视频合成</Button>
        </>}
        liveOpen={liveOpen}
        live={showLive && selectedCourse && <VideoLivePanel attendance={attendance} key={selectedCourse.id} enabled={login === "ready"} visible={active}
          canvasCourseId={selectedCourse.canvasId} teachingClassId={selectedCourse.teachingClassId} refresh={refresh}
          onAsk={agentDock.active ? (live, clip) => agentDock.askAboutLive(live.id, selectedCourse.canvasId,
            courseTitle(selectedCourse.name), clip) : undefined}
          playback={playback} joinKey={liveLink} onModeChange={mode => {
            setLiveLink(undefined);
            if (mode === "live") setPlayer(undefined);
            setPlayback(mode);
          }} />}
      />
    </Stack>
    {syncSelection && account && syncCourse && <VideoSyncDialog key={account + ":" + syncCourse.id} account={account} course={syncCourse}
      selected={syncSelection} initialTarget="local" recordings={videos} activeVideo={activeVideo} topics={topics} defaults={defaults} dates={transferDates} close={() => setSyncSelection(undefined)} visible={active} />}
    {active && cloudUploadScopes?.length && account && syncCourse ? <VideoCloudUploadDialog
      key={account + ":" + syncCourse.id} account={account} course={syncCourse} defaults={defaults} labels={labels} scopes={cloudUploadScopes} syncStatus={syncStatus}
      close={() => setCloudUploadScopes(undefined)}
      onQueued={(count) => messageApi.success(`已加入 ${count} 个云盘上传任务，可在任务中心查看进度`)} /> : null}
    {active && downloadSource && <VideoTransferDialog target="local" labels={labels} source={downloadSource}
      excluded={excluded} setExcluded={setExcluded} disabled={exporting} close={() => setDownloadScopes(undefined)}
      title={singleDownload ? "下载小节资料" : "下载 " + downloadScopes?.length + " 堂课 · " + downloadCount + " 小节"}
      directory={coursePath ?? (directoryError ? "" : undefined)}
      changeDirectory={() => void chooseRoot().catch(error => setDirectoryError(videoErrorMessage(error)))}
      actions={<>
        {canNameSingle && singleDownload && <Button variant="outlined" disabled={exporting}
          onClick={() => void saveSingle(singleDownload, exportOptions.ppt ? "ppt" : "subtitle")}>另存为</Button>}
        <Button variant="contained" startIcon={<DownloadIcon size={16} />} disabled={exporting || !canDownload || !downloadRoot}
          onClick={() => void submitDownload()}>{exporting ? "正在加入队列…" : "下载"}</Button>
      </>}>
        {directoryError && <Alert severity="warning">{directoryError}</Alert>}
        <VideoMaterialCard kind="video" checked={exportOptions.video} onChange={(video) => setExportOptions((previous) => ({ ...previous, video, composition: video ? previous.composition : undefined }))}
          summary={exportOptions.video && exportOptions.composition ? (selectedTracks.length ? "原机位 + 合成" : "仅合成") : "按机位保存 MP4"}>
          <TrackCheck {...probe} />
          {allUnconfirmed && <Typography variant="caption" color="text.secondary">仍可下载全部机位，任务执行时会再次查询。</Typography>}
          {trackAvailability && !trackAvailability.loading && !trackCount && !trackAvailability.failed && downloadCount > 0 && <Typography variant="body2">所选录像暂无可用机位，可取消勾选视频以导出其他资料。</Typography>}
          <Stack direction="row" flexWrap="wrap" role="group" aria-label="选择下载机位">
              {trackAvailability?.sampled && <FormControlLabel label="全部原机位" control={<Checkbox size="small"
                checked={exportOptions.tracks === "all"} onChange={(_, all) => setExportOptions(p => ({ ...p, tracks: all ? "all" : [] }))} />} />}
              {trackNumbers.map((number) => <FormControlLabel
                key={number} label={recordingTrackLabel(number)}
                control={<Checkbox size="small" checked={selectedTracks.includes(number)} onChange={(_, checked) => {
                  const tracks = checked ? [...selectedTracks, number] : selectedTracks.filter((track) => track !== number);
                  setExportOptions((previous) => ({ ...previous, tracks }));
                }} />}
              />)}
              <CompositionTrack available={ffmpeg.available} defaults={defaults} value={exportOptions.composition}
                onChange={composition => setExportOptions(previous => ({ ...previous, composition }))} />
          </Stack>
          <VideoProcessingOptions {...ffmpeg} offerDubbing={offerDubbing} dub={!!exportOptions.dubSilentTracks}
            onDub={(dubSilentTracks) => setExportOptions((previous) => ({ ...previous, dubSilentTracks }))}
            subtitleEmbed={exportOptions.subtitleEmbed ?? "none"} onSubtitleEmbed={(subtitleEmbed) => setExportOptions((previous) => ({ ...previous, subtitleEmbed }))} />
        </VideoMaterialCard>
        <VideoMaterialCard kind="ppt" checked={exportOptions.ppt} onChange={(ppt) => setExportOptions((previous) => ({ ...previous, ppt }))}
          summary={canMergePpt && exportOptions.pptPerSession ? "每堂课一个 PDF" : "每小节一个 PDF"}>
          {canMergePpt && <WorkspaceSelect label="PPT 输出" size="small" value={exportOptions.pptPerSession ? "session" : "section"} onChange={(e) => setExportOptions((p) => ({ ...p, pptPerSession: e.target.value === "session" }))}><MenuItem value="session">每堂课一个 PDF</MenuItem><MenuItem value="section">每小节一个 PDF</MenuItem></WorkspaceSelect>}
          <VideoMaterialReadiness kind="ppt" recordings={downloadRecordings} />
          {singleDownload && !exportOptions.composition && !exportOptions.video && !exportOptions.subtitle && <Typography variant="caption" color="text.secondary">另存为可自定义 PDF 文件名和位置。</Typography>}
          {pptCleanupEnabled && <Alert
            severity="info"
            sx={{ alignItems: "center", "& .MuiAlert-action": { pt: 0 } }}
            action={<Button size="small" color="inherit" component={RouterLink} to="/settings?focus=ppt-cleanup" sx={{ whiteSpace: "nowrap" }}>前往设置</Button>}
          >已开启 PPT 页面清理，可在设置中关闭。</Alert>}
        </VideoMaterialCard>
        <VideoMaterialCard kind="subtitle" checked={exportOptions.subtitle} onChange={(subtitle) => setExportOptions((previous) => ({ ...previous, subtitle }))}
          summary={exportOptions.subtitle && exportOptions.transcribeMissing ? "有字幕保存 SRT，缺失时转录为 TXT" : "SRT 和阅读文本"}>
          {!singleDownload && <Typography variant="caption" color="text.secondary">每堂课一份阅读文本，有字幕的小节另存 SRT。</Typography>}
          <VideoMaterialReadiness kind="subtitle" recordings={downloadRecordings} />
          <FormControlLabel sx={{ mx: 0 }} label={<Typography variant="body2">缺少字幕时自动转录为 TXT</Typography>}
            control={<Checkbox size="small" checked={!!exportOptions.transcribeMissing}
              onChange={(_, transcribeMissing) => setExportOptions(previous => ({ ...previous, transcribeMissing }))} />} />
          {exportOptions.transcribeMissing && <Typography variant="caption" color="text.secondary">
            优先复用已保存的转录。否则用 FFmpeg 提取音频并提交校内转录服务，需 jAccount 登录。转录文本无时间戳，无法内嵌。
          </Typography>}
          {singleDownload && !exportOptions.composition && !exportOptions.video && !exportOptions.ppt && !exportOptions.transcribeMissing && <Typography variant="caption" color="text.secondary">另存为仅保存 SRT，可自定义文件名和位置。</Typography>}
        </VideoMaterialCard>
    </VideoTransferDialog>}
    <Dialog open={active && cacheListOpen} onClose={() => setCacheListOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle>相关课堂总结</DialogTitle>
      <DialogContent><Stack spacing={2}>
        {courseSummaries.filter(({ chat }) => summaryFilter?.has(chat.id)).map(({ chat, count }) =>
          <Button key={chat.id} color="inherit" onClick={() => restoreSummary(chat)}
            sx={{ justifyContent: "flex-start", textAlign: "left", py: 1 }}>
            <Stack gap={.5}>
              <Typography variant="subtitle2" sx={{ overflowWrap: "anywhere" }}>{chat.title}</Typography>
              <Typography variant="caption" color="text.secondary">
                {count} 小节 · {chat.provider === "canvas" ? "Canvas Agent" : EXTERNAL_AGENT_NAMES[chat.provider]} · {new Date(chat.updatedAt).toLocaleString("zh-CN")}
              </Typography>
            </Stack>
          </Button>)}
      </Stack></DialogContent>
      <DialogActions><Button onClick={() => setCacheListOpen(false)}>关闭</Button></DialogActions>
    </Dialog>
    <Dialog open={active && aggregator} onClose={() => setAggregator(false)} maxWidth="md" fullWidth slotProps={{ paper: { sx: { maxWidth: 760 } } }}>
      <DialogTitle sx={{ py: 1.5 }}>合成本地视频</DialogTitle>
      {active && aggregator && <VideoAggregator defaults={defaults} close={() => setAggregator(false)}
        course={selectedCourse ? downloadCourseContext(selectedCourse) : undefined} />}
    </Dialog>
  </CanvasAgentDock></BasicLayout>;
}
