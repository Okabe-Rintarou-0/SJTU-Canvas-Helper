import type { AgentReference } from "./agent_references";

export const LOG_LEVEL_DEBUG = 0;
export const LOG_LEVEL_INFO = 1;
export const LOG_LEVEL_WARN = 2;
export const LOG_LEVEL_ERROR = 3;

export type LogLevel = number;

export type Option<T> = T | null | undefined;

export interface Course {
    id: number;
    uuid: string;
    name: string;
    course_code: string;
    enrollments: Enrollment[];
    access_restricted_by_date: Option<boolean>;
    teachers: Teacher[];
    term: Term;
    syllabus_body?: string;
}

interface Term {
    id: number;
    name: string;
    start_at: Option<string>;
    end_at: Option<string>;
    created_at: Option<string>;
    workflow_state: string;
}

export type EnrollmentRole = "TaEnrollment" | "StudentEnrollment" | "TeacherEnrollment" | "DesignerEnrollment" | "ObserverEnrollment" | "TemporaryStudentEnrollment" | "Other";

export interface Enrollment {
    type: string;
    role: EnrollmentRole;
    role_id: number;
    user_id: number;
    enrollment_state: string;
}

export interface RelationshipNode {
    id: string;
    label: string;
    nodeType: "Default" | "Me" | "Course"
}

export interface RelationshipEdge {
    source: string;
    target: string;
}

export interface RelationshipTopo {
    nodes: RelationshipNode[];
    edges: RelationshipEdge[];
}

export interface File {
    key: string;
    id: number;
    uuid: string;
    folder_id: number;
    url: string;
    display_name: string;
    locked: boolean;
    filename: string;
    mime_class: string;
    "content-type": string;
    preview_url?: string | null;
    modified_at?: string | null;
    updated_at?: string | null;
    size: number;
    external_type?: "File" | "Link";
    external_title?: string;
    canvas_url?: string;
}

export interface Folder {
    key: string;
    id: number;
    name: string;
    full_name: string;
    parent_folder_id: Option<number>;
    locked: boolean;
    folders_url: string;
    files_url: string;
    files_count: number;
    folders_count: number;
    updated_at?: string | null;
}

export type Entry = File | Folder;
export function isFile(entry: Entry): entry is File {
    return 'display_name' in entry;
}
export function entryName(entry: Entry) {
    if (isFile((entry))) {
        return (entry as File).display_name;
    }
    else {
        return (entry as Folder).name;
    }
}

export interface User {
    id: number;
    key: number;
    name: string;
    created_at: string;
    sortable_name: string;
    short_name: string;
    login_id: string;
    email: Option<string>;
}

export interface CourseMember extends User {
    enrollments?: {
        type?: string | null;
        role?: string | null;
        created_at?: string | null;
    }[] | null;
}

export interface LLMChatMessage {
    role: string;
    content: string;
}

export interface CanvasAgentChatMessage {
    id: string;
    role: "user" | "assistant";
    content: string;
    createdAt: string;
    pending?: boolean;
    activities?: CanvasAgentActivity[];
    proofread?: boolean;
    proofreadSteps?: string[]; // Legacy status-only runs
    interactions?: AgentInteractionRecord[];
    workspaceChanges?: import("./workspace_files").TurnFile[];
    references?: AgentReference[];
    generateRecordingTopics?: boolean;
    stopped?: boolean;
    stopSource?: "app" | "agent";
    learningViews?: import("./agent_presentation").LearningView[];
    conversationUpdate?: import("./agent_presentation").ConversationUpdate;
    error?: boolean;
    nativeTurnId?: string;
    imageCount?: number;
    quoteSources?: { messageId: string; paragraph: number; preceding: string; offset: number; quoteStart: string }[];
    linkedFileNames?: string[];
}

type TitledChoice = { const: string; title: string };
export type AgentInteractionValue = string | number | boolean | string[];
export type AgentInteractionField = { type: "string" | "boolean" | "number" | "integer" | "array"; title?: string; description?: string;
    enum?: string[]; oneOf?: TitledChoice[]; items?: { enum?: string[]; anyOf?: TitledChoice[] };
    default?: AgentInteractionValue; minLength?: number; maxLength?: number; minimum?: number; maximum?: number;
    minItems?: number; maxItems?: number; format?: "email" | "uri" | "date" | "date-time" };
export type AgentInteraction = { id: string; afterActivityId?: string; message: string; approval: boolean; schema: null | {
    properties: Record<string, AgentInteractionField>; required?: string[];
} };
export type AgentInteractionResponse = { action: "accept" | "decline" | "cancel"; content?: Record<string, AgentInteractionValue>; reason?: "request_ended" };
export type AgentInteractionRecord = AgentInteraction & { response: AgentInteractionResponse };

export interface CanvasAgentToolCall {
    detail?: string | null;
    id: string;
    name: string;
    label: string;
    status: "running" | "completed" | "failed" | "interrupted";
    input: Record<string, string | number>;
    durationMs: number | null;
    resultCount: number | null;
    failure: string | null;
}

export type CanvasAgentPlanStep = { text: string; status: "pending" | "running" | "completed" };

export interface CanvasAgentSubagent {
    id: string;
    label: string;
    agent: string | null;
    sessionId: string | null;
    parentId: string | null;
    status: "running" | "completed" | "failed" | "interrupted" | "delegated";
    output: string;
    reasoning: string;
    tools: string[];
}

export type CanvasAgentActivity =
    | { kind: "reasoning"; id: string; text: string }
    | { kind: "plan"; id: string; steps: CanvasAgentPlanStep[] }
    | ({ kind: "tool" } & CanvasAgentToolCall)
    | ({ kind: "subagent" } & CanvasAgentSubagent);

export interface UserSubmissions {
    user_id: number;
    submissions: Submission[]
}

export interface Colors {
    custom_colors: { [key: string]: string };
}

export interface CalendarEvent {
    title: string;
    workflow_state: string;
    id: string;
    type_field: string;
    assignment: Assignment;
    html_url: string;
    end_at: Option<string>;
    start_at: Option<string>;
    context_code: string;
    context_name: string;
    url: string;
    important_dates: boolean;
}

export interface Assignment {
    id: number;
    key: number;
    needs_grading_count: Option<number>;
    description: Option<string>;
    due_at: Option<string>;
    unlock_at: Option<string>;
    lock_at: Option<string>;
    points_possible: Option<number>;
    course_id: number;
    name: string;
    html_url: string;
    submission_types: string[];
    allowed_extensions: string[];
    published: boolean;
    locked_for_user?: boolean;
    user_submitted?: boolean;
    has_submitted_submissions: boolean;
    submissions_download_url: string;
    submission: Option<Submission>;
    overrides: AssignmentOverride[];
    all_dates: AssignmentDate[];
    score_statistics: Option<ScoreStatistic>;
    grading_type: string;
}

export interface AssignmentDate {
    id: number;
    base: boolean;
    title: string;
    due_at: Option<string>;
    unlock_at: Option<string>;
    lock_at: Option<string>;
}

export interface AssignmentOverride {
    id: number;
    assignment_id: number;
    quiz_id: number;
    context_module_id: number;
    student_ids: number[];
    group_id: number;
    course_section_id: number;
    title: string;
    due_at: Option<string>;
    all_day: boolean;
    all_day_date: Option<string>;
    unlock_at: Option<string>;
    lock_at: Option<string>;
}

export type WorkflowState = "submitted" | "unsubmitted" | "graded" | "pending_review" | "unknown";

export interface Submission {
    id: number;
    key: number;
    grade: Option<string>;
    submitted_at: Option<string>;
    assignment_id: number;
    user_id: number;
    late: boolean;
    excused?: boolean;
    missing?: boolean;
    late_policy_status?: string;
    redo_request?: boolean;
    attachments: Attachment[];
    submission_comments: SubmissionComment[];
    workflow_state: WorkflowState;
}

export interface GradeStatistic {
    grades: number[];
    total: number;
}

export interface ScoreStatistic {
    min: number;
    max: number;
    mean: number;
}

export interface Attachment {
    id: number;
    uuid: string;
    folder_id: Option<number>;
    display_name: string;
    filename: string;
    "content-type": string;
    url: string;
    size: number;
    locked: boolean;
    mime_class: string;
    user: Option<string>;
    user_id: Option<number>;
    submitted_at: Option<string>;
    grade: Option<string>;
    key: Option<React.Key>;
    late: Option<boolean>;
    comments: Option<SubmissionComment[]>;
    preview_url: Option<string>;
}

export interface FileDownloadTask {
    key: string;
    file: File;
    outputFormat?: "original" | "pdf";
    progress: number;
    state: FileDownloadState;
}

export interface VideoDownloadTask {
    key: string;
    video: VideoPlayInfo;
    progress: number;
    state: DownloadState;
}

export interface DownloadTask {
    key: string;
    name: string;
    outputPath?: string;
    progress: number;
    state: "queued" | "downloading" | "completed" | "fail" | "merging";
}

export type DownloadState = "queued" | "downloading" | "succeed" | "fail" | "wait_retry";
export type FileDownloadState = DownloadState | "converting" | "uploading";
export type Theme = "light" | "dark";

export interface LlmApiKeyEntry {
    name: string;
    key: string;
    base_url: string;
    model: string;
}

export interface AppConfig {
    onboarding_completed?: boolean | null;
    token: string;
    account_type: "Default" | "JI";
    save_path: string;
    serve_as_plaintext: string;
    oauth_consumer_key: string;
    ja_auth_cookie: string;
    video_cookies: string;
    proxy_port: number;
    course_assignment_file_bindings: Record<number, File[]>;
    show_alert_map: Record<string, boolean>;
    llm_api_key: string;
    llm_base_url: string;
    llm_model: string;
    llm_temperature: Option<number>;
    llm_api_keys: LlmApiKeyEntry[];
    llm_active_api_key: string;
    video_summary_prompt?: string | null;
    experimental_video_topics?: boolean;
    experimental_campus_schedule?: boolean;
    theme: Theme;
    compact_mode: boolean;
    file_preview_mode?: "canvas" | "inline";
    video_workspace_v2?: boolean;
    agent_send_with_modifier?: boolean;
    agent_auto_title?: boolean;
    trusted_external_agents?: import("./external_agents").ExternalAgentProvider[];
    disabled_external_agents?: import("./external_agents").ExternalAgentProvider[];
    enabled_additional_external_agents?: import("./external_agents").ExternalAgentProvider[];
    experimental_task_center_only?: boolean;
    experimental_ppt_cleanup?: boolean;
    color_primary: Option<string>;
    mcp_enabled: boolean;
    mcp_port: number;
    debug_mode: boolean;
}

export interface DebugHttpHeader {
    name: string;
    value: string;
}

export interface NetworkRequestLog {
    id: string;
    timestamp: string;
    source: string;
    method: string;
    url: string;
    status?: number | null;
    ok?: boolean | null;
    duration_ms?: number | null;
    request_headers: DebugHttpHeader[];
    response_headers: DebugHttpHeader[];
    request_body?: string | null;
    request_body_truncated: boolean;
    response_body?: string | null;
    response_body_truncated: boolean;
    error?: string | null;
}

export interface AccountInfo {
    current_account: string;
    all_accounts: string[];
}

export interface ExportUsersConfig {
    save_name: string;
}

export interface ProgressPayload {
    uuid: string;
    processed: number;
    total: number;
}

export interface Payload {
    sig: string;
    ts: number;
}

export interface LoginMessage {
    error: number;
    payload: Payload;
    type: string;
}

export interface VideoCourse {
    videPlayCount: number;
    videCommentAverage: number;
    videPalyTime: number;
    videPalyTimes: number;
    videImgUrl: string;
    subjName: string;
    subjId: number;
    courId: number;
    responseVoList: Video[];
    courTimes: number;
    subjImgUrl: string;
    teclId: number;
    teclName: string;
    indexCount: number;
    csplId: number;
    tetiBeginYear: number;
    tetiEndYear: number;
    tetiTerm: number;
}

export interface CanvasVideo {
    alternatives?: CanvasVideo[];
    source: VideoSource;
    videoId: string;
    userName: string;
    videoName: string;
    classroomName: string;
    courseBeginTime: string;
    courseEndTime: string;
    weekNumber: number;
    weekDay: number;
    lessonNumber: number;
    dailyLessonNumber: number;
    playable: boolean;
    /** Raw transcript/PPT readiness hint; omitted/null means unknown. */
    aiAvailable?: boolean | null;
    pptAvailable?: boolean;
    subtitleAvailable?: boolean;
    availability: "ready" | "repairing" | "unavailable";
    availabilityLabel: string;
}

export type VideoSource = "canvas" | "videoSpace" | "legacy";

export interface CanvasLiveSession {
    id: string;
    teachingClassId: number;
    title: string;
    teacherName: string;
    classroomName: string;
    beginTime: string;
    endTime: string;
    startTime: number;
    finishTime: number;
    enabled: boolean;
}

export interface CanvasLiveList {
    sessions: CanvasLiveSession[];
    serverTime: number;
}

export interface CanvasLiveInfo {
    startTime: number;
    finishTime: number;
    serverTime: number;
    tracks: { name: string; url: string }[];
}

export interface Video {
    id: number;
    userName: string;
    userId: number;
    videName: string;
    videPlayCount: number;
    videCommentAverage: number;
    videPalyTime: number;
    videPalyTimes: number;
    videSource: number;
    subjId: number;
    courId: number;
    courBeginTime: number;
    courEndTime: number;
    courTimes: number;
    indexCount: number;
    csplId: number;
    videId: number;
}

export interface VideoPlayInfo {
    name: string;
    key: number;
    id: number;
    index: number;
    videPlayTime: number;
    clientIpType: number;
    rtmpUrlHdv: string;
    cdviChannelNum: number;
    cdviViewNum: number;
}

export interface VideoInfo {
    id: number;
    courId: number;
    videSource: number;
    smseId: number;
    videVodId: number;
    cminId: number;
    deviPuid: string;
    videRecordChannelNum: number;
    videBeginTime: string;
    videEndTime: string;
    videPlayTime: number;
    videName: string;
    videPlayCount: number;
    videCommentCount: number;
    videCommentAverage: number;
    courTimes: number;
    courName: string;
    organizationName: string;
    subjId: number;
    clroId: number;
    clroName: string;
    userId: number;
    userName: string;
    subjName: string;
    teclName: string;
    teclId: number;
    rtmpUrlHdv: string;
    userAvatar: string;
    loginUserId: number;
    videBeginTimeMs: number;
    videEndTimeMs: number;
    videoPlayResponseVoList: VideoPlayInfo[];
}

export interface Teacher {
    id: number;
    anonymous_id: string;
    display_name: string;
    avatar_image_url: string;
    html_url: string;
}

export interface MediaComment {
    content_type: string;
    display_name: string;
    media_id: string;
    media_type: string;
    url: string;
}

export interface SubmissionComment {
    id: number;
    comment: string;
    author_id: number;
    author_name: string;
    created_at: string;
    avatar_path: string;
    media_comment: Option<MediaComment>;
    attachments: Attachment[]
}

export interface GradeStatus {
    assignmetName: string;
    maxGrade: number;
    actualGrade: number;
}

export interface QRCodeScanResult {
    file: File,
    contents: string[];
}

export interface QRCodeScanReport {
    results: QRCodeScanResult[];
    total_files: number;
    image_files: number;
    scanned_images: number;
    failed_images: number;
}

export interface DiscussionTopic {
    id: number;
    title: string;
    last_reply_at: Option<string>;
    created_at: Option<string>;
    delayed_post_at: Option<string>;
    posted_at: Option<string>;
    user_name: Option<string>;
    lock_at: Option<string>;
    assignment_id: Option<number>;
    podcast_has_student_posts: Option<boolean>;
    discussion_type: string;
    allow_rating: Option<boolean>;
    only_graders_can_rate: Option<boolean>;
    sort_by_rating: Option<boolean>;
    is_section_specific: Option<boolean>;
    discussion_subentry_count: number;
    permissions: Permissions;
    require_initial_post: Option<boolean>;
    user_can_see_posts: Option<boolean>;
    podcast_url: Option<string>;
    read_state: string;
    unread_count: number;
    subscribed: Option<boolean>;
    attachments: Attachment[];
    published: Option<boolean>;
    can_unpublish: Option<boolean>;
    locked: Option<boolean>;
    can_lock: Option<boolean>;
    comments_disabled: Option<boolean>;
    html_url: string;
    url: string;
    pinned: Option<boolean>;
    can_group: Option<boolean>;
    locked_for_user: Option<boolean>;
    lock_explanation: string;
    message: string;
    assignment: Option<Assignment>;
}

export interface Permissions {
    attach: boolean;
    update: boolean;
    reply: boolean;
    delete: boolean;
}

export interface FullDiscussion {
    unread_entries: number[];
    new_entries: number[];
    participants: Participant[];
    view: DiscussionView[];
}

export interface Participant {
    id: number;
    anonymous_id: string;
    display_name: string;
    avatar_image_url: string;
    html_url: string;
}

export interface DiscussionView {
    id: number;
    parent_id: Option<number>;
    created_at: Option<string>;
    updated_at: Option<string>;
    editor_id: Option<number>;
    rating_count: Option<number>;
    rating_sum: Option<number>;
    deleted: Option<boolean>;
    user_id: Option<number>;
    message: Option<string>;
    replies: Reply[];
}

export interface Reply {
    id: number;
    user_id: number;
    parent_id: number;
    created_at: Option<string>;
    updated_at: Option<string>;
    rating_count: Option<number>;
    rating_sum: Option<number>;
    message: Option<string>;
}

export interface DraggableItem {
    id: string;
    content: string;
    data: any;
}

export interface VideoAggregateParams {
    mainVideoPath: string;
    subVideoPath: string;
    outputDir: string;
    outputName: string;
    // 0% ~ 100%, 100% by default
    subVideoAlpha: number;
    // 0% ~ 50%, 25% by default
    subVideoSizePercentage: number;
}

export interface AnnualCourseStatistic {
    courseId: number;
    courseName: string;
    assignmentCount: number;
    submittedCount: number;
    lateCount: number;
    gradedCount: number;
    totalPointsPossible: number;
    totalScore: number;
    submitTimeList: string[];
}

export interface AnnualReport {
    year: number;
    activeDayCount: number;
    firstSubmitAt?: Option<string>;
    lastSubmitAt?: Option<string>;
    courseToStatistic: Record<number, AnnualCourseStatistic>;
}

export interface CompletionRequirement {
    type: string;
    min_score: Option<number>;
    completed: boolean;
}

export interface ContentDetails {
    points_possible: Option<number>;
    due_at: Option<string>;
    unlock_at: Option<string>;
    lock_at: Option<string>;
}

export type ModuleItemType =
    | 'File'
    | 'Page'
    | 'Discussion'
    | 'Assignment'
    | 'Quiz'
    | 'SubHeader'
    | 'ExternalUrl'
    | 'ExternalTool';

export interface ModuleItem {
    id: number;
    module_id: number;
    position: number;
    title: string;
    indent: number;
    type: ModuleItemType;
    content_id: Option<number>;
    html_url: string;
    url: Option<string>;
    page_url: Option<string>;
    external_url: Option<string>;
    new_tab: Option<boolean>;
    completion_requirement: Option<CompletionRequirement>;
    content_details: Option<ContentDetails>;
    published: Option<boolean>;
}
