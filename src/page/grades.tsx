import { usePageContext } from "../lib/page_agent_context";
import { PageAgentAction } from "../components/agent_dock_action";
import { ExportIcon, RefreshIcon } from "../lib/action_icons";
import CourseDirectory from "../components/course_directory";
import { downloadCourseContext, downloadDirectory } from "../lib/downloads";
import { invoke } from "@tauri-apps/api/core";
import AssignmentRoundedIcon from "@mui/icons-material/AssignmentRounded";
import FactCheckRoundedIcon from "@mui/icons-material/FactCheckRounded";
import GroupRoundedIcon from "@mui/icons-material/GroupRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  MenuItem,
  InputAdornment,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TablePagination,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from "@mui/material";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState } from "react";

import CourseSelect from "../components/course_select";
import BasicLayout from "../components/layout";
import GradeStatisticChart from "../components/grade_statistic";
import { WorkspaceHero } from "../components/workspace_hero";
import { TableSkeleton } from "../components/skeleton";
import { useAppMessage } from "../lib/message";
import {
  useAssignments,
  useStudents,
  useTAOrTeacherCourses,
  useUserSubmissions,
  useSelectedCourse,
} from "../lib/hooks";
import {
  Assignment,
  Course,
  GradeStatistic,
  LOG_LEVEL_ERROR,
  Submission,
  User,
} from "../lib/model";
import { assignmentIsEnded, consoleLog } from "../lib/utils";

interface DetailedGradeStatistic {
  eachAssignments: [Assignment, GradeStatistic][];
  total: GradeStatistic;
}

interface ExportInfo {
  fileName: string;
  folderPath: string;
}


export default function GradePage() {
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const courses = useTAOrTeacherCourses(false);
  const selectedCourse = courses.error
    ? undefined
    : courses.data.find((course) => course.id === selectedCourseId);

  usePageContext(selectedCourse ? { courseId: selectedCourse.id } : undefined);
  return (
    <BasicLayout>
      {selectedCourse && <PageAgentAction />}
      <GradeWorkspace
        key={selectedCourse?.id ?? "no-course"}
        courses={courses}
        selectedCourse={selectedCourse}
        selectedCourseId={selectedCourseId}
        setSelectedCourseId={setSelectedCourseId}
      />
    </BasicLayout>
  );
}

function GradeWorkspace({
  courses,
  selectedCourse,
  selectedCourseId,
  setSelectedCourseId,
}: {
  courses: ReturnType<typeof useTAOrTeacherCourses>;
  selectedCourse?: Course;
  selectedCourseId: number;
  setSelectedCourseId: (id: number) => void;
}) {
  const [search, setSearch] = useState("");
  const [assignmentFilter, setAssignmentFilter] = useState("");
  const [currentView, setCurrentView] = useState("overview");
  const [messageApi, contextHolder] = useAppMessage();
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const [editingGrades, setEditingGrades] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(20);
  const [exportInfo, setExportInfo] = useState<ExportInfo>({
    fileName: "",
    folderPath: "",
  });

  const activeCourseId = selectedCourse?.id;
  const students = useStudents(activeCourseId, false);
  const studentIds = useMemo(
    () => students.data.map((student) => student.id),
    [students.data]
  );
  const source = useUserSubmissions(activeCourseId, studentIds, false);
  const userSubmissions = {
    ...source,
    data: useMemo(() => Object.keys(confirmed).length ? source.data.map(student => ({
      ...student,
      submissions: student.submissions.map(submission => {
        const key = student.user_id + "-" + submission.assignment_id;
        return key in confirmed ? { ...submission, grade: confirmed[key] } : submission;
      }),
    })) : source.data, [source.data, confirmed]),
  };
  useEffect(() => setConfirmed({}), [source.data]);
  const assignments = useAssignments(activeCourseId, false);
  const gradeErrors = [students.error, userSubmissions.error, assignments.error].filter(Boolean);
  const permissionDenied = gradeErrors.some((error) =>
    /\b(?:unauthorized|forbidden)\b/i.test(String(error))
  );
  const refreshGrades = () => {
    void students.mutate();
    void assignments.mutate();
  };

  useEffect(() => {
    let disposed = false;
    const initExportInfo = async (course: Course) => {
      const folderPath = await downloadDirectory("export", downloadCourseContext(course));
      if (disposed) return;
      setExportInfo({
        fileName: `${course.name}_成绩`,
        folderPath,
      });
    };

    if (selectedCourse) {
      void initExportInfo(selectedCourse).catch((error) => { if (!disposed) messageApi.error(`读取导出目录失败：${error}`); });
    }
    return () => { disposed = true; };
  }, [selectedCourse, messageApi]);

  const isLoading = useMemo(
    () =>
      courses.isLoading ||
      students.isLoading ||
      userSubmissions.isLoading ||
      assignments.isLoading,
    [
      courses.isLoading,
      students.isLoading,
      userSubmissions.isLoading,
      assignments.isLoading,
    ]
  );

  const studentMap = useMemo(() => {
    const map = new Map<number, User>();
    students.data.forEach((student) => map.set(student.id, student));
    return map;
  }, [students.data]);

  const rows = useMemo(() => {
    return userSubmissions.data
      .map((userSubmission) => {
        const name = studentMap.get(userSubmission.user_id)?.name;
        if (!name) {
          return null;
        }
        const record: Record<string | number, Submission | string | number> = {
          username: name,
          userId: userSubmission.user_id,
          key: `${userSubmission.user_id}${selectedCourseId}`,
        };
        userSubmission.submissions.forEach((submission) => {
          record[submission.assignment_id] = submission;
        });
        return record;
      })
      .filter(Boolean) as Record<string | number, Submission | string | number>[];
  }, [selectedCourseId, studentMap, userSubmissions.data]);

  const matchingRows = useMemo(() => {
    const text = search.trim().toLowerCase();
    return text ? rows.filter(row => {
      const user = studentMap.get(Number(row.userId));
      return [user?.name, user?.login_id, user?.email].some(value => value?.toLowerCase().includes(text));
    }) : rows;
  }, [search, rows, studentMap]);
  const displayedAssignments = assignments.data.filter(item => !assignmentFilter || String(item.id) === assignmentFilter);
  const paginatedRows = useMemo(() => {
    const start = page * rowsPerPage;
    return matchingRows.slice(start, start + rowsPerPage);
  }, [page, matchingRows, rowsPerPage]);

  useEffect(() => {
    setPage(0);
  }, [selectedCourseId, rows.length]);

  const gradeSummary = useMemo(() => {
    const totalAssignments = assignments.data.length;
    const totalStudents = students.data.length;
    const gradedCount = userSubmissions.data.reduce((count, item) => {
      return (
        count +
        item.submissions.filter((submission) => {
          const grade = Number.parseFloat(submission.grade ?? "");
          return !Number.isNaN(grade);
        }).length
      );
    }, 0);
    const pendingAssignments = assignments.data.filter((assignment) =>
      assignmentIsEnded(assignment)
    ).length;

    return {
      totalAssignments,
      totalStudents,
      gradedCount,
      pendingAssignments,
    };
  }, [assignments.data, students.data, userSubmissions.data]);

  const computeGradeStatistics = (): DetailedGradeStatistic => {
    const submissionMap = new Map<number, Submission[]>();
    const studentsTotalGradesMap = new Map<number, number>();

    userSubmissions.data.forEach((userSubmission) => {
      userSubmission.submissions.forEach((submission) => {
        const assignmentId = submission.assignment_id;
        if (!submissionMap.has(assignmentId)) {
          submissionMap.set(assignmentId, []);
        }
        submissionMap.get(assignmentId)!.push(submission);

        if (!studentsTotalGradesMap.has(userSubmission.user_id)) {
          studentsTotalGradesMap.set(userSubmission.user_id, 0);
        }
        const grade = Number.parseFloat(submission.grade ?? "");
        if (!Number.isNaN(grade)) {
          studentsTotalGradesMap.set(
            userSubmission.user_id,
            studentsTotalGradesMap.get(userSubmission.user_id)! + grade
          );
        }
      });
    });

    const eachAssignments = assignments.data
      .filter((assignment) => submissionMap.has(assignment.id))
      .map(
        (assignment) =>
          [assignment, gatherGrades(submissionMap.get(assignment.id)!)] as [
            Assignment,
            GradeStatistic
          ]
      )
      .filter(([_, statistic]) => statistic.grades.length > 0);

    const totalGrades: number[] = [];
    studentsTotalGradesMap.forEach((grades) => totalGrades.push(grades));

    return {
      eachAssignments,
      total: {
        grades: totalGrades,
        total: students.data.length,
      } as GradeStatistic,
    };
  };

  const gatherGrades = (submissions: Submission[]): GradeStatistic => {
    const grades: number[] = [];
    submissions.forEach((submission) => {
      if (!submission.grade) {
        return;
      }
      const grade = Number.parseFloat(submission.grade);
      if (!Number.isNaN(grade)) {
        grades.push(grade);
      }
    });
    return {
      grades,
      total: submissions.length,
    } as GradeStatistic;
  };

  const statistics = currentView === "statistic" ? computeGradeStatistics() : null;

  const validateGrade = (grade: string, assignment: Assignment) => {
    if (grade.length === 0) {
      return true;
    }
    const maxGrade = assignment.points_possible;
    const gradeNumber = Number.parseFloat(grade);
    if (Number.isNaN(gradeNumber)) {
      return false;
    }
    return gradeNumber >= 0 && (!maxGrade || gradeNumber <= maxGrade);
  };

  const handleGrade = async (
    grade: string,
    assignment: Assignment,
    studentId: number
  ) => {
    const key = studentId + "-" + assignment.id;
    if (!activeCourseId || saving.has(key)) return;
    if (!validateGrade(grade, assignment)) {
      messageApi.error("请输入正确格式的评分");
      return;
    }
    setSaving(prev => new Set(prev).add(key));
    try {
      await invoke("update_grade", {
        courseId: activeCourseId,
        assignmentId: assignment.id,
        studentId,
        grade,
      });
      setConfirmed(prev => ({ ...prev, [key]: grade }));
      setEditingGrades(previous => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      messageApi.success("打分成功", 0.5);
    } catch (error) {
      consoleLog(LOG_LEVEL_ERROR, error);
      messageApi.error(`打分时出错：${error}`);
    } finally {
      setSaving(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleSelectExportPath = async () => {
    const selected = await openDialog({
      directory: true,
      defaultPath: exportInfo.folderPath || undefined,
    });
    if (!selected) {
      return;
    }
    const nextPath = Array.isArray(selected) ? selected[0] : selected;
    if (!nextPath) {
      return;
    }
    setExportInfo((prev) => ({ ...prev, folderPath: nextPath }));
  };

  const handleExport = async () => {
    if (!exportInfo.fileName.trim()) {
      messageApi.error("请输入导出文件名");
      return;
    }
    if (!exportInfo.folderPath.trim()) {
      messageApi.error("请选择导出目录");
      return;
    }

    const exportData: string[][] = [];
    const headers: string[] = ["学生"];
    assignments.data.forEach((assignment) => {
      headers.push(assignment.name);
    });
    exportData.push(headers);

    rows.forEach((rowData) => {
      const row: string[] = [String(rowData.username)];
      assignments.data.forEach((assignment) => {
        const submission = rowData[assignment.id] as Submission | undefined;
        row.push(submission?.grade ?? "");
      });
      exportData.push(row);
    });

    let fileName = exportInfo.fileName;
    if (!fileName.endsWith(".xlsx")) {
      fileName += ".xlsx";
    }

    try {
      await invoke("export_excel", {
        data: exportData,
        fileName,
        folderPath: exportInfo.folderPath,
      });
      messageApi.success("导出成功", 0.5);
    } catch (error) {
      consoleLog(LOG_LEVEL_ERROR, error);
      messageApi.error(`导出失败：${error}`);
    }
  };

  let accessNotice;
  if (courses.error) {
    accessNotice = (
      <Alert
        severity="error"
        action={<Button color="inherit" onClick={() => void courses.mutate()}>重试</Button>}
      >
        无法读取课程列表，请重试。
      </Alert>
    );
  } else if (permissionDenied) {
    accessNotice = (
      <Alert severity="warning">
        Canvas 拒绝了此课程的成绩访问请求。请确认你在这门课拥有评分权限，或选择其他课程。
      </Alert>
    );
  } else if (gradeErrors.length > 0) {
    accessNotice = (
      <Alert
        severity="error"
        action={<Button color="inherit" disabled={isLoading} onClick={refreshGrades}>重试</Button>}
      >
        无法读取课程成绩，请重试。
      </Alert>
    );
  } else if (!isLoading && !selectedCourse) {
    let prompt = "请在上方选择课程。";
    if (!courses.data.length) {
      prompt = "成绩管理需要教师或助教权限。当前账号没有可管理成绩的课程。";
    } else if (selectedCourseId > 0) {
      prompt = "当前课程没有成绩管理权限。请在上方选择你担任教师或助教的课程。";
    }
    accessNotice = <Alert severity="info">{prompt}</Alert>;
  }

  return (
    <>
      {contextHolder}
      <Stack spacing={3}>
        <WorkspaceHero
          onBackToCourses={selectedCourse ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="成绩管理"
          chipIcon={<FactCheckRoundedIcon />}
          title="评分册"
          aside={
            <Box
              sx={{
                width: { xs: "100%", lg: 640 },
                alignSelf: { xs: "stretch", lg: "flex-start" },
              }}
            >
              <CourseSelect
                courses={courses.data}
                onChange={setSelectedCourseId}
                value={activeCourseId}
              />
            </Box>
          }
          stats={selectedCourse && !accessNotice ? [
            {
              label: "作业数量",
              value: gradeSummary.totalAssignments,
              icon: <AssignmentRoundedIcon />,
            },
            {
              label: "学生人数",
              value: gradeSummary.totalStudents,
              icon: <GroupRoundedIcon />,
            },
            {
              label: "已评分条目",
              value: gradeSummary.gradedCount,
              icon: <FactCheckRoundedIcon />,
            },
            {
              label: "已截止作业",
              value: gradeSummary.pendingAssignments,
              icon: <ScheduleRoundedIcon />,
            },
          ] : undefined}
        />

        {!selectedCourse && !!courses.data.length && !courses.error &&
          <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />}
        {accessNotice ?? <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" mb={2}>
            <Tabs
              value={currentView}
              onChange={(_, value) => setCurrentView(value)}
              variant="scrollable"
            >
              <Tab value="overview" label="成绩录入" />
              <Tab value="statistic" label="成绩分布" />
              <Tab value="export" label="导出成绩" />
            </Tabs>
            <Button size="small" startIcon={<RefreshIcon size={16} />} onClick={refreshGrades} disabled={isLoading || saving.size > 0}>刷新数据</Button>
          </Stack>

            {isLoading ? (
              <TableSkeleton rows={8} cols={6} />
            ) : currentView === "export" ? (
                    <Stack spacing={2}>
                      <Box>
                        <Typography variant="h6" sx={{ fontWeight: 800 }}>
                          导出成绩
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          导出全部学生与全部作业的已保存成绩，包含当前筛选范围外的数据。
                        </Typography>
                      </Box>
                      <Box
                        sx={{
                          display: "grid",
                          gap: 2,
                          gridTemplateColumns: {
                            xs: "minmax(0, 1fr)",
                            lg: "1fr 1.2fr auto",
                          },
                        }}
                      >
                        <TextField
                          label="导出文件名"
                          value={exportInfo.fileName}
                          onChange={(event) =>
                            setExportInfo((prev) => ({
                              ...prev,
                              fileName: event.target.value,
                            }))
                          }
                          InputProps={{
                            endAdornment: (
                              <InputAdornment position="end">.xlsx</InputAdornment>
                            ),
                          }}
                        />
                        <TextField
                          label="导出目录"
                          value={exportInfo.folderPath}
                          onChange={(event) =>
                            setExportInfo((prev) => ({
                              ...prev,
                              folderPath: event.target.value,
                            }))
                          }
                        />
                        <Button
                          variant="outlined"
                          onClick={() => void handleSelectExportPath()}
                        >
                          选择目录
                        </Button>
                      </Box>
                      <Box>
                        <Button
                          variant="contained"
                          startIcon={<ExportIcon size={16} />}
                          disabled={!rows.length || saving.size > 0} onClick={() => void handleExport()}
                        >
                          导出 Excel
                        </Button>
                      </Box>
                    </Stack>
            ) : currentView === "overview" ? (
              <Stack spacing={3}>
                {rows.length > 0 ? (
                  <>
                    <Stack direction="row" gap={1.5} flexWrap="wrap" alignItems="center">
                      <TextField label="查找学生" size="small" placeholder="姓名、学号或邮箱" type="search"
                        sx={{ flex: "1 1 210px", maxWidth: 340 }} value={search}
                        onChange={event => { setSearch(event.target.value); setPage(0); }} />
                      <TextField label="作业" select size="small" value={assignmentFilter}
                        sx={{ flex: "1 1 240px", maxWidth: 410, minWidth: 0 }}
                        SelectProps={{ displayEmpty: true }} slotProps={{ inputLabel: { shrink: true } }}
                        onChange={event => setAssignmentFilter(event.target.value)}>
                        <MenuItem value="">全部作业</MenuItem>
                        {assignments.data.map(item => <MenuItem key={item.id} value={String(item.id)}>{item.name}</MenuItem>)}
                      </TextField>
                      <Typography variant="body2" color="text.secondary" sx={{ ml: "auto" }}>匹配 {matchingRows.length} 人 · 回车保存分数</Typography>
                    </Stack>
                    <Box sx={{ overflow: "auto", maxHeight: "calc(100dvh - 340px)", minHeight: 140 }}>
                      <Table stickyHeader size="small" aria-label="成绩录入">
                        <TableHead>
                          <TableRow>
                            <TableCell
                              sx={{
                                minWidth: 160,
                                position: "sticky",
                                left: 0,
                                zIndex: 3,
                                bgcolor: "background.paper",
                              }}
                            >
                              学生
                            </TableCell>
                            {displayedAssignments.map((assignment) => (
                              <TableCell key={assignment.id} sx={{ minWidth: 156 }}>
                                <Stack spacing={0.75}>
                                  <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                                    {assignment.name}
                                  </Typography>
                                  <Typography variant="caption" color="text.secondary">
                                    满分 {assignment.points_possible ?? "-"}
                                  </Typography>
                                </Stack>
                              </TableCell>
                            ))}
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {paginatedRows.map((record) => (
                            <TableRow key={String(record.key)} hover>
                              <TableCell
                                sx={{
                                  position: "sticky",
                                  left: 0,
                                  zIndex: 2,
                                  bgcolor: "background.paper",
                                  fontWeight: 600,
                                }}
                              >
                                {String(record.username)}
                              </TableCell>
                              {displayedAssignments.map((assignment) => {
                                const submission = record[
                                  assignment.id
                                ] as Submission | undefined;
                                const isEnded = assignmentIsEnded(assignment);
                                const readonlyGrade =
                                  assignment.needs_grading_count === null;
                                const notSubmitted =
                                  isEnded &&
                                  submission?.workflow_state === "unsubmitted";
                                const inputKey = `${record.userId}-${assignment.id}`;
                                const saved = confirmed[inputKey] ?? submission?.grade ?? "";
                                const displayedValue = editingGrades[inputKey] ?? saved;
                                const dirty = displayedValue !== saved;
                                const busy = saving.has(inputKey);

                                return (
                                  <TableCell key={`${record.key}-${assignment.id}`}>
                                    <Stack spacing={1}>
                                      <TextField
                                        value={displayedValue}
                                        disabled={readonlyGrade || busy}
                                        inputProps={{ "aria-label": record.username + " · " + assignment.name }}
                                        sx={{ maxWidth: 190, "& fieldset": { borderColor: dirty ? "warning.main" : "transparent" },
                                          "& input": { fontVariantNumeric: "tabular-nums", py: 0.75 },
                                          "&:hover": { bgcolor: "action.hover" } }}
                                        size="small"
                                        placeholder="输入分数"
                                        onChange={(event) =>
                                          setEditingGrades((prev) => ({
                                            ...prev,
                                            [inputKey]: event.target.value,
                                          }))
                                        }
                                        onKeyDown={(event) => {
                                          if (event.nativeEvent.isComposing || event.repeat) return;
                                          if (event.key === "Escape") {
                                            setEditingGrades(prev => ({ ...prev, [inputKey]: saved }));
                                            return;
                                          }
                                          if (event.key !== "Enter" || !dirty || busy) return;
                                          void handleGrade(
                                            displayedValue,
                                            assignment,
                                            Number(record.userId)
                                          );
                                        }}
                                      />
                                      {(submission?.late || notSubmitted || readonlyGrade || dirty) && <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                                        {submission?.late ? (
                                          <Chip size="small" label="迟交" color="info" variant="outlined" />
                                        ) : null}
                                        {notSubmitted ? (
                                          <Chip size="small" label="未提交" color="error" variant="outlined" />
                                        ) : null}
                                        {readonlyGrade ? (
                                          <Chip size="small" label="只读" variant="outlined" />
                                        ) : dirty && (
                                          <Typography variant="caption" color="warning.main">{busy ? "保存中…" : "回车保存 · Esc 还原"}</Typography>
                                        )}
                                      </Stack>}
                                    </Stack>
                                  </TableCell>
                                );
                              })}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </Box>

                    <TablePagination
                      component="div"
                      count={matchingRows.length}
                      page={page}
                      onPageChange={(_, nextPage) => setPage(nextPage)}
                      rowsPerPage={rowsPerPage}
                      onRowsPerPageChange={(event) => {
                        setRowsPerPage(Number(event.target.value));
                        setPage(0);
                      }}
                      rowsPerPageOptions={[10, 20, 50]}
                      labelRowsPerPage="每页学生数"
                      labelDisplayedRows={({ from, to, count }) =>
                        `${from}-${to} / ${count}`
                      }
                    />

                    {!matchingRows.length && <Typography color="text.secondary">找不到匹配的学生</Typography>}

                  </>
                ) : (
                  <Alert severity="info" sx={{ borderRadius: "18px" }}>
                    当前课程还没有可展示的评分数据。
                  </Alert>
                )}
              </Stack>
            ) : (
              statistics && <Stack spacing={3}>
                {statistics.total.total > 0 ? (
                  <Card
                    sx={{
                      borderRadius: "8px",
                      border: "1px solid",
                      borderColor: "divider",
                    }}
                  >
                    <CardContent>
                      <Typography variant="h6" sx={{ fontWeight: 800, mb: 2 }}>
                        总分分布
                      </Typography>
                      <GradeStatisticChart
                        statistic={statistics.total}
                        subTitleRenderer={({ average }) => (
                          <Typography variant="body2" color="text.secondary">
                            平均分 <b>{average}</b>
                          </Typography>
                        )}
                      />
                    </CardContent>
                  </Card>
                ) : null}

                {statistics.eachAssignments.map(([assignment, gradeStatistic]) => (
                  <Card
                    key={assignment.id}
                    sx={{
                      borderRadius: "8px",
                      border: "1px solid",
                      borderColor: "divider",
                    }}
                  >
                    <CardContent>
                      <Typography variant="h6" sx={{ fontWeight: 800, mb: 2 }}>
                        {assignment.name}
                      </Typography>
                      <GradeStatisticChart
                        statistic={gradeStatistic}
                        subTitleRenderer={({ average }) => (
                          <Typography variant="body2" color="text.secondary">
                            平均分 <b>{average}</b>
                          </Typography>
                        )}
                      />
                    </CardContent>
                  </Card>
                ))}

                {statistics.eachAssignments.length === 0 &&
                statistics.total.total === 0 ? (
                  <Alert severity="info" sx={{ borderRadius: "18px" }}>
                    暂无统计数据，请先选择课程或刷新成绩。
                  </Alert>
                ) : null}
              </Stack>
            )}
        </Box>}
      </Stack>
    </>
  );
}
