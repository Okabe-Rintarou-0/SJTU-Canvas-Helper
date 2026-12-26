import CourseDirectory from "../components/course_directory";
import { downloadCourseContext } from "../lib/downloads";
import { DownloadCourseContext } from "../lib/download_context";
import PageTaskLists from "../components/page_task_lists";
import { enqueueTask } from "../lib/task_runtime";
import { useLegacyTasks } from "../lib/task_hooks";
import { invoke } from "@tauri-apps/api/core";
import CloudDownloadRoundedIcon from "@mui/icons-material/CloudDownloadRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import RateReviewRoundedIcon from "@mui/icons-material/RateReviewRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import WarningAmberRoundedIcon from "@mui/icons-material/WarningAmberRounded";
import {
  Alert,
  Autocomplete,
  ButtonBase,
  Tab,
  Tabs,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  Collapse,
  FormControl,
  IconButton,
  InputLabel,
  Link as MuiLink,
  MenuItem,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { html, pinyin } from "pinyin-pro";
import { useEffect, useMemo, useState } from "react";

import CommentPanel from "../components/comment_panel";
import CourseFileSelector from "../components/course_file_selector";
import CourseSelect from "../components/course_select";
import FileDownloadTable from "../components/file_download_table";
import GradeStatisticChart from "../components/grade_statistic";
import BasicLayout from "../components/layout";
import { WorkspaceHero } from "../components/workspace_hero";
import { getConfig, saveConfig } from "../lib/config";
import { useAppMessage } from "../lib/message";
import {
  useBaseURL,
  useMe,
  usePreview,
  useTAOrTeacherCourses,
  useSelectedCourse,
  useAutoLoadCourse,
} from "../lib/hooks";
import {
  Assignment,
  Attachment,
  File,
  FileDownloadTask,
  GradeStatistic,
  LOG_LEVEL_ERROR,
  Option,
  Submission,
  User,
} from "../lib/model";
import {
  assignmentIsNotUnlocked,
  attachmentToFile,
  consoleLog,
  formatDate,
} from "../lib/utils";

interface SubmissionGradeProps {
  gradingType: string;
  gradeKey: Option<number | string>;
  disabled: boolean;
  defaultValue: string;
  onSubmit: (grade: string) => void;
}

function SubmissionGrade({
  gradingType,
  gradeKey,
  disabled,
  defaultValue,
  onSubmit,
}: SubmissionGradeProps) {
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    setValue(defaultValue);
  }, [defaultValue, gradeKey]);

  if (gradingType === "pass_fail") {
    return (
      <FormControl fullWidth size="small">
        <Select
          value={value || ""}
          disabled={disabled}
          onChange={(event) => {
            const nextValue = event.target.value;
            setValue(nextValue);
            onSubmit(nextValue);
          }}
        >
          <MenuItem value="complete">完成</MenuItem>
          <MenuItem value="incomplete">未完成</MenuItem>
        </Select>
      </FormControl>
    );
  }

  return (
    <TextField
      value={value}
      disabled={disabled}
      size="small"
      sx={{ width: 90 }}
      placeholder="成绩"
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat) {
          return;
        }
        onSubmit(value);
      }}
    />
  );
}

import { surfaceCardSx } from "../lib/styles";

export default function SubmissionsPage() {
  const [messageApi, contextHolder] = useAppMessage();
  const [operating, setOperating] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const downloadTasks = useLegacyTasks<FileDownloadTask>("submissions", ["attachment"]);
  const [selectedAssignment, setSelectedAssignment] = useState<
    Assignment | undefined
  >(undefined);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachment[]>(
    []
  );
  const [keywords, setKeywords] = useState<string[]>([]);
  const [attachmentToComment, setAttachmentToComment] = useState(-1);
  const [expandedRowKeys, setExpandedRowKeys] = useState<number[]>([]);
  const [reviewTab, setReviewTab] = useState("files");
  const [submittedIds, setSubmittedIds] = useState<Set<number>>();
  const [onlyUngraded, setOnlyUngraded] = useState(false);
  const [boundFiles, setBoundFiles] = useState<File[]>([]);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(20);
  const courses = useTAOrTeacherCourses();
  const me = useMe();
  const baseURL = useBaseURL();

  const usersMap = useMemo(
    () => new Map<number, User>(users.map((user) => [user.id, user])),
    [users]
  );

  const readonlyGrade = selectedAssignment?.needs_grading_count === null;

  const refreshSubmission = async (studentId: number) => {
    const submission = (await invoke("get_single_course_assignment_submission", {
      courseId: selectedCourseId,
      assignmentId: selectedAssignment?.id,
      studentId,
    })) as Submission;
    attachments
      .filter((item) => item.user_id === studentId)
      .forEach((attachment) => {
        attachment.user = usersMap.get(submission.user_id)?.name;
        attachment.user_id = submission.user_id;
        attachment.submitted_at = submission.submitted_at;
        attachment.grade = submission.grade;
        attachment.key = attachment.id;
        attachment.late = submission.late;
        attachment.comments = submission.submission_comments;
      });
    setAttachments(current => current === attachments ? [...attachments] : current);
  };

  const selectedCourse = courses.data.find(course => course.id === selectedCourseId);
  const comments = usePreview({ course: selectedCourse });
  const renderPreviewFooter = (file: File) => {
    const previewedAttachment = attachments.find(attachment => attachment.id === file.id);
    if (!previewedAttachment || !selectedAssignment) return null;
    return (
      <Stack key={previewedAttachment.id} spacing={2} sx={{ mt: 1.5 }}>
        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={1.25}
          alignItems={{ xs: "stretch", sm: "center" }}
        >
          <Typography variant="subtitle2">打分</Typography>
          <Box sx={{ flex: 1 }}>
            <SubmissionGrade
              gradeKey={previewedAttachment.id}
              gradingType={selectedAssignment.grading_type}
              disabled={readonlyGrade}
              defaultValue={previewedAttachment.grade ?? ""}
              onSubmit={(grade) => handleGrade(grade, previewedAttachment)}
            />
          </Box>
        </Stack>
        <CommentPanel
          me={me.data}
          onRefresh={refreshSubmission}
          onPreviewEntry={comments.setPreviewEntry}
          attachment={previewedAttachment}
          assignmentId={selectedAssignment.id}
          courseId={selectedCourseId}
          showInput={true}
          messageApi={messageApi}
        />
      </Stack>
    );
  };
  const { previewer, onHoverEntry, onLeaveEntry, setPreviewEntry } =
    usePreview({ course: selectedCourse, footer: renderPreviewFooter });

  const notSubmitStudents = submittedIds ? users.filter(user => !submittedIds.has(user.id) && user.name !== "测验学生") : [];

  useEffect(() => {
    setPage(0);
  }, [selectedAssignment?.id, keywords, attachments.length, onlyUngraded]);

  const gatherGrades = (items: Attachment[]): [number[], number] => {
    const grades: number[] = [];
    const visitSet = new Set<number>();
    items.forEach((attachment) => {
      const userId = attachment.user_id;
      if (userId == null) return;
      if (visitSet.has(userId)) {
        return;
      }
      visitSet.add(userId);
      if (attachment.grade) {
        grades.push(Number.parseFloat(attachment.grade));
      }
    });
    return [grades, visitSet.size];
  };

  const statistic = useMemo<GradeStatistic>(() => {
    const [grades, total] = gatherGrades(attachments);
    return { grades, total };
  }, [attachments]);

  const handleGrade = async (grade: string, attachment: Attachment) => {
    try {
      await invoke("update_grade", {
        courseId: selectedCourseId,
        assignmentId: selectedAssignment?.id,
        studentId: attachment.user_id,
        grade,
      });
      setAttachments(current => current.map(item => attachments.includes(item) && item.user_id === attachment.user_id ? { ...item, grade } : item));
      messageApi.success("打分成功", 0.5);
    } catch (error) {
      consoleLog(LOG_LEVEL_ERROR, error);
      messageApi.error(error as string);
    }
  };

  const handleGetUsers = async (courseId: number) => {
    if (courseId === -1) {
      return;
    }
    try {
      const nextUsers = (await invoke("list_course_students", {
        courseId,
      })) as User[];
      nextUsers.forEach((user) => (user.key = user.id));
      setUsers(nextUsers);
    } catch (error) {
      messageApi.error(error as string);
    }
  };

  const handleGetAssignments = async (courseId: number) => {
    if (courseId === -1) {
      return;
    }
    try {
      const nextAssignments = (await invoke("list_course_assignments", {
        courseId,
      })) as Assignment[];
      nextAssignments.forEach((assignment) => (assignment.key = assignment.id));
      setAssignments(nextAssignments);
    } catch (error) {
      messageApi.error(error as string);
    }
  };

  const handleGetSubmissions = async (courseId: number, assignmentId: number) => {
    if (courseId === -1 || assignmentId === -1) {
      return;
    }
    try {
      const submissions = (await invoke("list_course_assignment_submissions", {
        courseId,
        assignmentId,
      })) as Submission[];
      setSubmittedIds(new Set(submissions.filter(item => item.submitted_at || item.attachments?.length ||
        item.workflow_state === "submitted" || item.workflow_state === "pending_review").map(item => item.user_id)));
      const nextAttachments: Attachment[] = [];
      submissions.forEach((submission) => {
        const thisAttachments = submission.attachments ?? [];
        thisAttachments.forEach((attachment) => {
          attachment.user = usersMap.get(submission.user_id)?.name;
          attachment.user_id = submission.user_id;
          attachment.submitted_at = submission.submitted_at;
          attachment.grade = submission.grade;
          attachment.key = attachment.id;
          attachment.late = submission.late;
          attachment.comments = submission.submission_comments;
        });
        nextAttachments.push(...thisAttachments);
      });
      setAttachments(nextAttachments);
    } catch (error) {
      messageApi.error(error as string);
    }
  };

  const handleDownloadAttachment = async (attachment: Attachment) => {
    const file = attachmentToFile(attachment);
    const selected = courses.data.find((item) => item.id === selectedCourseId);
    const course = selected ? downloadCourseContext(selected) : undefined;
    enqueueTask({
      id: `attachment:${selectedCourseId}:${file.uuid}`, name: file.display_name,
      source: "submissions", kind: "attachment", data: { file },
      context: courses.data.find((course) => course.id === selectedCourseId)?.name,
      event: { channel: "download://progress", id: file.uuid },
      locks: [`save:${file.display_name}`], stage: "正在下载",
      run: () => invoke("download_file", { file, ...(course ? { course } : {}) }),
      open: () => invoke("open_file", { name: file.display_name, ...(course ? { course } : {}) }),
    });
  };

  const handleCourseSelect = async (courseId: number) => {
    setOperating(true);
    if (courses.data.find((course) => course.id === courseId)) {
      setAttachments([]);
      setSubmittedIds(undefined);
      setAssignments([]);
      setUsers([]);
      setKeywords([]);
      setSelectedAttachments([]);
      setSelectedAssignment(undefined);
      setSelectedCourseId(courseId);
      setExpandedRowKeys([]);
      setAttachmentToComment(-1);
      setBoundFiles([]);
      await Promise.all([handleGetAssignments(courseId), handleGetUsers(courseId)]);
    }
    setOperating(false);
  };

  useAutoLoadCourse(
    (courseId) => void handleCourseSelect(courseId),
    courses.data.length > 0
  );

  const handleAssignmentSelect = async (assignmentId: number) => {
    setOperating(true);
    setReviewTab("files");
    setSubmittedIds(undefined);
    setAttachments([]);
    setKeywords([]);
    setOnlyUngraded(false);
    setSelectedAttachments([]);
    setExpandedRowKeys([]);
    setAttachmentToComment(-1);
    const assignment = assignments.find((item) => item.id === assignmentId);
    if (assignment) {
      setSelectedAssignment(assignment);
      await handleGetSubmissions(selectedCourseId, assignmentId);
    }
    try {
      const config = await getConfig(true);
      setBoundFiles(config.course_assignment_file_bindings?.[assignmentId] ?? []);
    } catch (error) {
      setBoundFiles([]);
      messageApi.error(String(error));
    } finally {
      setOperating(false);
    }
  };

  const handleDownloadSelectedAttachments = () => {
    selectedAttachments.forEach((attachment) => {
      void handleDownloadAttachment(attachment);
    });
  };

  const getAssignmentChipProps = (assignment: Assignment) => {
    const count = assignment.needs_grading_count ?? 0;
    const notUnlocked = assignmentIsNotUnlocked(assignment);
    if (notUnlocked) {
      return { label: "尚未解锁", color: "info" as const };
    }
    if (count === 0) {
      return { label: "暂无待批改", color: "success" as const };
    }
    return { label: `${count} 份待批改`, color: "warning" as const };
  };

  const shouldShow = (attachment: Attachment) => {
    const showAll = keywords.length === 0;
    return attachment.user && (showAll || keywords.includes(attachment.user));
  };

  const bindCourseAssignmentFiles = async (files: File[]) => {
    const config = await getConfig(true);
    if (selectedAssignment) {
      config.course_assignment_file_bindings[selectedAssignment.id] = files;
      await saveConfig(config);
      setBoundFiles(files);
    }
  };

  const visibleAttachments = attachments.filter((attachment) =>
    shouldShow(attachment) && (!onlyUngraded || !attachment.grade?.trim())
  );

  const previewFiles = visibleAttachments.map(attachmentToFile);
  const paginatedAttachments = useMemo(() => {
    const start = page * rowsPerPage;
    return visibleAttachments.slice(start, start + rowsPerPage);
  }, [page, rowsPerPage, visibleAttachments]);

  useEffect(() => {
    setPage(current => Math.min(current, Math.max(0, Math.ceil(visibleAttachments.length / rowsPerPage) - 1)));
  }, [visibleAttachments.length, rowsPerPage]);

  const selectedAttachmentIds = useMemo(
    () => new Set(selectedAttachments.map((attachment) => attachment.id)),
    [selectedAttachments]
  );

  const filterSelectorOptions = (optionName: string, input: string) => {
    const matchFullname = optionName.includes(input);
    if (matchFullname) {
      return true;
    }
    const py = pinyin(optionName, { type: "array" });
    let fc = "";
    for (let i = 0; i < py.length; i += 1) {
      fc += py[i].charAt(0);
    }
    return fc.includes(input) || input.includes(optionName);
  };


  const selectedVisible = visibleAttachments.filter(item => selectedAttachmentIds.has(item.id)).length;
  const queue = [...assignments].sort((a,b) => (b.needs_grading_count ?? 0) - (a.needs_grading_count ?? 0));

  return (
    <BasicLayout>
      {contextHolder}
      <DownloadCourseContext.Provider value={selectedCourse ? downloadCourseContext(selectedCourse) : undefined}>{previewer}{comments.previewer}</DownloadCourseContext.Provider>
      <Stack spacing={3}>
        <WorkspaceHero
          onBackToCourses={selectedCourse ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="提交批改"
          chipIcon={<CloudDownloadRoundedIcon />}
          title="作业批改"
          aside={
            <Box
              sx={{
                width: { xs: "100%", lg: 680 },
                alignSelf: { xs: "stretch", lg: "flex-start" },
              }}
            >
              <CourseSelect
                onChange={setSelectedCourseId}
                disabled={operating}
                courses={courses.data}
                value={selectedCourseId === -1 ? undefined : selectedCourseId}
              />
            </Box>
          }
        />

        {!selectedCourse && !!courses.data.length && <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />}
        {!selectedCourse && !courses.isLoading && !courses.data.length &&
          <Alert severity="info">当前没有可批改的课程，需要教师或助教权限。</Alert>}
        {selectedCourse && !selectedAssignment && <Stack gap={0.5}>
          <Typography variant="subtitle2" color="text.secondary" mb={1}>选择作业 · 待批改数量优先</Typography>
          {queue.map(assignment => {
            const status = getAssignmentChipProps(assignment);
            return <ButtonBase key={assignment.id} disabled={operating} onClick={() => void handleAssignmentSelect(assignment.id)}
              sx={{ justifyContent: "space-between", textAlign: "left", gap: 2, px: 1, py: 2, borderTop: 1,
                borderColor: "divider", "&:hover, &:focus-visible": { bgcolor: "action.hover" } }}>
              <Typography fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{assignment.name}</Typography>
              <Typography variant="body2" flexShrink={0} color={status.color === "warning" ? "warning.main" : "text.secondary"}>{status.label}</Typography>
            </ButtonBase>;
          })}
          {!queue.length && <Typography color="text.secondary">{operating ? "正在读取作业…" : "本课程暂无作业"}</Typography>}
        </Stack>}
        {selectedCourse && selectedAssignment && <>
          <Stack gap={1.5}>
            <Stack direction="row" gap={1.5} alignItems="center" flexWrap="wrap">
              <Button size="small" color="inherit" disabled={operating} onClick={() => setSelectedAssignment(undefined)}>全部作业</Button>
              <Box sx={{ flex:"1 1 280px", minWidth:0 }}>
                <FormControl size="small" fullWidth>
                  <InputLabel id="assignment-select-label">选择作业</InputLabel>
                  <Select
                    labelId="assignment-select-label"
                    label="选择作业"
                    value={selectedAssignment?.id ?? ""}
                    disabled={operating || assignments.length === 0}
                    onChange={(event) =>
                      void handleAssignmentSelect(Number(event.target.value))
                    }
                  >
                    {queue.map((assignment) => {
                      const chip = getAssignmentChipProps(assignment);
                      return (
                        <MenuItem key={assignment.id} value={assignment.id}>
                          <Stack
                            direction="row"
                            spacing={1}
                            alignItems="center"
                            justifyContent="space-between"
                            sx={{ width: "100%" }}
                          >
                            <Typography variant="body2">{assignment.name}</Typography>
                            <Chip
                              size="small"
                              label={chip.label}
                              color={chip.color}
                              variant="outlined"
                              icon={
                                chip.color === "warning" ? (
                                  <WarningAmberRoundedIcon />
                                ) : undefined
                              }
                            />
                          </Stack>
                        </MenuItem>
                      );
                    })}
                  </Select>
                </FormControl>

              </Box>
                {selectedAssignment?.points_possible != null &&
                selectedAssignment.points_possible > 0 ? (
                  <Chip
                    label={`满分 ${selectedAssignment.points_possible} 分`}
                    variant="outlined"
                  />
                ) : null}
                <Button
                  variant="outlined"
                  startIcon={<RefreshRoundedIcon />}
                  disabled={!selectedAssignment || operating}
                  onClick={async () => {
                    setOperating(true);
                    setSelectedAttachments([]);
                    try { await handleGetSubmissions(selectedCourseId, selectedAssignment.id); }
                    finally { setOperating(false); }
                  }}>
                  刷新提交
                </Button>
            </Stack>
            <Tabs value={reviewTab} onChange={(_, value) => setReviewTab(value)} variant="scrollable" aria-label="批改工具">
              <Tab value="files" label={"提交文件 · " + attachments.length} />
              <Tab value="missing" label={"未提交 · " + notSubmitStudents.length} />
              <Tab value="reference" label="参考文件" />
              <Tab value="scores" label="成绩分布" />
            </Tabs>
          </Stack>
          {operating ? <Typography color="text.secondary">正在更新提交…</Typography> : reviewTab === "reference" ? (
            <Box>
                <CourseFileSelector
                  course={selectedCourse}
                  courseId={selectedCourseId}
                  onSelectFiles={bindCourseAssignmentFiles}
                  initialFiles={boundFiles}
                />
            </Box>
          ) : reviewTab === "missing" ? (
            !submittedIds ? <Alert severity="warning">未能读取提交记录，请刷新后重试。</Alert> :
            !notSubmitStudents.length ? <Typography color="text.secondary">没有未提交的学生</Typography> :
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                  {notSubmitStudents.map((student) => (
                    <Tooltip
                      key={student.id}
                      title={
                        <Box>
                          <Typography variant="body2">姓名：{student.name}</Typography>
                          <Typography variant="body2">
                            学号：{student.login_id || "-"}
                          </Typography>
                          {student.email ? (
                            <Typography variant="body2">邮箱：{student.email}</Typography>
                          ) : null}
                        </Box>
                      }
                    >
                      <Chip label={student.name} variant="outlined" />
                    </Tooltip>
                  ))}
                </Stack>
          ) : reviewTab === "scores" ? (
            statistic?.total ? <GradeStatisticChart statistic={statistic} /> : <Typography color="text.secondary">暂无文件评分数据</Typography>
          ) : <Stack spacing={2}>
              <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                <Autocomplete size="small" sx={{ flex: "1 1 270px", maxWidth: 430 }}
                  multiple
                  options={users.map((user) => user.name)}
                  value={keywords}
                  onChange={(_, value) => setKeywords(value)}
                  filterOptions={(options, state) =>
                    options.filter((option) =>
                      filterSelectorOptions(option, state.inputValue)
                    )
                  }
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="筛选学生"
                      placeholder="按姓名或拼音首字母筛选"
                    />
                  )}
                />
                <Button size="small" aria-pressed={onlyUngraded} variant={onlyUngraded ? "contained" : "text"}
                  onClick={() => setOnlyUngraded(!onlyUngraded)}>只看未评分</Button>
                <Typography variant="caption" color="text.secondary" sx={{ mr: "auto" }}>悬停文件按空格预览 · 输入分数后回车保存</Typography>
                {selectedAttachments.length > 0 && <Button size="small" onClick={() => setSelectedAttachments([])}>清空选择</Button>}
                <Button size="small" variant="contained" startIcon={<DownloadRoundedIcon />} disabled={!selectedAttachments.length}
                  onClick={handleDownloadSelectedAttachments}>下载所选 · {selectedAttachments.length}</Button>
              </Stack>
              {selectedAttachments.length > selectedVisible && <Typography variant="caption" color="text.secondary">
                已选文件中有 {selectedAttachments.length - selectedVisible} 份不在当前筛选结果内
              </Typography>}
              {visibleAttachments.length > 0 ? (
                <>
                  <Box
                    sx={{
                      maxHeight: "calc(100dvh - 360px)", minHeight: 180,
                      overflow: "auto",
                    }}
                  >
                    <Table stickyHeader size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell padding="checkbox">
                            <Checkbox
                              inputProps={{ "aria-label": "选择当前筛选结果" }}
                              checked={selectedVisible === visibleAttachments.length}
                              indeterminate={selectedVisible > 0 && selectedVisible < visibleAttachments.length}
                              onChange={(_, checked) => {
                                const visibleIds = new Set(visibleAttachments.map(item => item.id));
                                setSelectedAttachments(previous => [
                                  ...previous.filter(item => !visibleIds.has(item.id)),
                                  ...(checked ? visibleAttachments : []),
                                ]);
                              }}
                            />
                          </TableCell>
                          <TableCell>学生</TableCell>
                          <TableCell>分数</TableCell>
                          <TableCell>文件</TableCell>
                          <TableCell>提交时间</TableCell>
                          <TableCell>状态</TableCell>
                          <TableCell align="right">操作</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {paginatedAttachments.map((attachment) => {
                          const expanded = expandedRowKeys.includes(attachment.id);
                          const checked = selectedAttachmentIds.has(attachment.id);
                          const showInput = attachmentToComment === attachment.id;
                          return (
                            <>
                              <TableRow key={attachment.id} hover selected={checked}>
                                <TableCell padding="checkbox">
                                  <Checkbox
                                    checked={checked}
                                    onChange={(event) => {
                                      setSelectedAttachments((prev) => {
                                        if (event.target.checked) {
                                          return [...prev, attachment];
                                        }
                                        return prev.filter(
                                          (item) => item.id !== attachment.id
                                        );
                                      });
                                    }}
                                  />
                                </TableCell>
                                <TableCell sx={{ maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  <Box
                                    sx={{ overflow: "hidden", textOverflow: "ellipsis" }}
                                    dangerouslySetInnerHTML={{
                                      __html: html(attachment.user || ""),
                                    }}
                                  />
                                </TableCell>
                                <TableCell sx={{ minWidth: 100, maxWidth: 100 }}>
                                  <SubmissionGrade
                                    gradeKey={attachment.grade}
                                    gradingType={
                                      selectedAssignment?.grading_type ?? "points"
                                    }
                                    disabled={readonlyGrade}
                                    defaultValue={attachment.grade ?? ""}
                                    onSubmit={(grade) =>
                                      void handleGrade(grade, attachment)
                                    }
                                  />
                                </TableCell>
                                <TableCell sx={{ minWidth: 120, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis" }}>
                                  <Stack direction="row" spacing={1} alignItems="center" sx={{ overflow: "hidden" }}>
                                    <MuiLink
                                      href={`${baseURL.data}/courses/${selectedCourseId}/gradebook/speed_grader?assignment_id=${selectedAssignment?.id}&student_id=${attachment.user_id}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      underline="hover"
                                      onMouseEnter={() =>
                                        onHoverEntry(attachmentToFile(attachment), previewFiles)
                                      }
                                      onMouseLeave={onLeaveEntry}
                                    >
                                      {attachment.display_name}
                                    </MuiLink>
                                  </Stack>
                                </TableCell>
                                <TableCell sx={{ whiteSpace: "nowrap", px: 1.5 }}>{formatDate(attachment.submitted_at)}</TableCell>
                                <TableCell sx={{ whiteSpace: "nowrap", px: 1.5 }}>
                                  <Chip
                                    size="small"
                                    label={attachment.late ? "迟交" : "按时提交"}
                                    color={attachment.late ? "error" : "success"}
                                    variant="outlined"
                                  />
                                </TableCell>
                                <TableCell align="right" sx={{ minWidth: 132, px: 1 }}>
                                  <Stack
                                    direction="row"
                                    spacing={0.25}
                                    justifyContent="flex-end"
                                    flexWrap="nowrap"
                                  >
                                    {attachment.url ? (
                                      <Tooltip title="下载">
                                        <IconButton
                                          size="small"
                                          onClick={() =>
                                            void handleDownloadAttachment(attachment)
                                          }
                                        >
                                          <DownloadRoundedIcon fontSize="small" />
                                        </IconButton>
                                      </Tooltip>
                                    ) : null}
                                    <Tooltip title="预览">
                                      <IconButton
                                        size="small"
                                        onClick={() =>
                                          setPreviewEntry(attachmentToFile(attachment), previewFiles)
                                        }
                                      >
                                        <VisibilityOutlinedIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                    <Tooltip title="评论">
                                      <IconButton
                                        size="small"
                                        onClick={() => {
                                          setAttachmentToComment(attachment.id);
                                          setExpandedRowKeys((keys) =>
                                            keys.includes(attachment.id)
                                              ? keys
                                              : [...keys, attachment.id]
                                          );
                                        }}
                                      >
                                        <RateReviewRoundedIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                    <Tooltip title="SpeedGrader">
                                      <IconButton
                                        size="small"
                                        component="a"
                                        href={`${baseURL.data}/courses/${selectedCourseId}/gradebook/speed_grader?assignment_id=${selectedAssignment?.id}&student_id=${attachment.user_id}`}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        <OpenInNewRoundedIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                  </Stack>
                                </TableCell>
                              </TableRow>
                              {((attachment.comments?.length ?? 0) > 0 || showInput) && (
                                <TableRow key={`${attachment.id}-detail`}>
                                  <TableCell colSpan={7} sx={{ py: 0 }}>
                                    <Collapse in={expanded} unmountOnExit>
                                      <Box sx={{ p: 2 }}>
                                        {selectedAssignment ? (
                                          <CommentPanel
                                            me={me.data}
                                            onRefresh={refreshSubmission}
                                            onHoverEntry={comments.onHoverEntry}
                                            onLeaveEntry={comments.onLeaveEntry}
                                            onPreviewEntry={comments.setPreviewEntry}
                                            attachment={attachment}
                                            assignmentId={selectedAssignment.id}
                                            courseId={selectedCourseId}
                                            showInput={showInput}
                                            messageApi={messageApi}
                                          />
                                        ) : null}
                                      </Box>
                                    </Collapse>
                                  </TableCell>
                                </TableRow>
                              )}
                            </>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </Box>

                  <TablePagination
                    component="div"
                    count={visibleAttachments.length}
                    page={page}
                    onPageChange={(_, nextPage) => setPage(nextPage)}
                    rowsPerPage={rowsPerPage}
                    onRowsPerPageChange={(event) => {
                      setRowsPerPage(Number(event.target.value));
                      setPage(0);
                    }}
                    rowsPerPageOptions={[10, 20, 50]}
                    labelRowsPerPage="每页文件数"
                    labelDisplayedRows={({ from, to, count }) =>
                      `${from}-${to} / ${count}`
                    }
                  />
                </>
              ) : <Typography color="text.secondary" align="center" py={5}>
                {!submittedIds ? "无法读取提交，请刷新后重试" : attachments.length ? "没有匹配的提交文件" : "此作业没有提交附件"}
              </Typography>}
            </Stack>}
        </>}

        <PageTaskLists>
          <Card sx={surfaceCardSx}>
            <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
              <Stack spacing={2}>
                <Typography variant="h6" sx={{ fontWeight: 800 }}>
                  下载任务
                </Typography>
                <FileDownloadTable tasks={downloadTasks} />
              </Stack>
            </CardContent>
          </Card>
        </PageTaskLists>
      </Stack>
    </BasicLayout>
  );
}
