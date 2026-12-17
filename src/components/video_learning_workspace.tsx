import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Box, Button, Card, CardContent, Checkbox, IconButton, LinearProgress, Link as MuiLink, MenuItem, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { CanvasAgentReferenceButton } from "./canvas_agent_dock";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import SmartDisplayRoundedIcon from "@mui/icons-material/SmartDisplayRounded";
import CloudUploadRoundedIcon from "@mui/icons-material/CloudUploadRounded";
import { alpha } from "@mui/material/styles";
import { canPlayRecording, type VideoSyncStatus } from "../lib/video_sync";
import type { CanvasVideo, Course } from "../lib/model";
import { canSummarizeRecording, groupSessionsByDate, readyRecordingMaterials, recordingKey, recordingTime, type VideoSession } from "../lib/video_library";
import { videoDateHeading, videoTermYear, type videoWeekResolver } from "../lib/video_weeks";
import { surfaceCardSx } from "../lib/styles";
import WorkspaceSelect from "./workspace_select";
import { recordingTopic } from "../lib/video_topics";
import type { AgentReference } from "../lib/agent_references";
import type { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";

interface VideoLearningWorkspaceProps {
  course?: Course;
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
  live: ReactNode;
  workspace: ReactNode;
  workspaceOpen: boolean;
  activeKey?: string;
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
  onSync?: (videos: CanvasVideo[]) => void;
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
  const { course, resolveWeek, courseSelect, sessions, visible, selected, scopes, hiddenSelected, expanded, query, status, loading, refreshing,
    alerts, tools, live, workspace, workspaceOpen, activeKey, topics = {}, onQuery, onStatus, onRefresh, onToggle, onExpand, onClear, onKeepVisible,
    onPlay, onSync, onUploadCloud, onDownload, onSummarize, referenceDock, recordingReference, lessonReference, syncBadges, syncStatus, canSync } = props;
  const playable = (video: CanvasVideo) => canPlayRecording(video, syncStatus);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const allVideos = useMemo(() => sessions.flatMap((session) => session.videos), [sessions]);
  const showTeacher = useMemo(() => new Set(allVideos.map((video) => video.userName?.trim()).filter(Boolean)).size > 1, [allVideos]);
  const termYear = videoTermYear(course?.term.name);
  const dates = groupSessionsByDate(visible);
  const allDates = groupSessionsByDate(sessions.map((session) => ({ session })));
  const visibleVideos = visible.flatMap((item) => item.matching);
  const selectedVideos = scopes.flatMap((scope) => scope.videos);
  const total = allVideos.length;
  const filtering = !!query.trim() || status !== "all";
  const play = (session: VideoSession, key?: string) => { setDirectoryOpen(false); onPlay(session, key); };
  const summarize = (next: VideoSession[]) => { setDirectoryOpen(false); onSummarize(next); };
  const checkbox = (videos: CanvasVideo[], label: string) => {
    const count = videos.filter((video) => selected.has(recordingKey(video))).length;
    return <Checkbox size="small" sx={{ p: 0.35 }} checked={!!videos.length && count === videos.length} indeterminate={count > 0 && count < videos.length}
      disabled={!videos.length} inputProps={{ "aria-label": label, "aria-checked": count > 0 && count < videos.length ? "mixed" : count === videos.length && !!videos.length }} onChange={() => onToggle(videos)} />;
  };

  return <Stack spacing={2} aria-label="新版视频工作台">
    <Card sx={surfaceCardSx}><CardContent sx={{ p: { xs: 2, md: 2.5 }, "&:last-child": { pb: { xs: 2, md: 2.5 } } }}>
      <Stack direction={{ xs: "column", lg: "row" }} gap={2} justifyContent="space-between" alignItems={{ lg: "center" }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h1" sx={{ fontFamily: "var(--font-body)", fontSize: 24, fontWeight: 700, overflowWrap: "anywhere" }}>{course?.name || "课堂视频"}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {course ? `${course.term.name} · ${sessions.length} 堂课 · ${total} 小节` : "选择课程，开始观看或整理课堂资料。"}
          </Typography>
        </Box>
        <Box sx={{ width: { xs: "100%", lg: 420 }, maxWidth: "100%", flexShrink: 0 }}>{courseSelect}</Box>
      </Stack>
    </CardContent></Card>

    {alerts}
    {live}

    <Box sx={{ display: "grid", gridTemplateColumns: workspaceOpen ? { xs: "minmax(0, 1fr)", xl: "minmax(280px, 320px) minmax(0, 1fr)" } : "minmax(0, 1fr)", gap: 2, alignItems: "start" }}>
      {workspaceOpen && <Stack direction="row" gap={1} sx={{ display: { xs: "flex", xl: "none" } }} aria-label="工作区视图">
        <Button variant={directoryOpen ? "outlined" : "contained"} onClick={() => setDirectoryOpen(false)} aria-pressed={!directoryOpen}>观看与复习</Button>
        <Button variant={directoryOpen ? "contained" : "outlined"} onClick={() => setDirectoryOpen(true)} aria-pressed={directoryOpen}>课堂目录</Button>
      </Stack>}
      <Card sx={{ ...surfaceCardSx, minWidth: 0, overflow: "visible", display: workspaceOpen ? { xs: directoryOpen ? "block" : "none", xl: "block" } : "block" }}>
        <CardContent sx={{ p: { xs: 1.5, md: 2 }, "&:last-child": { pb: 2 } }}>
          <Stack spacing={1.5}>
            <Stack direction="row" gap={1} justifyContent="space-between" alignItems="center" flexWrap="wrap">
              <Typography component="h2" sx={{ fontFamily: "var(--font-body)", fontSize: 17, fontWeight: 700 }}>课堂时间轴</Typography>
              <Button size="small" disabled={refreshing} onClick={onRefresh}>刷新</Button>
            </Stack>
            <Stack direction={workspaceOpen ? "column" : { xs: "column", sm: "row" }} gap={1}>
              <TextField size="small" fullWidth placeholder="搜索日期或课程主题" inputProps={{ "aria-label": "搜索课堂" }} value={query} onChange={(event) => onQuery(event.target.value)}
                slotProps={{ input: { startAdornment: <SearchRoundedIcon sx={{ mr: 0.75, color: "text.secondary", fontSize: 20 }} /> } }} />
              <WorkspaceSelect size="small" label="录像状态" value={status} onChange={(event) => onStatus(event.target.value)} sx={{ minWidth: 140 }}>
                <MenuItem value="all">全部状态</MenuItem><MenuItem value="ready">可播放</MenuItem><MenuItem value="unavailable">暂不可播放</MenuItem>
              </WorkspaceSelect>
            </Stack>
            <Stack direction="row" gap={0.5} flexWrap="wrap" alignItems="center">{tools}</Stack>
            {loading && <LinearProgress aria-label="正在读取录像" />}
            {!!visibleVideos.length && <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Stack direction="row" alignItems="center">{checkbox(visibleVideos, "全选当前筛选结果")}<Typography variant="caption" color="text.secondary">选择当前结果</Typography></Stack>
              <Typography variant="caption" color="text.secondary">{visibleVideos.length} 节</Typography>
            </Stack>}
            <Stack component="ol" aria-label="课堂目录" spacing={1.5} sx={{ listStyle: "none", p: 0, m: 0 }}>
              {dates.map((day) => {
                const lessons = allDates.find((group) => group.id === day.id)!.items;
                const all = chronological(lessons.flatMap(({ session }) => session.videos));
                const dayLesson = lessons.length === 1 ? lessonReference(lessons[0].session) : undefined;
                const lessonHeadings = new Map(lessons.length > 1 ? day.items.map(({ session, matching }) => [recordingKey(matching[0]), session]) : []);
                const matching = chronological(day.items.flatMap((item) => item.matching));
                const scope: VideoSession = { id: `date:${day.id}`, title: day.title, videos: all };
                const open = expanded.get(scope.id) ?? (filtering || day.id === dates[0]?.id || all.some((video) => recordingKey(video) === activeKey));
                const { heading, date, fullDate } = videoDateHeading(day.title, all, resolveWeek, termYear);
                return <Box component="li" key={day.id} aria-label={fullDate} sx={{ border: "1px solid", borderColor: "divider", borderRadius: "10px", overflow: "hidden" }}>
                  <Box sx={{ px: 1, py: 0.65, bgcolor: "action.hover" }}>
                    <Stack direction="row" alignItems="center" gap={0.5}>
                      {checkbox(matching, `选择 ${fullDate} 的当前结果`)}
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Button color="inherit" size="small" {...referenceDock.referenceDragProps(dayLesson)} onClick={(event) => {
                          if (!event.detail || !referenceDock.isReferenceDragClick(event.currentTarget)) onExpand(scope.id, open);
                        }} aria-expanded={open} aria-controls={`video-day-${day.id}`}
                          sx={{ fontWeight: 700, justifyContent: "flex-start", textAlign: "left", px: 0, minHeight: 24 }}>
                          {heading}
                        </Button>
                        <Typography variant="caption" color="text.secondary" title={fullDate} display="block" sx={{ fontVariantNumeric: "tabular-nums" }}>
                          {date && <>{date} · </>}{all.length} 节
                        </Typography>
                        {!open && all.some((video) => recordingTopic(video, topics)) && <Typography variant="body2" noWrap title={[...new Set(all.map((video) => recordingTopic(video, topics)).filter(Boolean))].join("；")} sx={{ mt: 0.25 }}>
                          {[...new Set(all.map((video) => recordingTopic(video, topics)).filter(Boolean))].join("；")}
                        </Typography>}
                      </Box>
                      <IconButton size="small" aria-label={`${open ? "收起" : "展开"}日期 ${fullDate}`} aria-expanded={open} aria-controls={`video-day-${day.id}`} onClick={() => onExpand(scope.id, open)}>
                        {open ? <ExpandMoreRoundedIcon /> : <ChevronRightRoundedIcon />}
                      </IconButton>
                    </Stack>
                    {matching.length !== all.length && <Typography variant="caption" color="text.secondary" sx={{ display: "block", pl: 1 }}>筛选命中 {matching.length} 节；当天操作包含全部 {all.length} 节</Typography>}
                    <Stack direction="row" flexWrap="wrap" gap={0.5} sx={{ pl: 0.5, mt: 0.5 }}>
                      <Button size="small" startIcon={<PlayArrowRoundedIcon />} disabled={!all.some(playable)} onClick={() => play(scope)}>播放当天</Button>
                      <Button size="small" onClick={() => onDownload([scope])}>下载当天资料</Button>
                      {onUploadCloud && <Button size="small" startIcon={<CloudUploadRoundedIcon />} disabled={!canSync} onClick={() => onUploadCloud(all)}>上传云盘</Button>}
                      <Button size="small" disabled={!all.some(canSummarizeRecording)} onClick={() => summarize([scope])}>总结当天</Button>
                      {dayLesson && <CanvasAgentReferenceButton label="引用整堂课到 Agents" onClick={() => referenceDock.show(dayLesson)} />}
                    </Stack>
                  </Box>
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
                        <Box data-level="recording" sx={{ px: 1, py: 0.6, borderTop: "1px solid", borderColor: "divider", bgcolor: (theme) => active ? alpha(theme.palette.primary.main, 0.08) : selected.has(key) ? theme.palette.action.selected : "transparent",
                          borderLeft: "3px solid", borderLeftColor: active ? "primary.main" : "transparent" }}>
                          <Stack direction="row" alignItems="flex-start" gap={0.5}>
                            {checkbox([video], `选择小节 ${video.videoName}`)}
                            <Box sx={{ minWidth: 0, flex: 1, pt: 0.25 }}>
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
                                {syncBadges?.(video, scope)}
                                {active && <Typography variant="caption" color="primary.main" fontWeight={600}>播放中</Typography>}
                                {!available && <Typography variant="caption" color="text.secondary">{[video.availabilityLabel || "暂不可播放", materials].filter(Boolean).join(" · ")}</Typography>}
                              </Stack>
                              {topic && <Typography variant="body2" fontWeight={600} noWrap title={topic} sx={{ mt: 0.25 }}>{topic}</Typography>}
                              <Stack direction="row" gap={0.5} flexWrap="wrap" sx={{ mt: 0.5 }}>
                                <Button size="small" variant={active ? "outlined" : "text"} disabled={!available} onClick={() => play(scope, key)}>播放</Button>
                                <Button size="small" onClick={() => onDownload([single])}>下载资料</Button>
                                {onUploadCloud && <Button size="small" startIcon={<CloudUploadRoundedIcon />} disabled={!canSync} onClick={() => onUploadCloud(single.videos)}>上传云盘</Button>}
                                <Button size="small" disabled={!canSummarizeRecording(video)} onClick={() => summarize([single])}>总结小节</Button>
                                {sectionRef && <CanvasAgentReferenceButton onClick={() => referenceDock.show(sectionRef)} />}
                              </Stack>
                            </Box>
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
              {!loading && <Typography variant="caption" color="text.disabled">
                {!course ? "可在上方课程下拉框中按学期选择课程。" : filtering ? "可尝试清空搜索词或切换录像状态筛选。" : "若老师关闭了课程点播或课程未安排直录播，此处会保持为空。"}
              </Typography>}
              {filtering && <Button size="small" onClick={() => { onQuery(""); onStatus("all"); }}>清除搜索和筛选</Button>}
            </Stack>}
          </Stack>
        </CardContent>
      </Card>
      {workspace && <Box sx={{ minWidth: 0, display: workspaceOpen ? { xs: directoryOpen ? "none" : "block", xl: "block" } : "block" }}>{workspace}</Box>}
    </Box>

    {!!selected.size && <Card sx={{ ...surfaceCardSx, position: "sticky", bottom: 12, zIndex: 5, boxShadow: 3 }}>
      <CardContent sx={{ p: 1.5, "&:last-child": { pb: 1.5 } }}>
        <Stack direction={{ xs: "column", md: "row" }} gap={1} alignItems={{ md: "center" }}>
          <Box sx={{ flex: 1 }}>
            <Typography variant="body2" fontWeight={600}>已选 {scopes.length} 堂课，共 {selected.size} 小节</Typography>
            {hiddenSelected > 0 && <Stack direction="row" gap={0.5} alignItems="center" flexWrap="wrap"><Typography variant="caption" color="text.secondary">含 {hiddenSelected} 个筛选外小节</Typography><Button size="small" onClick={onKeepVisible}>仅保留当前结果</Button></Stack>}
          </Box>
          <Stack direction="row" gap={1} flexWrap="wrap">
            <Button size="small" onClick={onClear}>清空选择</Button>
            <Button size="small" disabled={!scopes.some((scope) => scope.videos.some(playable))} onClick={() => play({ id: "selected", title: "所选录像", videos: selectedVideos })}>播放所选</Button>
            {onSync && <Button size="small" disabled={!canSync} onClick={() => onSync(selectedVideos)}>同步所选</Button>}
            <Button size="small" variant="outlined" onClick={() => onDownload(scopes)}>下载所选 {selected.size} 小节</Button>
            <Button size="small" variant="contained" disabled={!scopes.some((scope) => scope.videos.some(canSummarizeRecording))} onClick={() => summarize(scopes)}>总结所选 {selected.size} 小节</Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>}
  </Stack>;
}
