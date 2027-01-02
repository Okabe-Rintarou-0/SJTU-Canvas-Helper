import dayjs, { type Dayjs } from "dayjs";
import type { Assignment } from "./model";
import type { SvgIconComponent } from "@mui/icons-material";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import HelpOutlineRoundedIcon from "@mui/icons-material/HelpOutlineRounded";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import RadioButtonUncheckedRoundedIcon from "@mui/icons-material/RadioButtonUncheckedRounded";
import RemoveCircleOutlineRoundedIcon from "@mui/icons-material/RemoveCircleOutlineRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";

export type AssignmentStatus = {
  label: string;
  Icon: SvgIconComponent;
  color: "default" | "error" | "info" | "success" | "warning";
  needsAction?: boolean;
  resolved?: boolean;
};

const hasPassed = (timestamp: string | null | undefined, now: Dayjs) =>
  Boolean(timestamp && dayjs(timestamp).valueOf() <= now.valueOf());

export const unknownAssignmentStatus: AssignmentStatus = { label: "状态未知", Icon: HelpOutlineRoundedIcon, color: "default" };

export function assignmentSubmissionState(assignment: Assignment) {
  const { submission } = assignment;
  // A reassignment can retain the previous submission and grade.
  const redo = submission?.redo_request === true;
  const submitted = Boolean(submission?.submitted_at) ||
    submission?.workflow_state === "submitted" || submission?.workflow_state === "pending_review";
  const graded = submission?.workflow_state === "graded";
  const missing = submission?.missing === true || submission?.late_policy_status === "missing";
  const required = !assignment.submission_types?.some(type => type === "none" || type === "not_graded");
  const unfinished = required && !submission?.excused && assignment.published !== false &&
    (redo || missing || (!submitted && !graded));
  return { required, redo, submitted, graded, missing, unfinished };
}

export function getAssignmentStatus(assignment: Assignment, isStudent: boolean, now: Dayjs): AssignmentStatus {
  const { submission, needs_grading_count: gradingCount, submission_types: submissionTypes } = assignment;
  if (assignment.published === false) return { label: "未发布", Icon: LockOutlinedIcon, color: "default" };
  if (!isStudent) {
    if (gradingCount == null) return unknownAssignmentStatus;
    return gradingCount > 0
      ? { label: `${gradingCount} 份待批改`, Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true }
      : { label: "暂无待批改", Icon: CheckCircleOutlineRoundedIcon, color: "success", resolved: true };
  }
  if (submission?.excused) return { label: "已免除", Icon: RemoveCircleOutlineRoundedIcon, color: "default", resolved: true };

  const { required, redo, submitted, graded, missing } = assignmentSubmissionState(assignment);
  if (!redo) {
    if (missing && submitted) {
      return { label: `${graded ? "已评分" : "已提交"} · 标记缺交`, Icon: ErrorOutlineRoundedIcon, color: "warning", needsAction: true };
    }
    const late = submission?.late || submission?.late_policy_status === "late" ? "（迟交）" : "";
    if (graded && !missing) {
      return { label: `已评分${late}`, Icon: CheckCircleOutlineRoundedIcon, color: "success", resolved: true };
    }
    if (submission?.workflow_state === "pending_review") {
      return { label: `已提交${late} · 待评分`, Icon: ScheduleRoundedIcon, color: "info", resolved: true };
    }
    if (submitted) {
      return { label: `已提交${late}`, Icon: CheckCircleOutlineRoundedIcon, color: "success", resolved: true };
    }
    if (!required) {
      return { label: "无需提交", Icon: RemoveCircleOutlineRoundedIcon, color: "default", resolved: true };
    }
    // Missing data, or a workflow state we don't understand, cannot establish
    // that a student has failed to submit their work.
    if (!submission || !submissionTypes?.length ||
      (submission.workflow_state !== "unsubmitted" && !(graded && missing))) {
      return unknownAssignmentStatus;
    }
  }

  const { due_at: due, lock_at: lock, unlock_at: unlock } = assignment;
  if (hasPassed(lock, now)) {
    return { label: redo ? "已关闭 · 待重新提交" : "已关闭 · 未提交", Icon: LockOutlinedIcon, color: "error" };
  }
  if (unlock && dayjs(unlock).isAfter(now)) {
    return { label: redo ? "待重新提交 · 尚未开放" : "尚未开放", Icon: ScheduleRoundedIcon, color: "info" };
  }
  if (assignment.locked_for_user) {
    return { label: redo ? "待重新提交 · 已锁定" : "已锁定", Icon: LockOutlinedIcon, color: "default" };
  }
  if (hasPassed(due, now)) {
    return { label: redo ? "逾期待重新提交" : "逾期未交", Icon: ErrorOutlineRoundedIcon, color: "error", needsAction: true };
  }
  if (redo) return { label: "待重新提交", Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true };
  if (missing) return { label: "标记缺交", Icon: ErrorOutlineRoundedIcon, color: "error", needsAction: true };
  const onPaper = submissionTypes?.includes("on_paper");
  return { label: onPaper ? "待线下提交" : submissionTypes?.includes("online_upload") ? "待提交" : "请在 Canvas 提交", Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true };
}

export function getRemainingTime(date: Dayjs, now: Dayjs) {
  const minutes = date.diff(now, "minute");
  if (minutes < 1) return "剩余不足 1 分钟";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `剩 ${days} 天 ${hours % 24} 小时`;
  if (hours) return `剩 ${hours} 小时 ${minutes % 60} 分钟`;
  return `剩 ${minutes} 分钟`;
}
