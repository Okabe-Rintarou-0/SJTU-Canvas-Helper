import { usePageContext } from "../lib/page_agent_context";
import { DownloadIcon } from "../lib/action_icons";
import PageActivity from "../components/page_activity";
import { MessageSquare } from "lucide-react";
import { usePageState } from "../lib/page_memory";
import { useReferencedFile } from "../lib/agent_reference_resources";
import { assignmentSubmissionState, getAssignmentStatus, getRemainingTime } from "../lib/assignment_status";
import { Clock3, ListFilter } from "lucide-react";
import { useWorkspace, splitColumns } from "../lib/workspace_preferences";
import AssignmentRoundedIcon from "@mui/icons-material/AssignmentRounded";
import { downloadCourseContext } from "../lib/downloads";
import { DownloadCourseContext } from "../lib/download_context";
import { invoke } from "@tauri-apps/api/core";
import EditCalendarRoundedIcon from "@mui/icons-material/EditCalendarRounded";
import WorkspaceSelect from "../components/workspace_select";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import LaunchRoundedIcon from "@mui/icons-material/LaunchRounded";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import SendRoundedIcon from "@mui/icons-material/SendRounded";
import {
  Tooltip,
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Avatar,
  Box,
  ButtonBase,
  MenuItem,
  Button,
  Divider,
  Link as MuiLink,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Stack,
  Typography,
} from "@mui/material";
import dayjs from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { positiveReferenceId, type AgentReference } from "../lib/agent_references";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";

import CourseDirectory from "../components/course_directory";
import CourseSelect from "../components/course_select";
import { WorkspaceHero } from "../components/workspace_hero";
import { GradeOverviewChart } from "../components/grade_overview";
import BasicLayout from "../components/layout";
import CanvasAgentDock, { CanvasAgentReferenceButton } from "../components/canvas_agent_dock";
import { ListSkeleton } from "../components/skeleton";
import ModifyDDLModal from "../components/modify_ddl_modal";
import { SubmitModal } from "../components/submit_modal";
import { useBaseURL, useCourses, useMe, usePreview, useSelectedCourse, useAutoLoadCourse } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import { Assignment, Attachment, File, GradeStatus, LOG_LEVEL_ERROR, Submission } from "../lib/model";
import {
  attachmentToFile,
  consoleLog,
  formatCompactDate,
  getBaseDate,
} from "../lib/utils";

import { surfaceCardSx } from "../lib/styles";

const scoreNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

type AssignmentFileLink = { courseId: number; fileId: number; label: string };

function LinkedFileRow({ link, render }: { link: AssignmentFileLink; render: (file: File) => ReactNode }) {
  const result = useReferencedFile(link.fileId, link.courseId);
  if (result?.data) return render(result.data);
  return <Stack direction="row" justifyContent="space-between" spacing={1} py={0.5}>
    <Typography variant="body2">{link.label}</Typography>
    <Typography variant="body2" color="text.secondary">
      {result?.error ? "无法读取文件，请在 Canvas 查看" : "正在读取文件…"}
    </Typography>
  </Stack>;
}

function assignmentIndexEntry(assignment: Assignment, staff: boolean, now: number) {
  const dates = staff ? getBaseDate(assignment.all_dates) ?? assignment : assignment;
  const due = dates.due_at ? Date.parse(dates.due_at) : NaN;
  const lock = dates.lock_at ? Date.parse(dates.lock_at) : NaN;
  const closes = Number.isFinite(lock) && (!Number.isFinite(due) || lock < due);
  const time = closes ? lock : Number.isFinite(due) ? due : Infinity;
  const unlock = dates.unlock_at ? Date.parse(dates.unlock_at) : NaN;
  const state = getAssignmentStatus(assignment, !staff, dayjs(now));
  const past = time <= now;
  const pending = staff || assignmentSubmissionState(assignment).unfinished;
  const rank = !pending ? 3 : past ? 2 : unlock > now ? 1 : 0;
  const status = staff ? past ? "已截止" : unlock > now ? "尚未开放" : "进行中" : state.label;
  const urgent = rank === 0 && time - now <= 86_400_000;
  const color = rank === 2 || urgent ? "error.main" : rank === 0 ? "primary.main" : "text.secondary";
  const date = Number.isFinite(time) ? dayjs(time).format(dayjs(time).year() === dayjs(now).year() ? "M/D HH:mm" : "YYYY/M/D HH:mm")
    + (closes ? " 关闭" : " 截止") : "无截止时间";
  const countdown = urgent ? getRemainingTime(dayjs(time), dayjs(now))
    : rank === 1 ? dayjs(unlock).format("M/D HH:mm") + " 开放" : undefined;
  return { assignment, time, rank, status, date, color, pending, countdown, Icon: state.Icon };
}

export default function AssignmentsPage() {
  const { layout } = useWorkspace();
  const [messageApi, contextHolder] = useAppMessage();
  const [operating, setOperating] = useState(false);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();

  const [linksMap, setLinksMap] = useState<Record<number, AssignmentFileLink[]>>({});
  const submissionRequests = useRef(new Map<number, symbol>());
  const [showModifyDDLModal, setShowModifyDDLModal] = useState(false);
  const [assignmentToModify, setAssignmentToModify] = useState<Assignment | undefined>();
  const [submissionTarget, setSubmissionTarget] = useState<{ courseId: number; assignment: Assignment }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const agentDock = useCanvasAgentDock();
  const linkedCourseId = positiveReferenceId(searchParams.get("id"));
  const linkedAssignmentId = positiveReferenceId(searchParams.get("assignmentId"));
  const appliedLink = useRef<string>();
  const assignmentRequest = useRef(0);
  const requestedCourse = useRef<number>();
  useEffect(() => () => { requestedCourse.current = undefined; }, []);
  const viewKey = "assignments:" + selectedCourseId;
  const [onlyShowUnfinished, setOnlyShowUnfinished] = usePageState(viewKey + ":pending", false);
  const [focusedAssignmentId, setFocusedAssignmentId] = usePageState<number | undefined>(viewKey + ":focus", undefined);
  const courses = useCourses();
  const selectedCourse = courses.data.find((course) => course.id === selectedCourseId);
  const { previewer, onHoverEntry, onLeaveEntry, setPreviewEntry } = usePreview({
    readerKey: viewKey + ":" + focusedAssignmentId, course: selectedCourse,
    askFile: agentDock.active ? (file, page) => agentDock.show({ kind: "file", page, fileId: file.id, label: file.display_name,
      id: "ui-file-" + file.id, courseId: selectedCourseId }) : undefined,
  });
  const me = useMe();
  const baseURL = useBaseURL();

  useEffect(() => {
    if (!linkedCourseId) return;
    if (!linkedAssignmentId) setSearchParams({}, { replace: true });
    setSelectedCourseId(linkedCourseId);
  }, [linkedCourseId, linkedAssignmentId, location.key, setSearchParams, setSelectedCourseId]);

  const gradeMap = useMemo(() => {
    const grades = new Map<number, GradeStatus>();
    assignments.forEach((assignment) => {
      const grade = assignment.submission?.grade?.trim();
      if (
        assignment.submission?.workflow_state !== "graded" ||
        !grade ||
        assignment.grading_type !== "points" ||
        assignment.points_possible == null
      )
        return;

      const actualGrade = Number(grade);
      if (!Number.isFinite(actualGrade)) return;
      grades.set(assignment.id, {
        assignmetName: assignment.name,
        actualGrade,
        maxGrade: Math.max(assignment.points_possible, actualGrade),
      });
    });
    return grades;
  }, [assignments]);

  const isTAOrTeacher = (courseId: number) => {
    const course = courses.data.find((item) => item.id === courseId);
    return (
      course !== undefined &&
      course.enrollments.find(
        (enrollment) => enrollment.role === "TaEnrollment" || enrollment.role === "TeacherEnrollment"
      ) !== undefined
    );
  };

  const staff = isTAOrTeacher(selectedCourseId);
  const filterUnfinished = !staff && onlyShowUnfinished;
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setClock(Date.now());
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);

  const handleGetAssignments = async (courseId: number, focusId?: number) => {
    if (courseId === -1) return;
    if (requestedCourse.current !== courseId) {
      setAssignments([]);
      requestedCourse.current = courseId;
    }
    const request = ++assignmentRequest.current;
    setOperating(true);
    try {
      const nextLinksMap: Record<number, AssignmentFileLink[]> = {};
      const nextAssignments = await invoke<Assignment[]>("list_course_assignments", { courseId });
      if (request !== assignmentRequest.current) return;
      nextAssignments.forEach((assignment) => dealWithDescription(assignment, nextLinksMap));
      setLinksMap(nextLinksMap);
      setAssignments(nextAssignments);
      submissionRequests.current.clear();
      const found = focusId && nextAssignments.some(({ id }) => id === focusId) ? focusId : undefined;
      if (focusId) setFocusedAssignmentId(found);
      if (focusId && !found) messageApi.error("该课程中找不到引用的作业。");
    } catch (error) {
      if (request === assignmentRequest.current) messageApi.error(error as string);
    } finally {
      if (request === assignmentRequest.current) setOperating(false);
    }
  };

  const handleDownloadAttachment = async (file: File) => {
    const course = courses.data.find((item) => item.id === selectedCourseId);
    try {
      await invoke("download_file", { file, ...(course ? { course: downloadCourseContext(course) } : {}) });
      messageApi.success("下载成功", 0.5);
    } catch (error) {
      messageApi.error(`下载失败：${error}`);
    }
  };

  useAutoLoadCourse((courseId) => {
    if (
      courseId === linkedCourseId &&
      linkedAssignmentId &&
      (appliedLink.current !== location.key || requestedCourse.current === courseId)
    )
      return;
    void handleGetAssignments(courseId);
  }, courses.data.length > 0 && (!linkedAssignmentId || !linkedCourseId || selectedCourseId === linkedCourseId || appliedLink.current === location.key));

  useEffect(() => {
    if (
      appliedLink.current === location.key ||
      !linkedCourseId ||
      !linkedAssignmentId ||
      selectedCourseId !== linkedCourseId
    )
      return;
    appliedLink.current = location.key;
    setOnlyShowUnfinished(false);
    void handleGetAssignments(linkedCourseId, linkedAssignmentId);
    // The route is an initial selection, so later filter and course changes remain interactive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCourseId, linkedAssignmentId, location.key, selectedCourseId]);

  const dealWithDescription = (assignment: Assignment, nextLinksMap: Record<number, AssignmentFileLink[]>) => {
    if (!assignment.description) {
      return;
    }
    const parser = new DOMParser();
    const document = parser.parseFromString(assignment.description, "text/html");
    const anchorTags = document.querySelectorAll("a");
    const links = new Map<number, AssignmentFileLink>();
    anchorTags.forEach(anchor => {
      anchor.setAttribute("target", "_blank");
      const href = anchor.getAttribute("href");
      if (!href) return;
      let url: URL;
      try {
        url = new URL(href, baseURL.data);
      } catch {
        return;
      }
      if (url.origin !== new URL(baseURL.data).origin || url.username || url.password) return;
      const match = url.pathname.match(/^\/courses\/(\d+)\/files(?:\/(\d+)(?:\/(?:download|preview|file_preview))?)?\/?$/);
      if (!match) return;
      const courseId = positiveReferenceId(match[1]);
      const fileId = positiveReferenceId(match[2] ?? url.searchParams.get("preview"));
      if (courseId && fileId && !links.has(fileId)) {
        links.set(fileId, { courseId, fileId, label: anchor.textContent?.trim() || "课程文件" });
      }
    });
    nextLinksMap[assignment.id] = [...links.values()];
    assignment.description = document.body.innerHTML;
  };

  const [pendingSubmission, setPendingSubmission] = useState<symbol>();
  const loadSubmissionDetails = useCallback(
    async (assignmentId: number, refresh = false) => {
      const requests = submissionRequests.current;
      if (staff || (!refresh && requests.has(assignmentId))) return;

      const request = Symbol();
      const courseId = selectedCourseId;
      requests.set(assignmentId, request);
      setPendingSubmission(request);
      try {
        const submission = await invoke<Submission>("get_my_single_submission", { courseId, assignmentId });
        if (requests.get(assignmentId) !== request) return;
        setAssignments((current) =>
          current.map((assignment) =>
            assignment.course_id === courseId && assignment.id === assignmentId
              ? { ...assignment, submission }
              : assignment
          )
        );
      } catch (error) {
        if (requests.get(assignmentId) !== request) return;
        requests.delete(assignmentId);
        consoleLog(LOG_LEVEL_ERROR, error);
        messageApi.error(`加载出错：${error}`);
      } finally {
        setPendingSubmission(current => current === request ? undefined : current);
      }
    },
    [staff, selectedCourseId, messageApi]
  );

  const entries = (requestedCourse.current === selectedCourseId ? assignments : []).map(assignment => assignmentIndexEntry(assignment, staff, clock));
  const pendingCount = entries.filter(row => row.pending).length;
  const queue = entries.filter(row => !filterUnfinished || row.pending)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.rank < 2
          ? a.time - b.time
          : (Number.isFinite(b.time) ? b.time : 0) - (Number.isFinite(a.time) ? a.time : 0))
    );
  const current = queue.find((row) => row.assignment.id === focusedAssignmentId) ?? queue[0];
  const currentId = current?.assignment.id;
  const assignmentReference = (assignment: Assignment): AgentReference => ({
    id: "assignment:" + assignment.course_id + ":" + assignment.id, kind: "assignment",
    courseId: assignment.course_id, assignmentId: assignment.id, label: assignment.name,
  });
  usePageContext(selectedCourse ? {
    courseId: selectedCourse.id,
    references: current ? [assignmentReference(current.assignment)] : [],
  } : undefined);
  const reader = useRef<HTMLElement>(null);
  const index = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!currentId || operating || requestedCourse.current !== selectedCourseId) return;
    setFocusedAssignmentId(currentId);
    void loadSubmissionDetails(currentId);
  }, [currentId, operating, selectedCourseId, loadSubmissionDetails, setFocusedAssignmentId]);

  const previousAssignment = useRef<number>();
  useEffect(() => {
    const previous = previousAssignment.current;
    previousAssignment.current = currentId;
    if (!currentId) return;
    const panel = reader.current;
    if (previous && panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView?.({ block: "start" });
    const list = index.current;
    const item = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list && item) {
      const bounds = item.getBoundingClientRect();
      const area = list.getBoundingClientRect();
      if (bounds.top < area.top) list.scrollTop += bounds.top - area.top;
      if (bounds.bottom > area.bottom) list.scrollTop += bounds.bottom - area.bottom;
    }
  }, [currentId]);

  const handleDeleteComment = async (commentId: number, assignmentId: number) => {
    try {
      await invoke("delete_my_submission_comment", {
        courseId: selectedCourseId,
        assignmentId,
        commentId,
      });
      messageApi.success("删除成功", 0.5);
      await loadSubmissionDetails(assignmentId, true);
    } catch (error) {
      consoleLog(LOG_LEVEL_ERROR, error);
      messageApi.error(error as string);
    }
  };

  const renderFile = (file: File, files: File[], courseId: number, attachment?: Attachment) => (
      <Stack
        key={file.id}
        data-quick-look="" onMouseEnter={event => onHoverEntry(file, files, event.currentTarget)}
        onMouseMove={event => onHoverEntry(file, files, event.currentTarget)}
        onMouseLeave={onLeaveEntry}
        direction="row"
        alignItems="center"
        flexWrap="wrap"
        gap={1}
        py={0.5}
      >
        <MuiLink
          component="button"
          underline="hover"
          sx={{ textAlign: "left", flex: "1 1 180px", overflowWrap: "anywhere" }}
          {...agentDock.referenceDragProps(file.id > 0 ? {
            kind: "file", id: "ui-file-" + file.id, fileId: file.id, courseId,
            label: file.display_name,
          } : undefined, baseURL.data)}
          onClick={event => {
            if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget))
              setPreviewEntry(file, files);
          }}
        >
          {file.display_name}
        </MuiLink>
        {attachment && (
          <Typography variant="caption" color={attachment.late ? "warning.main" : "text.secondary"}>
            {formatCompactDate(attachment.submitted_at)} · {attachment.late ? "迟交" : "按时提交"}
          </Typography>
        )}
        <Button
          size="small"
          startIcon={<VisibilityOutlinedIcon />}
          onClick={() => setPreviewEntry(file, files)}
        >
          预览
        </Button>
        {file.url && (
          <Button
            size="small"
            startIcon={<DownloadIcon size={16} />}
            onClick={() => void handleDownloadAttachment(file)}
          >
            下载
          </Button>
        )}
      </Stack>
    );

  const renderAssignment = (assignment: Assignment) => {
    if (!selectedCourse) return null;
    const submission = assignment.submission ?? undefined;
    const attachments =
      submission?.attachments?.map((attachment) => ({
        ...attachment,
        submitted_at: submission.submitted_at,
        late: submission.late,
        key: attachment.id,
      })) ?? [];
    const submittedFiles = attachments.map(attachmentToFile);
    const submissionComments = submission?.submission_comments ?? [];
    const dates = staff ? getBaseDate(assignment.all_dates) ?? assignment : assignment;
    const now = dayjs();
    const unlock = dates.unlock_at ? dayjs(dates.unlock_at) : null;
    const due = dates.due_at ? dayjs(dates.due_at) : null;
    const lock = dates.lock_at ? dayjs(dates.lock_at) : null;
    const upcoming = unlock?.isAfter(now);
    const overdue = due?.isValid() && !due.isAfter(now);
    const closed = lock?.isValid() && !lock.isAfter(now);
    const dateLabels = [
      [upcoming ? "开放于" : "开放", formatCompactDate(dates.unlock_at)],
      [overdue ? "已截止" : "截止", formatCompactDate(dates.due_at)],
      [closed ? "已关闭" : "关闭", lock && due?.isSame(lock) ? "" : formatCompactDate(dates.lock_at)],
    ].filter(([, value]) => value);
    const { required, redo, submitted: hasAttempt, graded, missing, unfinished } = assignmentSubmissionState(assignment);
    const submitted = hasAttempt || (graded && !missing);
    const grade = submission?.grade?.trim();
    const missed = unfinished && (missing || (submission?.workflow_state === "unsubmitted" && (closed || overdue)));
    const status = getAssignmentStatus(assignment, true, now);
    const stats = assignment.score_statistics;
    const points = assignment.points_possible;
    const pointsGrade = assignment.grading_type === "points";
    const allowSubmit = !staff && !!submission && !submission.excused && !assignment.locked_for_user && required && assignment.published !== false &&
      assignment.submission_types?.includes("online_upload") && !closed && !overdue && !upcoming;
    const reference = assignmentReference(assignment);

    return (
      <Box
        component="article"
        ref={reader}
        key={assignment.id}
        sx={{
          minWidth: 0,
          scrollMarginTop: "24px",
          maxWidth: 900,
          width: "100%",
          mx: "auto",
          pb: 4,
        }}
      >
        <Stack direction={{ xs: "column", md: "row" }} justifyContent="space-between" gap={1}>
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" alignItems="center" gap={0.5}>
              <Typography
                component="h2"
                variant="h5"
                fontWeight={700}
                sx={{ overflowWrap: "anywhere" }}
                {...agentDock.referenceDragProps(reference, baseURL.data)}
              >
                {assignment.name}
              </Typography>
              {agentDock.active && (agentDock.open ? <CanvasAgentReferenceButton onClick={() => agentDock.show(reference)} /> :
                <Button size="small" sx={{ flexShrink: 0, ml: 1 }} startIcon={<MessageSquare size={15}/>}
                  onClick={() => agentDock.show(reference)}>问 Agents</Button>)}
            </Stack>
            <Stack direction="row" flexWrap="wrap" columnGap={2} rowGap={0.25} sx={{ mt: 0.5 }}>
              {dateLabels.map(([label, value]) => (
                <Typography
                  key={label}
                  variant="caption"
                  color={label.startsWith("已") ? "warning.main" : "text.secondary"}
                >
                  {label} {value}
                </Typography>
              ))}
              {!dateLabels.length && (
                <Typography variant="caption" color="text.secondary">
                  未设时间
                </Typography>
              )}
            </Stack>
          </Box>
          {(grade || points != null || stats) && (
            <Box sx={{ textAlign: { md: "right" }, flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
              <Typography variant="body2" color="text.secondary">
                {grade && (
                  <>
                    我的得分{" "}
                    <Box component="strong" sx={{ color: "text.primary" }}>
                      {grade}
                    </Box>
                  </>
                )}
                {grade && points != null && pointsGrade && <> / {points} 分</>}
                {points != null && !(grade && pointsGrade) && (
                  <>
                    {grade ? " · " : ""}满分 {points}
                  </>
                )}
                {!staff && !grade && points != null && assignment.grading_type !== "not_graded" && " · 未评分"}
              </Typography>
              {stats && (
                <Typography variant="caption" color="text.secondary">
                  班级均分 {scoreNumber.format(stats.mean)} · 最低 {scoreNumber.format(stats.min)} · 最高{" "}
                  {scoreNumber.format(stats.max)}
                </Typography>
              )}
            </Box>
          )}
        </Stack>

        <Stack
          direction="row"
          alignItems="center"
          flexWrap="wrap"
          gap={1}
          sx={{ mt: 1.5, pb: 2, borderBottom: 1, borderColor: "divider" }}
        >
          <Button
            size="small"
            component="a"
            href={assignment.html_url}
            target="_blank"
            rel="noreferrer"
            startIcon={<LaunchRoundedIcon />}
          >
            在 Canvas 打开
          </Button>
          <Box sx={{ flex: 1 }} />
          {staff ? (
            <Button
              size="small"
              startIcon={<EditCalendarRoundedIcon />}
              onClick={() => {
                setShowModifyDDLModal(true);
                setAssignmentToModify(assignment);
              }}
            >
              修改日期
            </Button>
          ) : allowSubmit && (redo || (!submitted && (submission?.workflow_state === "unsubmitted" || (graded && missing)))) ? (
            <Button
              size="small"
              variant="contained"
              startIcon={<SendRoundedIcon />}
              onClick={() => {
                setSubmissionTarget({ courseId: selectedCourseId, assignment });
              }}
            >
              {redo ? "重新提交" : missing ? "补交作业" : "提交作业"}
            </Button>
          ) : (
            <Typography variant="body2" color={missed ? "warning.main" : "text.secondary"}>
              {status.label}
            </Typography>
          )}
        </Stack>
        <Stack spacing={3} sx={{ pt: 2 }}>
          <Box>
            {assignment.description ? (
              <Box
                sx={{
                  lineHeight: 1.85,
                  overflowWrap: "anywhere",
                  overflowX: "auto",
                  "& > :first-child": { mt: 0 },
                  "& a": {
                    color: "primary.main",
                  },
                  "& img": {
                    maxWidth: "100%",
                  },
                }}
                dangerouslySetInnerHTML={{
                  __html: assignment.description,
                }}
              />
            ) : (
              <Typography variant="body2" color="text.secondary">
                暂无作业描述。
              </Typography>
            )}
          </Box>

          {!!linksMap[assignment.id]?.length && (
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1.25 }}>
                作业附件
              </Typography>
              {linksMap[assignment.id].map(link => <LinkedFileRow key={link.fileId} link={link}
                render={file => renderFile(file, [file], link.courseId)} />)}
            </Box>
          )}

          {submissionComments.length > 0 && (
            <Box>
              <Typography variant="subtitle1" fontWeight={700}>
                历史评论
              </Typography>
              <List disablePadding>
                {submissionComments.map((comment, index) => (
                  <Box key={comment.id}>
                    <ListItem
                      alignItems="flex-start"
                      secondaryAction={
                        comment.author_id === me.data?.id ? (
                          <Button
                            color="error"
                            variant="text"
                            size="small"
                            onClick={() => void handleDeleteComment(comment.id, assignment.id)}
                          >
                            删除
                          </Button>
                        ) : undefined
                      }
                    >
                      <ListItemAvatar>
                        <Avatar src={baseURL.data + comment.avatar_path} />
                      </ListItemAvatar>
                      <ListItemText primary={comment.author_name} secondary={comment.comment} />
                    </ListItem>
                    {index !== submissionComments.length - 1 ? <Divider component="li" /> : null}
                  </Box>
                ))}
              </List>
            </Box>
          )}

          {(submitted || attachments.length > 0) && (
            <Box>
              <Typography variant="subtitle1" fontWeight={700}>
                我的提交
              </Typography>
              {submittedFiles.map((file, index) => renderFile(file, submittedFiles, selectedCourseId, attachments[index]))}
              {!attachments.length && submission?.submitted_at && (
                <Typography variant="body2" color="text.secondary">
                  {formatCompactDate(submission.submitted_at)}
                </Typography>
              )}
              {submitted && !redo && allowSubmit && (
                <Button
                  size="small"
                  sx={{ mt: 1 }}
                  startIcon={<SendRoundedIcon />}
                  onClick={() => {
                    setSubmissionTarget({ courseId: selectedCourseId, assignment });
                  }}
                >
                  重新提交
                </Button>
              )}
            </Box>
          )}
        </Stack>
      </Box>
    );
  };

  return (
    <BasicLayout>
      {operating ? <PageActivity label="正在读取作业"/> : pendingSubmission && <PageActivity label="正在更新提交状态"/>}
      <CanvasAgentDock
        {...agentDock}
        courses={courses.data}
        priorityCourseId={selectedCourseId > 0 ? selectedCourseId : undefined}
      >
        {contextHolder}
        <DownloadCourseContext.Provider value={selectedCourse ? downloadCourseContext(selectedCourse) : undefined}>
          {previewer}
        </DownloadCourseContext.Provider>
        {assignmentToModify ? (
          <ModifyDDLModal
            open={showModifyDDLModal}
            assignment={assignmentToModify}
            handleCancel={() => setShowModifyDDLModal(false)}
            onRefresh={() => void handleGetAssignments(selectedCourseId)}
            onSuccess={() => {
              setShowModifyDDLModal(false);
              void handleGetAssignments(selectedCourseId);
            }}
            courseId={selectedCourseId}
          />
        ) : null}
        {submissionTarget && (
          <SubmitModal
            open
            allowed_extensions={submissionTarget.assignment.allowed_extensions ?? []}
            courseId={submissionTarget.courseId}
            assignmentId={submissionTarget.assignment.id}
            assignmentName={submissionTarget.assignment.name}
            onCancel={() => setSubmissionTarget(undefined)}
            onSubmit={() => {
              setSubmissionTarget(current => current === submissionTarget ? undefined : current);
              if (requestedCourse.current === submissionTarget.courseId) {
                void loadSubmissionDetails(submissionTarget.assignment.id, true);
              }
            }}
          />
        )}

        <Stack spacing={2} sx={{ width: "100%", maxWidth: 1320, mx: "auto" }}>
          <WorkspaceHero
            onBackToCourses={selectedCourse ? () => {
              assignmentRequest.current++;
              setOperating(false);
              setAssignments([]);
              setSelectedCourseId(-1);
              if (linkedCourseId) setSearchParams({}, { replace: true });
            } : undefined}
            chipLabel="作业管理"
            chipIcon={<AssignmentRoundedIcon />}
            title="作业"
            aside={
              <Box sx={{ width: { xs: "100%", lg: 440 } }}>
                <CourseSelect
                  onChange={setSelectedCourseId}
                  disabled={operating}
                  courses={courses.data}
                  value={selectedCourse?.id}
                />
              </Box>
            }
          />

          <Stack>
            {operating && assignments.length === 0 ? <ListSkeleton items={3} /> : null}
            {selectedCourse && assignments.length > 0 && (
              <Box sx={{ containerType: "inline-size", mt: 1.5 }}>
                <Box
                  sx={{
                    display: "grid",
                    gap: 3,
                    alignItems: "start",
                    gridTemplateColumns: "minmax(0,1fr)",
                    "@container (min-width: 760px)": {
                      ...splitColumns(layout, "clamp(264px, 29%, 368px)", true),
                      columnGap: "clamp(28px, 4cqw, 76px)",
                      "& .assignment-index": { position: "sticky", top: "16px" },
                      "& .assignment-list": { display: "flex" },
                      "& .assignment-switch": { display: "none" },
                    },
                  }}
                >
                  <Stack gap={1} className="assignment-index" sx={{ minWidth: 0 }}>
                    <Stack
                      direction="row"
                      alignItems="center"
                      justifyContent="space-between"
                      flexWrap="wrap"
                      gap={1}
                    >
                      <Typography variant="subtitle2">作业目录 · {queue.length}</Typography>
                      {!staff && <Button size="small" startIcon={<ListFilter size={15} />} aria-pressed={onlyShowUnfinished}
                        aria-label="只看未完成" onClick={() => setOnlyShowUnfinished(value => !value)}
                        sx={{ px: 1, fontSize: 12, color: onlyShowUnfinished ? "primary.main" : "text.secondary",
                          bgcolor: onlyShowUnfinished ? "action.selected" : undefined }}>
                        只看未完成 · {pendingCount}
                      </Button>}
                    </Stack>
                    {current && (
                      <WorkspaceSelect
                        className="assignment-switch"
                        size="small"
                        label="切换作业"
                        value={currentId}
                        onChange={(event) => setFocusedAssignmentId(Number(event.target.value))}
                      >
                        {queue.map(({ assignment, status, date, color }) => (
                          <MenuItem key={assignment.id} value={assignment.id}>
                            <Stack sx={{ minWidth: 0, textAlign: "left" }}>
                              <Typography noWrap variant="body2" fontWeight={600}>{assignment.name}</Typography>
                              <Typography variant="caption" color={color}>{status} · {date}</Typography>
                            </Stack>
                          </MenuItem>
                        ))}
                      </WorkspaceSelect>
                    )}
                    <Stack
                      ref={index}
                      component="nav"
                      aria-label="作业目录"
                      className="assignment-list"
                      gap={0.25}
                      sx={{
                        display: "none",
                        maxHeight: "calc(100dvh - var(--bar-height) - 84px)",
                        overflowY: "auto",
                      }}
                    >
                      {queue.map(({ assignment, status, date, rank, color, countdown, Icon }, i) => (
                        <Box key={assignment.id}>
                          {queue[i - 1]?.rank !== rank && <Typography variant="caption" component="h3"
                            sx={{ fontWeight: 650, color: "text.secondary", px: 1.5, pt: i ? 2 : 0.75, pb: 0.75 }}>
                            {[staff ? "进行中" : "需要处理", "稍后开放", "已过截止时间", "其他作业"][rank]}
                          </Typography>}
                          <ButtonBase aria-current={assignment.id === currentId} onClick={() => setFocusedAssignmentId(assignment.id)}
                            sx={{ display: "flex", width: "100%", alignItems: "stretch", flexDirection: "column", textAlign: "left",
                              gap: .7, px: 1.5, py: 1.35, borderRadius: 1.5, position: "relative",
                              "&:hover, &:focus-visible": { bgcolor: "action.hover" },
                              '&[aria-current="true"]': { bgcolor: "action.selected", "&::before": { content: '""', position: "absolute",
                                left: 0, top: 12, bottom: 12, width: 3, bgcolor: "primary.main", borderRadius: 1 } } }}>
                            <Stack direction="row" alignItems="center" gap={.65} color={color} flexWrap="wrap">
                              {!staff && <Icon sx={{ fontSize: 15 }} />}
                              <Typography variant="caption" fontWeight={650}>{status}</Typography>
                            </Stack>
                            <Typography variant="body2" fontWeight={650} sx={{ overflowWrap: "anywhere" }}>{assignment.name}</Typography>
                            <Tooltip title={countdown ? date : ""} describeChild>
                              <Stack direction="row" alignItems="center" gap={.75} color={countdown ? color : "text.secondary"}>
                                <Clock3 size={13} /><Typography variant="caption" sx={{ fontVariantNumeric: "tabular-nums" }}>
                                  {countdown ?? date}
                                </Typography>
                              </Stack>
                            </Tooltip>
                          </ButtonBase>
                        </Box>
                      ))}
                    </Stack>
                  </Stack>
                  {current ? (
                    renderAssignment(current.assignment)
                  ) : (
                    <Typography color="text.secondary" align="center" py={6}>
                      没有未完成的作业
                    </Typography>
                  )}
                </Box>
              </Box>
            )}

            {!operating && !selectedCourse && courses.data.length > 0 ? (
              <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />
            ) : (
              !operating &&
              (!selectedCourse || assignments.length === 0) && (
                <Typography align="center" variant="body2" color="text.secondary" sx={{ py: 5 }}>
                  {!selectedCourse ? "请选择课程" : "本课程暂无作业"}
                </Typography>
              )
            )}
          </Stack>
          {selectedCourse && gradeMap.size > 0 && (
            <Accordion
              disableGutters
              elevation={0}
              sx={{ ...surfaceCardSx, "&::before": { display: "none" } }}
              slotProps={{ transition: { unmountOnExit: true } }}
            >
              <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                <Typography component="span" variant="subtitle2">
                  成绩概览
                </Typography>
              </AccordionSummary>
              <AccordionDetails>
                <GradeOverviewChart gradeMap={gradeMap} />
              </AccordionDetails>
            </Accordion>
          )}
        </Stack>
      </CanvasAgentDock>
    </BasicLayout>
  );
}
