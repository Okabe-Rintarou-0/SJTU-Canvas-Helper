import dayjs from "dayjs";
import { expect, it } from "vitest";
import { assignmentSubmissionState, getAssignmentStatus, unknownAssignmentStatus } from "../../lib/assignment_status";
import type { Assignment } from "../../lib/model";

const graded = { workflow_state: "graded", grade: "0" };
const now = dayjs("2026-10-01");

it.each([
  [{ ...graded, redo_request: true }, true],
  [{ ...graded, submitted_at: "2026-09-30", late_policy_status: "missing" }, true],
  [{ ...graded, missing: true }, true],
  [graded, false],
  [{ workflow_state: "unsubmitted", excused: true }, false],
  [{ workflow_state: "pending_review" }, false],
] as const)("keeps the work queue and agenda consistent for %o", (submission, pending) => {
  const assignment = { submission_types: ["online_upload"], submission } as Assignment;
  expect(assignmentSubmissionState(assignment).unfinished).toBe(pending);
  expect(Boolean(getAssignmentStatus(assignment, true, now).needsAction)).toBe(pending);
});

it("keeps incomplete records visible without treating them as missed work", () => {
  const assignment = { submission_types: ["online_upload"], due_at: "2026-09-30" } as Assignment;
  expect(assignmentSubmissionState(assignment).unfinished).toBe(true);
  expect(getAssignmentStatus(assignment, true, now)).toEqual(unknownAssignmentStatus);
});
