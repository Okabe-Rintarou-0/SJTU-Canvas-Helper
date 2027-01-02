export type ConversationUpdate = { title?: string; courseId?: number; unbindCourse?: boolean };
export type InitialMetadata = { title: boolean; course: boolean };
export type LearningView = { date?: string; refId?: string; timeMs?: number; page?: number };
export type AgentArtifacts = { views?: LearningView[]; update?: ConversationUpdate; recordingTopics?: Record<string, string> };

function plainText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit * 2 && Array.from(value).length <= limit
    && !!value.trim() && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
}

export function validConversationUpdate(value: unknown): value is ConversationUpdate {
  if (!value || typeof value !== "object") return false;
  if (Object.keys(value).some((key) => key !== "title" && key !== "courseId" && key !== "unbindCourse")) return false;
  const { title, courseId, unbindCourse } = value as ConversationUpdate;
  return (title === undefined || plainText(title, 60))
    && (courseId === undefined || (Number.isSafeInteger(courseId) && courseId > 0 && !unbindCourse))
    && (unbindCourse === undefined || typeof unbindCourse === "boolean")
    && (title !== undefined || courseId !== undefined || unbindCourse === true);
}
