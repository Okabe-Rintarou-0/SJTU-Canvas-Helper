import { DownloadIcon, RefreshIcon, SaveToCloudIcon } from "../lib/action_icons";
import CourseBack from "./course_back";
import { courseTitle, translateCourseTermSeasons } from "../lib/course_terms";
import { useWorkspace, splitColumns } from "../lib/workspace_preferences";
import { ListFilter, ListVideo, MonitorPlay, ChevronLeft, ChevronRight, Play, Sparkles } from "lucide-react";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Box, Button, Checkbox, IconButton, Link as MuiLink, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { CanvasAgentReferenceButton } from "./canvas_agent_dock";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import { alpha } from "@mui/material/styles";
import { canPlayRecording, type VideoSyncStatus } from "../lib/video_sync";
import type { CanvasVideo, Course } from "../lib/model";
import { canSummarizeRecording, groupSessionsByDate, readyRecordingMaterials, recordingKey, recordingTime, type VideoSession } from "../lib/video_library";
import { videoDateHeading, videoTermYear, type videoWeekResolver } from "../lib/video_weeks";
import { recordingTopic } from "../lib/video_topics";
import type { AgentReference } from "../lib/agent_references";
import type { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";

interface VideoLearningWorkspaceProps {
  course?: Course;
  onBackToCourses?: () => void;
  timeline: boolean;
  directory: ReactNode;
  resolveWeek: ReturnType<typeof videoWeekResolver>;
  courseSelect: ReactNode;
  sessions: VideoSession[];
  visible: { session: VideoSession; matching: CanvasVideo[] }[];
  selected: Set<string>;
  scopes: VideoSession[];
  hiddenSelected: number;
  expanded: Map<string, boolean>;
  query: string;
  status: string;
  loading: boolean;
  refreshing: boolean;
  alerts: ReactNode;
  tools: ReactNode;
  sync?: ReactNode;
  live: ReactNode;
  liveOpen?: boolean;
  workspace: ReactNode;
  playbackSections: number;
  activeKey?: string;
  activeVideo?: CanvasVideo;
  activeSection?: number;

  summaryMarker?: (videos: CanvasVideo[], collapsed: boolean) => ReactNode;
  syncBadges?: (video: CanvasVideo, scope: VideoSession) => ReactNode;
  syncStatus?: VideoSyncStatus;
  canSync?: boolean;
  topics?: Record<string, string>;
  onQuery: (query: string) => void;
  onStatus: (status: string) => void;
  onRefresh: () => void;
  onToggle: (videos: CanvasVideo[]) => void;
  onExpand: (id: string, expanded: boolean) => void;
  onClear: () => void;
  onKeepVisible: () => void;
  onPlay: (session: VideoSession, key?: string) => void;
  onUploadCloud?: (videos: CanvasVideo[]) => void;
  recordingReference: (video: CanvasVideo) => AgentReference | undefined;
  lessonReference: (session: VideoSession) => AgentReference | undefined;
  referenceDock: Pick<ReturnType<typeof useCanvasAgentDock>, "show" | "referenceDragProps" | "isReferenceDragClick">;
  onDownload: (sessions: VideoSession[]) => void;
  onSummarize: (sessions: VideoSession[]) => void;
}

const chronological = (videos: CanvasVideo[]) => [...videos].sort((a, b) => (recordingTime(a.courseBeginTime) ?? Infinity) - (recordingTime(b.courseBeginTime) ?? Infinity));
const timeLabel = (value: string) => value.split(/[ T]/)[1]?.slice(0, 5) || "时间待确认";
const sourceLabel = (video: CanvasVideo) => [...new Set([video, ...(video.alternatives ?? [])].map((item) => ({ canvas: "Canvas", videoSpace: "视频空间", legacy: "旧版" })[item.source]))].join(" / ");

export default function VideoLearningWorkspace(props: VideoLearningWorkspaceProps) {
  const { course, timeline, directory, resolveWeek, courseSelect, sessions, visible, selected, scopes, hiddenSelected, expanded, query, status, loading, refreshing,
    alerts, tools, live, workspace, playbackSections, activeKey, topics = {}, onQuery, onStatus, onRefresh, onToggle, onExpand, onClear, onKeepVisible,
    onPlay, onUploadCloud, onDownload, onSummarize, referenceDock, recordingReference, lessonReference, syncBadges, syncStatus, canSync } = props;
  const { layout } = useWorkspace();
  const workspaceOpen = !!workspace;
  // Reserve room for the actions, a short topic and each time button. Use the
  // hypothetical two-column width so hiding the timeline can't trigger a resize loop.
  const playerWidth = 482 + 108 * playbackSections;
  const columnGap = 24;
  const indexMin = 390, indexMax = 530, indexPercent = 36;
  const indexWidth = layout === "equal" ? playerWidth
    : Math.min(indexMax, Math.max(indexMin, Math.ceil((playerWidth + columnGap) * indexPercent / (100 - indexPercent))));
  const sideBySideAt = workspaceOpen ? playerWidth + columnGap + indexWidth : 960;
  const playable = (video: CanvasVideo) => canPlayRecording(video, syncStatus);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [picked, setPicked] = useState<{ course?: number; date: string }>();
  const allVideos = useMemo(() => sessions.flatMap((session) => session.videos), [sessions]);
  const showTeacher = useMemo(() => new Set(allVideos.map((video) => video.userName?.trim()).filter(Boolean)).size > 1, [allVideos]);
  const termYear = videoTermYear(course?.term.name);
  const dates = groupSessionsByDate(visible);
  const allDates = useMemo(() => new Map(groupSessionsByDate(sessions.map(session => ({ session }))).map(day =>
    [day.id, { lessons: day.items, videos: chronological(day.items.flatMap(({ session }) => session.videos)) }])), [sessions]);
  const visibleVideos = visible.flatMap((item) => item.matching);
  const selectedVideos = scopes.flatMap((scope) => scope.videos);

  const playing = props.activeVideo;
  const section = props.activeSection;
  const playingLabel = playing && [
    playing.courseBeginTime?.slice(0, 10), section && "第 " + section + " 节",
    timeLabel(playing.courseBeginTime), recordingTopic(playing, topics) || playing.classroomName,
  ].filter(Boolean).join(" · ");
  const filtering = !!query.trim() || status !== "all";
  const play = (session: VideoSession, key?: string) => { setDirectoryOpen(false); onPlay(session, key); };
  const summarize = (next: VideoSession[]) => { setDirectoryOpen(false); onSummarize(next); };
  const checkbox = (videos: CanvasVideo[], label: string) => {
    const count = videos.filter((video) => selected.has(recordingKey(video))).length;
    return <Checkbox size="small" sx={{ p: 0.35 }} checked={!!videos.length && count === videos.length} indeterminate={count > 0 && count < videos.length}
      disabled={!videos.length} inputProps={{ "aria-label": label, "aria-checked": count > 0 && count < videos.length ? "mixed" : count === videos.length && !!videos.length }} onChange={() => onToggle(videos)} />;
  };

  const pick = (date: string) => setPicked({ course: course?.id, date });
  const featured = dates.find(day => picked?.course === course?.id && picked?.date === day.id)
    ?? dates.find(day => day.items.some(({ matching }) => matching.some(playable))) ?? dates[0];
  const featuredIndex = dates.indexOf(featured);
  const featuredVideos = featured ? chronological(featured.items.flatMap(item => item.matching)) : [];
  const first = featuredVideos.find(playable) ?? featuredVideos[0];
  const showStage = !!workspace || (!!first && !timeline);
  const actions = (scope: VideoSession, playback: VideoSession, reference?: AgentReference, key?: string) => {
    const videos = scope.videos;
    return <Stack className="recording-actions" direction="row" alignItems="center" gap={0.25}
      sx={{ ml: "auto", "& .MuiIconButton-root": { borderRadius: 1, p: 0.65 } }}>
      <IconButton size="small" aria-label="下载" title="下载资料" onClick={() => onDownload([scope])}><DownloadIcon size={16} /></IconButton>
      {onUploadCloud && <IconButton size="small" aria-label="存到云盘" title="存到交大云盘" disabled={!canSync}
        onClick={() => onUploadCloud(videos)}><SaveToCloudIcon size={16} /></IconButton>}
      <IconButton size="small" aria-label="AI 总结" title={key ? "总结小节" : "总结当天"} disabled={!videos.some(canSummarizeRecording)}
        onClick={() => summarize([scope])}><Sparkles size={16} /></IconButton>
      {reference && <CanvasAgentReferenceButton label={key ? "引用到 Agents" : "引用整堂课到 Agents"} onClick={() => referenceDock.show(reference)} />}
      <IconButton size="small" aria-label="播放" title="播放" color="primary" disabled={!videos.some(playable)}
        onClick={() => play(playback, key)}><Play size={16} fill="currentColor" /></IconButton>
    </Stack>;
  };

  return <Stack gap={2} sx={{ containerType: "inline-size" }}>
    <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1.5}>
      {course && props.onBackToCourses && <CourseBack onClick={props.onBackToCourses} />}
      {!course && <Typography component="h1" variant="h4" fontWeight={700} flex={1}>视频中心</Typography>}
      <Box key="course-picker" sx={{ flex: course ? "1 1 160px" : "0 1 350px", minWidth: 0,
        ...(!course && { "@container (max-width: 720px)": { order: 2, flexBasis: "100%" } }) }}>
        <Box role={course ? "heading" : undefined} aria-level={course ? 1 : undefined}
          aria-label={course && courseTitle(course.name)}>{courseSelect}</Box>
        {course && <Typography color="text.secondary" variant="body2" sx={{ overflowWrap: "anywhere", pl: .75 }}>
          {translateCourseTermSeasons(course.term.name)}
        </Typography>}
      </Box>
      <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap">
        <Tooltip title="刷新课程、录像和直播"><span>
          <IconButton aria-label="刷新" size="small" disabled={refreshing} onClick={onRefresh}><RefreshIcon size={16} /></IconButton>
        </span></Tooltip>
        {!props.liveOpen && props.sync}
        {!props.liveOpen && tools}
      </Stack>
    </Stack>
    {alerts}
    {live}
    {!props.liveOpen && (directory && !workspaceOpen ? directory :
    <Box sx={{
      display: "grid", minWidth: 0, gap: columnGap + "px", alignItems: "start", gridTemplateColumns: "minmax(0,1fr)",
      [`@container (width < ${sideBySideAt}px)`]: workspaceOpen ? {
        [directoryOpen ? "& > .video-screen" : "& > .video-index"]: { display: "none" },
      } : {},
      [`@container (min-width: ${sideBySideAt}px)`]: showStage ? {
        ...splitColumns(layout, `clamp(${indexMin}px, ${indexPercent}%, ${indexMax}px)`),
        "& > .video-screen": { order: layout === "reverse" ? 1 : 0,
          position: workspaceOpen ? "static" : "sticky", top: "16px" },
        "& > .video-view-switch": { display: "none" },
      } : {},
    }}>
      {workspaceOpen && <Stack direction="row" className="video-view-switch" role="group" aria-label="工作区视图"
        sx={{ bgcolor: "action.hover", borderRadius: 2, p: .5, mb: -1.5, gap: .5,
          "& button": { flex: 1, color: "text.secondary", borderRadius: 1.5 },
          '& button[aria-pressed="true"]': { bgcolor: "background.paper", color: "primary.main", boxShadow: 1, fontWeight: 700 } }}>
        <Button startIcon={<MonitorPlay size={17}/>} onClick={() => setDirectoryOpen(false)} aria-pressed={!directoryOpen}>观看与复习</Button>
        <Button startIcon={<ListVideo size={17}/>} onClick={() => setDirectoryOpen(true)} aria-pressed={directoryOpen}>课堂目录</Button>
      </Stack>}
      {showStage && <Box className="video-screen" sx={{ minWidth: 0 }}>
        {workspace && playingLabel && !props.liveOpen && <Typography variant="body2" sx={{ mb: 1, fontWeight: 550 }}>{playingLabel}</Typography>}
        {workspace || <RecordingStage date={featured.title.split(" ")[0]} videos={featuredVideos} first={first}
          topic={recordingTopic(first, topics)} heading={videoDateHeading(featured.title, featuredVideos, resolveWeek, termYear).heading}
          play={playable(first) ? () => play({ id: "date:" + featured.id, title: featured.title, videos: featuredVideos }, recordingKey(first)) : undefined}
          newer={featuredIndex > 0 ? () => pick(dates[featuredIndex - 1].id) : undefined}
          older={featuredIndex + 1 < dates.length ? () => pick(dates[featuredIndex + 1].id) : undefined} />}
      </Box>}
      <Box component="section" aria-label="课堂时间轴" className="video-index" sx={{ minWidth: 0 }}>
          <Stack gap={1.5}>

            <Stack direction="row" alignItems="center" gap={1} sx={{ containerType: "inline-size" }}>
              <Stack component="label" direction="row" alignItems="center" sx={{ cursor: "pointer", flexShrink: 0 }}>
                {checkbox(visibleVideos, "全选当前筛选结果")}
                <Typography variant="caption" color="text.secondary" sx={{ "@container (max-width: 320px)": { display: "none" } }}>
                  全选<Box component="span" sx={{ "@container (max-width: 415px)": { display: "none" } }}> · {visibleVideos.length} 节</Box>
                </Typography>
              </Stack>
              <TextField size="small" sx={{ flex: 1, minWidth: 0, "& input": { py: .75, fontSize: 13 } }}
                placeholder="搜索日期或主题" inputProps={{ "aria-label": "搜索课堂" }} value={query} onChange={event => onQuery(event.target.value)}
                slotProps={{ input: { startAdornment: <SearchRoundedIcon sx={{ mr: 0.75, color: "text.secondary", fontSize: 18 }} /> } }} />
                <Button size="small" title="只看可播放" aria-pressed={status === "ready"} aria-label="只看可播放"
                  onClick={() => onStatus(status === "ready" ? "all" : "ready")}
                  sx={{ minWidth: 30, gap: .5, px: 1, fontSize: 12, flexShrink: 0, color: status === "ready" ? "primary.main" : "text.secondary",
                    bgcolor: status === "ready" ? "action.selected" : undefined }}>
                  <ListFilter size={15} /><Box component="span" sx={{ "@container (max-width: 355px)": { display: "none" } }}>只看可播放</Box>
                </Button>
            </Stack>
            <Stack component="ol" aria-label="课堂目录" sx={{
              listStyle: "none", p: 0, m: 0,
              "@media (hover: hover) and (pointer: fine)": {
                "& [data-level]:not(:hover):not(:focus-within):not(:has(input:checked)) .recording-actions > :not(:last-child)": {
                  opacity: 0, pointerEvents: "none",
                },
              },
            }}>
              {dates.map((day) => {
                const { lessons, videos: all } = allDates.get(day.id)!;
                const dayLesson = lessons.length === 1 ? lessonReference(lessons[0].session) : undefined;
                const lessonHeadings = new Map(lessons.length > 1 ? day.items.map(({ session, matching }) => [recordingKey(matching[0]), session]) : []);
                const matching = chronological(day.items.flatMap((item) => item.matching));
                const scope: VideoSession = { id: `date:${day.id}`, title: day.title, videos: all };
                const open = expanded.get(scope.id) ?? (filtering || day.id === dates[0]?.id || all.some((video) => recordingKey(video) === activeKey));
                const { heading, date, fullDate } = videoDateHeading(day.title, all, resolveWeek, termYear);
                const focused = workspaceOpen ? all.some(video => recordingKey(video) === activeKey) : !timeline && featured?.id === day.id;
                const dayTopics = [...new Set(matching.map(video => recordingTopic(video, topics)).filter(Boolean))].join(" · ");
                function toggle() {
                  pick(day.id);
                  onExpand(scope.id, open);
                }
                return <Box component="li" key={day.id} aria-label={fullDate} sx={{ borderTop: 1, borderColor: "divider", py: 0.75 }}>
                  <Stack data-level="date" gap={0.5} sx={{ py: 0.75, px: 0.5, color: focused ? "primary.main" : "text.primary" }}>
                    <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap">
                      {checkbox(matching, `选择日期 ${fullDate}` + (matching.length < all.length ? " 中匹配的 " + matching.length + " 节" : ""))}
                      <Button color="inherit" size="small" {...referenceDock.referenceDragProps(dayLesson)} onClick={event => {
                        if (!event.detail || !referenceDock.isReferenceDragClick(event.currentTarget)) toggle();
                      }} aria-expanded={open} aria-controls={`video-day-${day.id}`}
                        sx={{ fontWeight: 700, px: 0.5, minHeight: 24, fontSize: 15 }}>{heading}</Button>
                      <Typography variant="caption" color="text.secondary" title={fullDate} sx={{ fontVariantNumeric: "tabular-nums" }}>
                        {date && <>{date} · </>}{all.length} 节
                      </Typography>
                      <IconButton size="small" aria-label={`${open ? "收起" : "展开"}日期 ${fullDate}`} aria-expanded={open}
                        aria-controls={`video-day-${day.id}`} onClick={toggle}>
                        {open ? <ExpandMoreRoundedIcon fontSize="small" /> : <ChevronRightRoundedIcon fontSize="small" />}
                      </IconButton>
                      {!open && props.summaryMarker?.(matching, true)}
                      {actions(scope, scope, dayLesson)}
                    </Stack>
                    {!open && dayTopics && <Typography variant="body2" noWrap title={dayTopics} sx={{ pl: 4 }}>{dayTopics}</Typography>}
                    {matching.length !== all.length && <Typography variant="caption" color="text.secondary" sx={{ pl: 4 }}>
                      勾选仅选匹配的 {matching.length} 节，日期行快捷操作针对全天 {all.length} 节
                    </Typography>}
                  </Stack>
                  <Box id={`video-day-${day.id}`} hidden={!open}>
                    {matching.map((video) => {
                      const key = recordingKey(video);
                      const lesson = lessonHeadings.get(key);
                      const wholeLesson = lesson && lessonReference(lesson);
                      const sectionRef = recordingReference(video);
                      const index = all.indexOf(video) + 1;
                      const active = key === activeKey;
                      const available = playable(video);
                      const single = { ...scope, title: `${day.title}（第 ${index} 节）`, videos: [video] };
                      const teacher = showTeacher ? video.userName?.trim() : undefined;
                      const materials = readyRecordingMaterials(video);
                      const details = [video.videoName, teacher, video.classroomName, `来源 ${sourceLabel(video)}`, materials].filter(Boolean).join(" · ");
                      const topic = recordingTopic(video, topics);
                      return <Fragment key={key}>
                        {lesson && <Stack direction="row" alignItems="center" gap={0.75}
                          sx={{ px: 1.5, py: 0.5, borderTop: "1px solid", borderColor: "divider" }}>
                          <Typography variant="body2" fontWeight={700} {...referenceDock.referenceDragProps(wholeLesson)}>
                            {lesson.title} · {lesson.videos.length} 小节
                          </Typography>
                          {wholeLesson && <CanvasAgentReferenceButton label="引用整堂课到 Agents" onClick={() => referenceDock.show(wholeLesson)} />}
                        </Stack>}
                        <Box data-level="recording" aria-current={active || undefined} sx={{ pl: 1.25, pr: 0.5, py: 0.75, ml: 1.9, bgcolor: (theme) => active ? alpha(theme.palette.primary.main, 0.08) : selected.has(key) ? theme.palette.action.selected : "transparent",
                          borderLeft: "2px solid", borderLeftColor: active ? "primary.main" : "divider" }}>
                          <Stack direction="row" alignItems="center" gap={0.5} flexWrap="wrap">
                            {checkbox([video], `选择小节 ${video.videoName}`)}
                            <Box sx={{ minWidth: 0, flex: "1 1 142px", pt: 0.25 }}>
                              <Stack direction="row" gap={0.75} flexWrap="wrap" alignItems="center">
                                <MuiLink
                                  component="button"
                                  type="button"
                                  underline={available ? "hover" : "none"}
                                  color={active ? "primary.main" : "inherit"}
                                  {...referenceDock.referenceDragProps(sectionRef)}
                                  onClick={(event) => {
                                    if (!available) return;
                                    if (!event.detail || !referenceDock.isReferenceDragClick(event.currentTarget)) play(scope, key);
                                  }}
                                  sx={{ fontWeight: 600, fontSize: "0.875rem", textAlign: "left", cursor: available ? "pointer" : "default" }}
                                >
                                  第 {index} 节
                                </MuiLink>
                                <Tooltip title={details} describeChild>
                                  <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
                                    {timeLabel(video.courseBeginTime)}–{timeLabel(video.courseEndTime)}
                                  </Typography>
                                </Tooltip>
                                {teacher && <Typography variant="caption" color="text.secondary" noWrap>{teacher}</Typography>}
                                {props.summaryMarker?.([video], false)}
                                {syncBadges?.(video, scope)}
                                {active && <Typography variant="caption" color="primary.main" fontWeight={600}>播放中</Typography>}
                                {!available && <Typography variant="caption" color="text.secondary">{[video.availabilityLabel || "暂不可播放", materials].filter(Boolean).join(" · ")}</Typography>}
                              </Stack>
                              {topic && <Typography variant="body2" fontWeight={600} noWrap title={topic} sx={{ mt: 0.25 }}>{topic}</Typography>}
                            </Box>
                            {actions(single, scope, sectionRef, key)}
                          </Stack>
                        </Box>
                      </Fragment>;
                    })}
                  </Box>
                </Box>;
              })}
            </Stack>
            {!dates.length && <Stack alignItems="center" justifyContent="center" spacing={1.25} sx={{ py: 6, minHeight: 200, textAlign: "center" }}>
              <Box sx={{ width: 52, height: 52, borderRadius: "16px", display: "grid", placeItems: "center", color: "text.secondary", bgcolor: (theme) => alpha(theme.palette.primary.main, 0.06), "& svg": { fontSize: 26 } }}>
                <SmartDisplayRoundedIcon />
              </Box>
              <Typography variant="body2" color="text.secondary">{loading ? "正在读取课堂录像…" : !course ? "先在上方选择一门课程" : filtering ? "没有匹配的课堂" : "本课程暂无课堂录像"}</Typography>

              {!loading && filtering && <Button size="small" onClick={() => { onQuery(""); onStatus("all"); }}>清除搜索和筛选</Button>}
            </Stack>}
          </Stack>
      </Box>
    </Box>)}

    {!props.liveOpen && !!selected.size && <Box role="group" aria-label="所选录像操作"
      sx={{ position: "sticky", bottom: 0, zIndex: 5, py: 1.25, px: .5, bgcolor: "background.paper",
        borderTop: 1, borderColor: "divider", containerType: "inline-size" }}>
        <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
          <Box sx={{ flex: "1 1 165px", minWidth: 0 }}>
            <Typography variant="body2" fontWeight={600}>已选 {scopes.length} 堂课 · {selected.size} 小节</Typography>
            {hiddenSelected > 0 && <Stack direction="row" gap={0.5} alignItems="center" flexWrap="wrap"><Typography variant="caption" color="text.secondary">其中 {hiddenSelected} 小节不在当前筛选结果中</Typography><Button size="small" onClick={onKeepVisible}>仅保留当前结果</Button></Stack>}
          </Box>
          <Stack direction="row" gap={1} flexWrap="wrap" sx={{ alignItems: "center", rowGap: 1,
            "@container (max-width: 470px)": { gap: .5, "& button": { px: .75, minWidth: 0 } } }}>
            <Button size="small" color="inherit" onClick={onClear}>清空选择</Button>
            <Button size="small" disabled={!scopes.some((scope) => scope.videos.some(playable))} onClick={() => play({ id: "selected", title: "所选录像", videos: selectedVideos })}>播放所选</Button>
            <Button size="small" aria-label={"下载所选 " + selected.size + " 小节"} startIcon={<DownloadIcon size={16} />} variant="contained" onClick={() => onDownload(scopes)}>下载</Button>
            {onUploadCloud && <Button size="small" aria-label="存到云盘（所选录像）" startIcon={<SaveToCloudIcon size={16} />} disabled={!canSync}
              onClick={() => onUploadCloud(selectedVideos)}>存到云盘</Button>}
            <Button size="small" aria-label={"AI 总结所选 " + selected.size + " 小节"} startIcon={<Sparkles size={16} />} disabled={!scopes.some((scope) => scope.videos.some(canSummarizeRecording))}
              onClick={() => summarize(scopes)}>AI 总结</Button>
          </Stack>
        </Stack>
    </Box>}
  </Stack>;
}

// Use the recording's schedule and topic. Opening the directory never loads a video stream.
function RecordingStage({ date, heading, videos, first, topic, play, newer, older }: {
  date: string;
  heading: string;
  videos: CanvasVideo[];
  first: CanvasVideo;
  topic?: string;
  play?: () => void;
  newer?: () => void;
  older?: () => void;
}) {
  const teachers = [...new Set(videos.map(video => video.userName?.trim()).filter(Boolean))].join("、");
  const time = timeLabel(first.courseBeginTime);
  return <Box component="section" aria-label="课堂放映">
    <Box sx={{
      position: "relative", isolation: "isolate", overflow: "hidden", borderRadius: "14px",
      display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 4,
      minHeight: "clamp(240px, 34cqw, 460px)", p: "clamp(22px, 3.2cqw, 54px)",
      background: "radial-gradient(ellipse at 90% 85%, #225964, transparent 72%), linear-gradient(125deg,#111928,#192e43)",
      color: "#fff",
    }}>
      <svg aria-hidden="true" viewBox="0 0 620 360" preserveAspectRatio="xMaxYMid slice"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: -1 }}>
        {Array.from({ length: 23 }, (_, index) => (
          <ellipse key={index} cx={520 + index * 3} cy={210 - index * 1.5}
            rx={120 + index * 7} ry={46 + index * 5} transform={`rotate(${-65 + index * 2} 520 210)`}
            fill="none" stroke="#90e8d5" strokeWidth=".85" strokeOpacity={0.17 + index / 140} />
        ))}
      </svg>
      <Typography sx={{ letterSpacing: ".07em", fontSize: 13, color: "#b4e4dc", fontVariantNumeric: "tabular-nums" }}>{date}</Typography>
      <Box sx={{ maxWidth: "85%" }}>
        <Typography component="h2" sx={{ fontSize: "clamp(26px, 3.2cqw, 46px)", lineHeight: 1.28, fontWeight: 650,
          overflowWrap: "anywhere", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
          {topic || heading}
        </Typography>
        <Typography variant="body2" sx={{ mt: 1.5, color: "#d5e2ea" }}>
          {[teachers, first.classroomName, videos.length + " 小节"].filter(Boolean).join(" · ")}
        </Typography>
      </Box>
      <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
        <Button onClick={play} disabled={!play} startIcon={<Play fill="currentColor" size={16} />}
          sx={{ px: 2.25, py: 1, bgcolor: "#fff", color: "#162c36", borderRadius: "28px",
            "&:hover": { bgcolor: "#d8fff4" }, "&.Mui-disabled": { color: "#e2ebf1", bgcolor: "#ffffff20" } }}>
          {play ? "开始观看" : "暂不可播放"}
        </Button>
        <Typography variant="caption" sx={{ ml: 0.5 }}>{play && time}</Typography>
        <Box sx={{ ml: "auto" }} />
        <IconButton color="inherit" aria-label="较早的课堂" title="较早的课堂" disabled={!older} onClick={older}
          sx={{ "&.Mui-disabled": { color: "#ffffff60" } }}><ChevronLeft size={20} /></IconButton>
        <IconButton color="inherit" aria-label="较新的课堂" title="较新的课堂" disabled={!newer} onClick={newer}
          sx={{ "&.Mui-disabled": { color: "#ffffff60" } }}><ChevronRight size={20} /></IconButton>
      </Stack>
    </Box>
  </Box>;
}
