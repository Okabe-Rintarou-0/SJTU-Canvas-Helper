import { SplitContext } from "../lib/split_context";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { Columns2 } from "lucide-react";
import { useContext } from "react";
import WorkspaceReader, { type WorkspaceFile } from "./workspace_reader";
import SidebarGrip from "./sidebar_grip";
import { useWorkspace } from "../lib/workspace_preferences";
import { courseNumber, courseTitle } from "../lib/course_terms";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import { Alert, Box, Button, ButtonBase, CircularProgress, IconButton, Stack, Typography } from "@mui/material";
import { lazy, Suspense, useId, useLayoutEffect, useMemo, useRef } from "react";
import { Link as RouterLink } from "react-router-dom";

import SyllabusContent from "./syllabus_content";
import VideoLibraryPlayer from "./video_library_player";
import { useReferencedAssignment, useReferencedFile, useReferencedLesson, useReferencedVideo } from "../lib/agent_reference_resources";
import { canvasReferenceCourseId, pdfExcerptPageLabel, REFERENCE_KINDS, referenceRoute,
  type AgentReference, type CanvasResourceReference, type PdfExcerptReference } from "../lib/agent_references";
import { useCourses } from "../lib/hooks";
import type { Course } from "../lib/model";
import { formatVideoTimestamp, recordingKey } from "../lib/video_library";
import type { AskAboutPdf, FilePageRequest } from "./preview_pdf_question";

const FilePreviewContent = lazy(() => import("./preview_modal").then(({ FilePreviewContent }) => ({ default: FilePreviewContent })));
const fillWindow = { height: "100%" };

export type ReferenceWindow = { key: string; reference: CanvasResourceReference | WorkspaceFile; seekRequest?: string };

function ReferencedFile({ source, course, pageRequest, onAskAboutPdf, active }: {

  active: boolean;
  source: NonNullable<PdfExcerptReference["file"]>; course?: Course; pageRequest?: FilePageRequest; onAskAboutPdf: AskAboutPdf;
}) {
  const result = useReferencedFile(source.fileId, source.courseId ?? undefined, source.moduleItem);
  const files = useMemo(() => result?.data ? [result.data] : [], [result?.data]);
  const syncedSource = useMemo(() => ({ course }), [course]);
  if (result?.error) return <Alert severity="error">无法打开文件。{result.error}</Alert>;
  const loading = <Stack spacing={1} alignItems="center" justifyContent="center" sx={{ height: "100%" }}>
    <CircularProgress size={22} aria-label="正在读取文件" />
    <Typography variant="body2" color="text.secondary">正在读取文件信息…</Typography>
  </Stack>;
  if (!files.length) return loading;
  return <Suspense fallback={<Stack spacing={1} alignItems="center" justifyContent="center" sx={{ height: "100%" }}>
    <CircularProgress size={22} aria-label="正在加载文件预览" />
    <Typography variant="body2" color="text.secondary">正在加载预览组件…</Typography>
  </Stack>}>
    <FilePreviewContent active={active} files={files} bodyStyle={fillWindow} pdfSource={source} pageRequest={pageRequest} syncedSource={syncedSource}
      referenceLoadMs={result?.elapsedMs}
      onAskAboutPdf={onAskAboutPdf} />
  </Suspense>;
}

function ReferencedAssignment({ courseId, assignmentId }: Extract<AgentReference, { kind: "assignment" }>) {
  const result = useReferencedAssignment(courseId, assignmentId);
  const assignment = result?.data;
  const description = useMemo(() => {
    if (!assignment?.description) return "";
    const template = document.createElement("template");
    template.innerHTML = assignment.description;
    template.content.querySelectorAll("script, style").forEach((element) => element.remove());
    template.content.querySelectorAll("p, li, br, h1, h2, h3, h4, h5, h6").forEach((element) => element.after("\n"));
    return template.content.textContent?.trim();
  }, [assignment?.description]);
  if (result?.error) return <Alert severity="error">无法读取作业。{result.error}</Alert>;
  if (!assignment) return <CircularProgress size={22} aria-label="正在读取作业" />;
  return <Stack spacing={0.75}>
    <Typography variant="subtitle2">{assignment.name}</Typography>
    {assignment.due_at && <Typography variant="caption" color="text.secondary">
      截止于 {new Date(assignment.due_at).toLocaleString("zh-CN")}
    </Typography>}
    <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{description || "暂无作业说明。"}</Typography>
  </Stack>;
}

function ReferencedVideo({ reference, account, seekRequest, active, onClose, onPip, onProgressTime }: {
  onProgressTime: (key: string, seconds: number) => void;
  account?: string;
  reference: Extract<AgentReference, { kind: "video" }>; seekRequest?: string; active: boolean; onClose: () => void; onPip: (floating: boolean) => void;
}) {
  const { scope, recordingKey, timeMs } = reference;
  const result = useReferencedVideo(scope.source, scope.id, recordingKey);
  const video = result?.data;
  const session = useMemo(() => video && { id: recordingKey, title: video.videoName, videos: [video] }, [recordingKey, video]);
  const seconds = timeMs == null ? undefined : timeMs / 1000;
  if (result?.error) return <Alert severity="error">无法打开录像。{result.error}</Alert>;
  if (!session) return <Stack role="status" alignItems="center" justifyContent="center" spacing={1}
    sx={{ aspectRatio: "16/9", minHeight: 120, bgcolor: "action.hover", borderRadius: 1 }}>
    <CircularProgress size={21} aria-label="正在读取录像" />
    <Typography variant="body2" color="text.secondary">
      正在查找录像…
    </Typography>
  </Stack>;
  return <VideoLibraryPlayer compact onProgressTime={onProgressTime} account={account} visible={active} onPictureInPictureChange={onPip} referenceCourseId={canvasReferenceCourseId(reference)} session={session} initialKey={recordingKey}
    recordingReference={() => reference} seconds={seconds} seekRequest={seekRequest} onClose={onClose} />;
}

function ReferencedLesson({ reference, account, active, onClose, onPip, onProgressTime }: {
  onProgressTime: (key: string, seconds: number) => void;
  account?: string;
  reference: Extract<AgentReference, { kind: "videoLesson" }>; active: boolean; onClose: () => void; onPip: (floating: boolean) => void;
}) {
  const result = useReferencedLesson(reference.recordings);
  if (result?.error) return <Alert severity="error">无法打开整堂课。{result.error}</Alert>;
  if (!result?.data) return <CircularProgress size={22} aria-label="正在读取课堂录像" />;
  const { videos, unavailable } = result.data;
  const first = videos.find((video) => video.playable || video.alternatives?.some((item) => item.playable)) ?? videos[0];
  return <Stack spacing={1}>
    {!!unavailable && <Alert severity="warning">有 {unavailable} 个小节暂时无法打开。</Alert>}
    <VideoLibraryPlayer compact onProgressTime={onProgressTime} account={account} visible={active} onPictureInPictureChange={onPip} referenceCourseId={canvasReferenceCourseId(reference)} session={{ id: reference.lessonId, title: reference.label, videos }}
      recordingReference={(video) => {
        const target = reference.recordings.find(item => item.recordingKey === recordingKey(video));
        return target && { ...target, kind: "video", id: "ui-video-" + target.recordingKey, label: video.videoName };
      }}
      initialKey={recordingKey(first)} onClose={onClose} />
  </Stack>;
}

export default function AgentReferencePanel({ windows, activeKey, visible, onSelect, onClose, onHide, overlay, conversationId, account, onAskAboutPdf, onOpenFile, onPip }: {
  onOpenFile: (file: WorkspaceFile) => void;
  onPip: (key: string, floating: boolean) => void;
  windows: ReferenceWindow[]; activeKey: string; visible: boolean;
  onSelect: (key: string) => void; onClose: (key: string) => void; onHide: () => void; overlay?: boolean;
  conversationId?: string; account?: string;
  onAskAboutPdf: AskAboutPdf;
}) {
  const split = useContext(SplitContext);
  const { pathname } = useReferenceLocation();
  const baseId = useId();
  const { data: courses } = useCourses();
  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses]);
  const { layout } = useWorkspace();
  const tabId = (key: string) => `${baseId}-tab-${encodeURIComponent(key)}`;
  const panelId = (key: string) => `${baseId}-window-${encodeURIComponent(key)}`;
  const activeTabId = tabId(activeKey);
  const times = useRef(new Map<string, { recording: string; seconds: number }>());
  const tabList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = tabList.current;
    const tab = document.getElementById(activeTabId)?.parentElement;
    if (!visible || !list || !tab) return;
    const { left, right } = tab.getBoundingClientRect();
    const listLeft = list.getBoundingClientRect().left + list.clientLeft;
    const listRight = listLeft + list.clientWidth;
    if (left < listLeft) list.scrollLeft += left - listLeft;
    else if (right > listRight) list.scrollLeft += right - listRight;
  }, [activeTabId, visible]);
  const closeTab = (key: string, index: number) => {
    const remaining = key === activeKey ? windows[index + 1] ?? windows[index - 1] : windows.find((window) => window.key === activeKey);
    onClose(key);
    if (remaining) document.getElementById(tabId(remaining.key))?.focus({ preventScroll: true });
  };
  return <Stack component="aside" aria-label="引用预览" hidden={!visible}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
          !document.fullscreenElement && !document.querySelector('.MuiModal-root:not([aria-hidden="true"]),dialog[open]')) {
        event.stopPropagation();
        onHide();
      }
    }} sx={{
    position: overlay ? "absolute" : { xs: "absolute", lg: "relative" },
    inset: overlay ? "0" : { xs: "0 0 0 auto", lg: "auto" },
    gridArea: overlay ? "2 / 1 / -1 / -1" : undefined,
    width: overlay ? "100%" : { xs: "min(100%, 430px)", lg: "auto" },
    minWidth: 0, minHeight: 0, zIndex: 2, bgcolor: "background.paper", borderLeft: 1, borderColor: "divider",
    "&[hidden]": { display: "none" },
  }}>
    {!overlay && <SidebarGrip label="引用预览" left={layout === "reverse"} from="lg" min={320} max={layout === "equal" ? Math.max(800, window.innerWidth - 740) : 800} close={onHide}
      preference={layout === "equal" ? "canvas-reference-equal-width" : "canvas-reference-width"} />}
    <Stack direction="row" alignItems="center" sx={{ pr: 0.5, borderBottom: 1, borderColor: "divider" }}>
      <Stack ref={tabList} role="tablist" direction="row" aria-label="引用窗口"
        sx={{ flex: 1, minWidth: 0, minHeight: 38, overflowX: "auto", scrollbarWidth: "thin" }}>
        {windows.map(({ key, reference }, index) => {
          const courseId = reference.kind === "workspace" ? undefined : canvasReferenceCourseId(reference);
          const course = courseId === undefined ? undefined : courseById.get(courseId);
          const code = course && courseNumber(course);
          const label = reference.kind === "workspace" ? reference.label : course?.name && code && code.length < course.name.length
            ? reference.label.replace(course.name, () => code) : courseTitle(reference.label);
          const selected = key === activeKey;
          return <Stack role="presentation" key={key} direction="row" alignItems="center"
            sx={{ flexShrink: 0, pr: 0.25, borderBottom: 2, borderColor: selected ? "primary.main" : "transparent" }}>
            <ButtonBase role="tab" id={tabId(key)} aria-controls={panelId(key)} aria-selected={selected}
              tabIndex={selected ? 0 : -1} title={reference.kind === "workspace" ? reference.file.name : reference.label} onClick={() => onSelect(key)}
              onKeyDown={(event) => {
                if (event.key === "Delete") {
                  event.preventDefault();
                  closeTab(key, index);
                  return;
                }
                const count = windows.length;
                const next = event.key === "ArrowLeft" ? (index + count - 1) % count
                  : event.key === "ArrowRight" ? (index + 1) % count
                  : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : undefined;
                if (next === undefined) return;
                event.preventDefault();
                onSelect(windows[next].key);
                document.getElementById(tabId(windows[next].key))?.focus({ preventScroll: true });
              }}
              sx={{ minHeight: 36, pl: 1.25, pr: 0.5, color: selected ? "primary.main" : "text.secondary" }}>
              <Typography variant="body2" noWrap sx={{ maxWidth: 140 }}>{label}</Typography>
            </ButtonBase>
            <IconButton size="small" aria-label={`关闭 ${reference.label}`} title={`关闭 ${label}`}
              onClick={() => closeTab(key, index)} sx={{ p: 0.25 }}>
              <CloseRoundedIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Stack>;
        })}
      </Stack>
      <IconButton size="small" aria-label="收起引用侧栏" onClick={onHide}><ChevronRightRoundedIcon fontSize="small" /></IconButton>
    </Stack>
    {windows.map(({ key, reference, seekRequest }) => {
      if (reference.kind === "workspace") return <Stack key={key} id={panelId(key)} role="tabpanel" aria-labelledby={tabId(key)}
        hidden={key !== activeKey} sx={{ flex: 1, minHeight: 0, "&[hidden]": { display: "none" } }}>
        <WorkspaceReader reference={reference} active={visible && key === activeKey} onOpenFile={onOpenFile} onAskAboutPdf={onAskAboutPdf} />
      </Stack>;
      const route = referenceRoute(reference);
      const remember = (recording: string, seconds: number) => times.current.set(key, { recording, seconds });
      const promote = () => {
        if (!route) return;
        const position = times.current.get(key);
        const [path, query] = route.slice(1).split("?");
        const params = new URLSearchParams(query);
        if (position) {
          params.set("timeMs", String(Math.round(position.seconds * 1000)));
          params.set("recording", position.recording);
        }
        onHide();
        split.setPage(path + "?" + params);
      };
      const excerpt = reference.kind === "pdfExcerpt" ? reference : undefined;
      const fileSource = reference.kind === "file" ? reference : excerpt?.file;
      const page = reference.kind === "file" ? reference.page : excerpt?.startPage;
      const sheet = reference.kind === "file" ? reference.sheet : excerpt?.sheet;
      const pageRequest = page || sheet ? { page: page ?? 1, sheet, key: seekRequest ?? reference.id } : undefined;
      return <Stack key={key} id={panelId(key)} role="tabpanel" aria-labelledby={tabId(key)} hidden={key !== activeKey}
        sx={{ flex: 1, minHeight: 0, "&[hidden]": { display: "none" } }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ px: 1.5, pt: 0.75 }}>
          <Typography variant="caption" color="text.secondary" title={reference.kind === "video" ?
            reference.timeMs == null ? "整节录像" : formatVideoTimestamp(reference.timeMs / 1000) : undefined}>
            {REFERENCE_KINDS[reference.kind]}
            {excerpt && ` · ${pdfExcerptPageLabel(excerpt)}`}
            {reference.kind === "file" && sheet && " " + sheet}
            {reference.kind === "file" && page !== undefined && ` · 第 ${page} 页`}
          </Typography>
          <Stack direction="row" alignItems="center" flexWrap="wrap" justifyContent="end">
          {route && split.openCompanion && pathname !== route.split("?")[0] && <Button size="small" startIcon={<Columns2 size={15} />}
            onClick={promote}>{split.open ? "在" + split.peerLabel + "打开" : "分屏打开"}{REFERENCE_KINDS[reference.kind]}</Button>}
          {route && !split.openCompanion && <Button component={RouterLink} to={route} state={conversationId ? { agentConversationId: conversationId } : undefined}
            onClick={(event) => {
              if (overlay && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) onHide();
            }}
            endIcon={<OpenInNewRoundedIcon />} size="small">
            在原页面打开
          </Button>}
          </Stack>
        </Stack>
        {excerpt && <Box component="details" open={fileSource ? undefined : true} sx={{ px: 1.5, py: 0.5 }}>
          <Typography component="summary" variant="caption" sx={{ cursor: "pointer" }}>查看摘录</Typography>
          <Typography component="blockquote" variant="body2" sx={{ m: 0, mt: 0.5, pl: 1, borderLeft: 2,
            borderColor: "divider", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflow: "auto" }}>
            {excerpt.text}
          </Typography>
        </Box>}
        <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", overscrollBehaviorY: "contain", p: fileSource ? 0 : 1.5 }}>
          {fileSource && <ReferencedFile active={visible && key === activeKey} source={fileSource} course={fileSource.courseId === null ? undefined : courseById.get(fileSource.courseId)}
            pageRequest={pageRequest} onAskAboutPdf={onAskAboutPdf} />}
          {reference.kind === "assignment" && <ReferencedAssignment {...reference} />}
          {reference.kind === "video" && <ReferencedVideo account={account} reference={reference} seekRequest={seekRequest}
            active={visible && key === activeKey} onProgressTime={remember} onPip={floating => onPip(key, floating)} onClose={() => onClose(key)} />}
          {reference.kind === "videoLesson" && <ReferencedLesson account={account} reference={reference}
            active={visible && key === activeKey} onProgressTime={remember} onPip={floating => onPip(key, floating)} onClose={() => onClose(key)} />}
          {reference.kind === "syllabus" && <SyllabusContent courseId={reference.courseId} compact />}
        </Box>
      </Stack>;
    })}
  </Stack>;
}
