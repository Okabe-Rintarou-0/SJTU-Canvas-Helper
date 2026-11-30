import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import { Alert, Box, Button, ButtonBase, CircularProgress, IconButton, Stack, Typography } from "@mui/material";
import { lazy, Suspense, useId, useLayoutEffect, useMemo } from "react";
import { Link as RouterLink } from "react-router-dom";

import SyllabusContent from "./syllabus_content";
import VideoLibraryPlayer from "./video_library_player";
import { useReferencedFile, useReferencedLesson, useReferencedVideo } from "../lib/agent_reference_resources";
import { canvasReferenceCourseId, REFERENCE_KINDS, referenceRoute, type AgentReference } from "../lib/agent_references";
import { useCourses } from "../lib/hooks";
import { formatVideoTimestamp, recordingKey } from "../lib/video_library";

const FilePreviewContent = lazy(() => import("./preview_modal").then(({ FilePreviewContent }) => ({ default: FilePreviewContent })));
const fillWindow = { height: "100%" };

export type ReferenceWindow = { key: string; reference: AgentReference; seekRequest?: string };

function ReferencedFile({ fileId, courseId, moduleItem }: Extract<AgentReference, { kind: "file" }>) {
  const result = useReferencedFile(fileId, courseId ?? undefined, moduleItem);
  const files = useMemo(() => result?.data ? [result.data] : [], [result?.data]);
  if (result?.error) return <Alert severity="error">无法打开文件。{result.error}</Alert>;
  const loading = <CircularProgress size={22} aria-label="正在读取文件" />;
  if (!files.length) return loading;
  return <Suspense fallback={loading}><FilePreviewContent files={files} bodyStyle={fillWindow} /></Suspense>;
}

function ReferencedVideo({ reference, seekRequest, active, onClose }: {
  reference: Extract<AgentReference, { kind: "video" }>; seekRequest?: string; active: boolean; onClose: () => void;
}) {
  const { scope, recordingKey, timeMs } = reference;
  const result = useReferencedVideo(scope.source, scope.id, recordingKey);
  const video = result?.data;
  const session = useMemo(() => video && { id: recordingKey, title: video.videoName, videos: [video] }, [recordingKey, video]);
  const seconds = timeMs == null ? undefined : timeMs / 1000;
  if (result?.error) return <Alert severity="error">无法打开录像。{result.error}</Alert>;
  if (!session) return <CircularProgress size={22} aria-label="正在读取录像" />;
  return <VideoLibraryPlayer compact visible={active} session={session} initialKey={recordingKey}
    seconds={seconds} seekRequest={seekRequest} onClose={onClose} />;
}

function ReferencedLesson({ reference, active, onClose }: {
  reference: Extract<AgentReference, { kind: "videoLesson" }>; active: boolean; onClose: () => void;
}) {
  const result = useReferencedLesson(reference.recordings);
  if (result?.error) return <Alert severity="error">无法打开整堂课。{result.error}</Alert>;
  if (!result?.data) return <CircularProgress size={22} aria-label="正在读取课堂录像" />;
  const { videos, unavailable } = result.data;
  const first = videos.find((video) => video.playable || video.alternatives?.some((item) => item.playable)) ?? videos[0];
  return <Stack spacing={1}>
    {!!unavailable && <Alert severity="warning">有 {unavailable} 个小节暂时无法打开。</Alert>}
    <VideoLibraryPlayer compact visible={active} session={{ id: reference.lessonId, title: reference.label, videos }}
      initialKey={recordingKey(first)} onClose={onClose} />
  </Stack>;
}

export default function AgentReferencePanel({ windows, activeKey, visible, onSelect, onClose, onHide, overlay }: {
  windows: ReferenceWindow[]; activeKey: string; visible: boolean;
  onSelect: (key: string) => void; onClose: (key: string) => void; onHide: () => void; overlay?: boolean;
}) {
  const baseId = useId();
  const { data: courses } = useCourses();
  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses]);
  const tabId = (key: string) => `${baseId}-tab-${encodeURIComponent(key)}`;
  const panelId = (key: string) => `${baseId}-window-${encodeURIComponent(key)}`;
  const activeTabId = tabId(activeKey);
  useLayoutEffect(() => {
    if (visible) document.getElementById(activeTabId)?.parentElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId, visible]);
  const closeTab = (key: string, index: number) => {
    const remaining = key === activeKey ? windows[index + 1] ?? windows[index - 1] : windows.find((window) => window.key === activeKey);
    onClose(key);
    if (remaining) document.getElementById(tabId(remaining.key))?.focus();
  };
  return <Stack component="aside" aria-label="引用预览" hidden={!visible} sx={{
    position: overlay ? "absolute" : { xs: "absolute", lg: "relative" },
    inset: overlay ? "0" : { xs: "0 0 0 auto", lg: "auto" },
    width: overlay ? "100%" : { xs: "min(100%, 430px)", lg: "auto" },
    minWidth: 0, minHeight: 0, zIndex: 2, bgcolor: "background.paper", borderLeft: 1, borderColor: "divider",
    "&[hidden]": { display: "none" },
  }}>
    <Stack direction="row" alignItems="center" sx={{ pr: 0.5, borderBottom: 1, borderColor: "divider" }}>
      <Stack role="tablist" direction="row" aria-label="引用窗口"
        sx={{ flex: 1, minWidth: 0, minHeight: 38, overflowX: "auto", scrollbarWidth: "thin" }}>
        {windows.map(({ key, reference }, index) => {
          const courseId = canvasReferenceCourseId(reference);
          const course = courseId === undefined ? undefined : courseById.get(courseId);
          const code = course?.course_code?.trim();
          const label = course?.name && code && code.length < course.name.length
            ? reference.label.replace(course.name, () => code) : reference.label;
          const selected = key === activeKey;
          return <Stack role="presentation" key={key} direction="row" alignItems="center"
            sx={{ flexShrink: 0, pr: 0.25, borderBottom: 2, borderColor: selected ? "primary.main" : "transparent" }}>
            <ButtonBase role="tab" id={tabId(key)} aria-controls={panelId(key)} aria-selected={selected}
              tabIndex={selected ? 0 : -1} title={reference.label} onClick={() => onSelect(key)}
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
                document.getElementById(tabId(windows[next].key))?.focus();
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
    {windows.map(({ key, reference, seekRequest }) => (
      <Stack key={key} id={panelId(key)} role="tabpanel" aria-labelledby={tabId(key)} hidden={key !== activeKey}
        sx={{ flex: 1, minHeight: 0, "&[hidden]": { display: "none" } }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ px: 1.5, pt: 0.75 }}>
          <Typography variant="caption" color="text.secondary">
            {REFERENCE_KINDS[reference.kind]}
            {reference.kind === "video" && reference.timeMs != null && ` · ${formatVideoTimestamp(reference.timeMs / 1000)}`}
          </Typography>
          <Button component={RouterLink} to={referenceRoute(reference)} endIcon={<OpenInNewRoundedIcon />} size="small">
            在原页面打开
          </Button>
        </Stack>
        <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", p: 1.5 }}>
          {reference.kind === "file" && <ReferencedFile {...reference} />}
          {reference.kind === "video" && <ReferencedVideo reference={reference} seekRequest={seekRequest}
            active={visible && key === activeKey} onClose={() => onClose(key)} />}
          {reference.kind === "videoLesson" && <ReferencedLesson reference={reference}
            active={visible && key === activeKey} onClose={() => onClose(key)} />}
          {reference.kind === "syllabus" && <SyllabusContent courseId={reference.courseId} compact />}
        </Box>
      </Stack>
    ))}
  </Stack>;
}
