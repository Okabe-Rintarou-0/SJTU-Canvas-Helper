use axum::{Router, response::Json};
use axum::{
    extract::Request,
    http::{header::AUTHORIZATION, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::IntoResponse,
};
use rmcp::{
    ErrorData, ServerHandler,
    handler::server::wrapper::Parameters,
    model::*,
    service::{RequestContext, RoleServer},
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService,
        session::local::LocalSessionManager,
    },
};
use serde_json::{json, Value, Map};
use tokio_util::sync::CancellationToken;

use serde::Serialize;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

use crate::{canvas_agent::activity::ToolActivity, APP};
use crate::canvas_agent::conversation_history::{self, HistoryAccess};
use crate::app::video_library::revision::external as subtitles;
use crate::canvas_agent::presentation::{self, TurnTools};
use crate::canvas_agent::interaction;

mod learning;
pub(crate) mod live;
pub(crate) use learning::built_in_tools;
pub(crate) fn transcription_tool(interactions: crate::canvas_agent::interaction::Interactions) -> Box<dyn rig::tool::ToolDyn> {
    Box::new(learning::TranscriptionTool(interactions))
}
use learning::{VideoListArgs, VideoMaterialArgs};

#[derive(Clone)]
struct McpServer;

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CourseArgs {
    /// Numeric Canvas course ID returned by list_courses.
    course_id: i64,
}

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct FolderArgs {
    folder_id: i64,
}

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CalendarArgs {
    /// Canvas course context codes, such as ["course_123"].
    context_codes: Vec<String>,
    /// Start date in YYYY-MM-DD format.
    start_date: String,
    /// End date in YYYY-MM-DD format.
    end_date: String,
}

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct DiscussionArgs {
    course_id: i64,
    topic_id: i64,
}

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct AssignmentArgs {
    course_id: i64,
    assignment_id: i64,
}

#[derive(serde::Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct SubmissionArgs {
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
}

fn internal(e: impl ToString) -> ErrorData {
    ErrorData::internal_error(e.to_string(), None)
}

fn invalid(e: impl ToString) -> ErrorData {
    ErrorData::invalid_params(e.to_string(), None)
}

fn get_i64(params: &Map<String, Value>, key: &str) -> Result<i64, ErrorData> {
    params
        .get(key)
        .and_then(|v| v.as_i64())
        .ok_or_else(|| invalid(format!("Missing or invalid {key}")))
}

fn get_string(params: &Map<String, Value>, key: &str) -> Result<String, ErrorData> {
    params
        .get(key)
        .and_then(|v| v.as_str().map(String::from))
        .ok_or_else(|| invalid(format!("Missing or invalid {key}")))
}

fn get_vec<T>(params: &Map<String, Value>, key: &str) -> Result<Vec<T>, ErrorData>
where
    T: serde::de::DeserializeOwned,
{
    params
        .get(key)
        .map(|v| serde_json::from_value::<Vec<T>>(v.clone()))
        .transpose()
        .map_err(|e| invalid(e.to_string()))?
        .ok_or_else(|| invalid(format!("Missing or invalid {key}")))
}

fn tool_json(data: impl Serialize) -> CallToolResult {
    CallToolResult::success(vec![Content::text(
        serde_json::to_string_pretty(&data).unwrap_or_default(),
    )])
}

#[tool_router]
impl McpServer {
    #[tool(description = "List all courses for the current Canvas user", annotations(read_only_hint = true))]
    async fn list_courses(&self) -> Result<CallToolResult, ErrorData> {
        APP.list_courses().await.map(tool_json).map_err(internal)
    }

    #[tool(
        description = "Read the published syllabus HTML for a Canvas course. An empty syllabus means Canvas did not publish a body.",
        annotations(read_only_hint = true)
    )]
    async fn get_course_syllabus(&self, Parameters(CourseArgs { course_id }): Parameters<CourseArgs>) -> Result<CallToolResult, ErrorData> {
        let course = APP.get_course_syllabus(course_id).await.map_err(internal)?;
        Ok(tool_json(json!({"course_id": course.id, "course_name": course.name, "syllabus_html": course.syllabus_body})))
    }

    #[tool(
        description = "Read extracted text from a referenced Canvas PDF, DOCX, or PPTX by its file_id, using course_id when supplied. PDF text is grouped by physical page; PPTX text and speaker notes are grouped by slide. Optionally select start_page and end_page (inclusive, 1-based). For an attachment marked module_item, include module_item=true and its course_id. Continue with next_offset using identical bounds until null.",
        annotations(read_only_hint = true)
    )]
    async fn read_course_file(
        &self,
        Parameters(learning::FileTextArgs { file_id, course_id, module_item, offset, start_page, end_page }): Parameters<learning::FileTextArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        if file_id <= 0 || course_id.is_some_and(|id| id <= 0) {
            return Err(invalid("File and course IDs must be positive"));
        }
        if start_page == Some(0) || end_page == Some(0) || start_page.zip(end_page).is_some_and(|(start, end)| start > end) {
            return Err(invalid("Invalid page range"));
        }
        let (file, contents) = APP.read_reference_file(file_id, course_id, module_item).await.map_err(internal)?;
        let text = contents.text(start_page, end_page).map_err(internal)?;
        let mut chars = text.chars().skip(offset);
        let text: String = chars.by_ref().take(8000).collect();
        let next_offset = chars.next().map(|_| offset + text.chars().count());
        Ok(tool_json(json!({ "file_id": file.id, "display_name": file.display_name, "page_count": contents.page_count(), "text": text, "next_offset": next_offset })))
    }

    #[tool(
        description = "List the current user's Video Space courses and their teaching_class_id values for list_course_videos. Use this for courses missing from Canvas or its recording catalog.",
        annotations(read_only_hint = true)
    )]
    async fn list_video_space_courses(&self, _: Parameters<learning::EmptyArgs>) -> Result<CallToolResult, ErrorData> {
        let courses = APP.list_video_space_courses().await.map_err(internal)?;
        Ok(tool_json(courses.into_iter().map(|course| json!({
            "teaching_class_id": course.id, "name": course.name, "course_code": course.course_code, "term": course.term.name,
        })).collect::<Vec<_>>()))
    }

    #[tool(
        description = "Check current and upcoming live classes using server time. Use this instead of recording tools for live questions. A schedule does not reveal what the lecturer said. For actual content use only live context attached to this turn.",
        annotations(read_only_hint = true)
    )]
    async fn list_course_live_sessions(&self, Parameters(args): Parameters<VideoListArgs>) -> Result<CallToolResult, ErrorData> {
        args.scope()?;
        let list = APP.get_video_live_sessions(args.course_id, args.teaching_class_id).await.map_err(internal)?;
        let now = list.server_time;
        let sessions = list.sessions.into_iter().filter(|s| s.enabled && s.finish_time > now)
            .map(|s| json!({
                "id": s.id, "teaching_class_id": s.teaching_class_id, "title": s.title,
                "begin": s.begin_time, "end": s.end_time, "classroom": s.classroom_name,
                "status": if s.start_time <= now { "live" } else { "upcoming" },
            })).collect::<Vec<_>>();
        Ok(tool_json(json!({"server_time_ms": now, "sessions": sessions})))
    }

    #[tool(
        description = "List classroom recordings for a Canvas course or Video Space teaching class. Each result includes a recording_key to use with the timeline, subtitle, and OCR tools.",
        annotations(read_only_hint = true)
    )]
    async fn list_course_videos(&self, Parameters(args): Parameters<VideoListArgs>) -> Result<CallToolResult, ErrorData> {
        APP.list_agent_recordings(args.scope()?).await.map(tool_json).map_err(internal)
    }

    #[tool(
        description = "Read the best available classroom video subtitles: AI+, locally proofread, then original captions. Pass start_ms and end_ms to read a playback window. If no captions exist, return a saved untimed transcript or check transcription status. If a transcription request timed out, check this tool: transcription_status=not_started with authorization_status=interrupted means the approval request ended before authorization; no task started. pending means waiting for approval, declined or cancelled means the user declined or cancelled, and granted means authorization was accepted but no task has started yet. running, completed and failed describe the actual backend task; if failed, report transcription_error. When running, this call waits briefly for completion. Continue with next_offset using the same window. Cite timed cues in milliseconds and never invent timestamps for untimed text.",
        annotations(read_only_hint = true)
    )]
    async fn get_course_video_subtitles(&self, Parameters(args): Parameters<VideoMaterialArgs>) -> Result<CallToolResult, ErrorData> {
        learning::subtitles(args, true).await
    }

    #[tool(
        description = "Read classroom recording slide OCR with timestamps in seconds when available. Optionally pass start_ms and end_ms to read slides around a playback point, including the last slide before the window. Continue with next_offset using the same window.",
        annotations(read_only_hint = true)
    )]
    async fn get_course_video_ocr(&self, Parameters(args): Parameters<VideoMaterialArgs>) -> Result<CallToolResult, ErrorData> {
        APP.agent_recording_ocr(args.course.scope()?, &args.recording_key, args.offset, args.time_window()?)
            .await.map(tool_json).map_err(internal)
    }

    #[tool(
        description = "Read the best available subtitles and slide OCR interleaved by time for one classroom recording. Prefer this when using both sources. Optionally pass start_ms and end_ms to read a window, including the preceding slide, and continue with next_offset using the same window. Cite entries with time_ms and never invent timestamps for untimed OCR. If subtitle_source is null, use get_course_video_subtitles to check for a saved untimed transcript or transcription availability.",
        annotations(read_only_hint = true)
    )]
    async fn get_course_video_timeline(&self, Parameters(args): Parameters<VideoMaterialArgs>) -> Result<CallToolResult, ErrorData> {
        APP.agent_recording_timeline(args.course.scope()?, &args.recording_key, args.offset, args.time_window()?)
            .await.map(tool_json).map_err(internal)
    }

    #[tool(
        description = "Start SJTU AI transcription when captions are missing. For multiple recordings in one course use one call with recording_key and additional_recording_keys (12 total) for one approval. Batch results list per-key statuses under recordings. Call directly without asking for consent in chat or via ask_user. The application requests explicit approval for the specified recording before uploading audio to the campus transcription service. Returns transcription_status=running while the task continues independently. Use get_course_video_subtitles with the same course and recording key to check progress and read results or further pages. If this request times out, check transcription and authorization status with get_course_video_subtitles before reporting or retrying. Do not start the same transcription repeatedly.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn transcribe_course_video(&self, Parameters(args): Parameters<learning::TranscriptionArgs>) -> Result<CallToolResult, ErrorData> {
        if !args.additional_recording_keys.is_empty() { return Err(invalid("Batch transcription requires user approval")); }
        let reply = learning::subtitles(args.first, false).await?;
        if reply.content.first().and_then(|content| content.as_text()).and_then(|text| serde_json::from_str::<Value>(&text.text).ok()).is_some_and(|result| result["transcription_available"] == true) {
            return Err(invalid("Starting transcription requires an active Agents conversation to obtain user approval"));
        }
        Ok(reply)
    }

    #[tool(description = "Get the current user's profile information")]
    async fn get_me(&self) -> Result<CallToolResult, ErrorData> {
        APP.get_me().await.map(tool_json).map_err(internal)
    }

    #[tool(description = "List all assignments for a specific course", annotations(read_only_hint = true))]
    async fn list_course_assignments(
        &self,
        Parameters(CourseArgs { course_id }): Parameters<CourseArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_course_assignments(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all files in a course", annotations(read_only_hint = true))]
    async fn list_course_files(
        &self,
        Parameters(CourseArgs { course_id }): Parameters<CourseArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_course_files(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all folders in a course", annotations(read_only_hint = true))]
    async fn list_course_folders(
        &self,
        Parameters(CourseArgs { course_id }): Parameters<CourseArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_course_folders(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all users enrolled in a course")]
    async fn list_course_users(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let course_id = get_i64(&params, "course_id")?;
        APP.list_course_users(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all students enrolled in a course")]
    async fn list_course_students(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let course_id = get_i64(&params, "course_id")?;
        APP.list_course_students(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all files in a specific folder by folder ID", annotations(read_only_hint = true))]
    async fn list_folder_files(
        &self,
        Parameters(FolderArgs { folder_id }): Parameters<FolderArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_folder_files(folder_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all subfolders in a specific folder", annotations(read_only_hint = true))]
    async fn list_folder_folders(
        &self,
        Parameters(FolderArgs { folder_id }): Parameters<FolderArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_folder_folders(folder_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List the current user's personal folders")]
    async fn list_my_folders(&self) -> Result<CallToolResult, ErrorData> {
        APP.list_my_folders()
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Get folder details by folder ID")]
    async fn get_folder_by_id(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let folder_id = get_i64(&params, "folder_id")?;
        APP.get_folder_by_id(folder_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Get course color assignments for the user's dashboard")]
    async fn get_colors(&self) -> Result<CallToolResult, ErrorData> {
        APP.get_colors().await.map(tool_json).map_err(internal)
    }

    #[tool(description = "List calendar events for specified courses within a date range", annotations(read_only_hint = true))]
    async fn list_calendar_events(
        &self,
        Parameters(args): Parameters<CalendarArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_calendar_events(&args.context_codes, &args.start_date, &args.end_date, false, &[])
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all discussion topics for a course", annotations(read_only_hint = true))]
    async fn list_discussion_topics(
        &self,
        Parameters(CourseArgs { course_id }): Parameters<CourseArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_discussion_topics(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Get the full discussion including all replies for a topic", annotations(read_only_hint = true))]
    async fn get_full_discussion(
        &self,
        Parameters(args): Parameters<DiscussionArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.get_full_discussion(args.course_id, args.topic_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all image files in a course")]
    async fn list_course_images(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let course_id = get_i64(&params, "course_id")?;
        APP.list_course_images(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Get the current user's submission for a specific assignment", annotations(read_only_hint = true))]
    async fn get_my_single_submission(
        &self,
        Parameters(args): Parameters<AssignmentArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.get_my_single_submission(args.course_id, args.assignment_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List all submissions for a specific assignment in a course", annotations(read_only_hint = true))]
    async fn list_course_assignment_submissions(
        &self,
        Parameters(args): Parameters<AssignmentArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.list_course_assignment_submissions(args.course_id, args.assignment_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Get a specific student's submission for an assignment", annotations(read_only_hint = true))]
    async fn get_single_course_assignment_submission(
        &self,
        Parameters(args): Parameters<SubmissionArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        APP.get_single_course_assignment_submission(args.course_id, args.assignment_id, args.student_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List submissions for specific students across all assignments in a course")]
    async fn list_user_submissions(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let course_id = get_i64(&params, "course_id")?;
        let student_ids: Vec<i64> = get_vec(&params, "student_ids")?;
        APP.list_user_submissions(course_id, &student_ids)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "List external URL module items in a course")]
    async fn list_external_module_items(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let course_id = get_i64(&params, "course_id")?;
        APP.list_external_module_items(course_id)
            .await
            .map(tool_json)
            .map_err(internal)
    }

    #[tool(description = "Send a prompt to the configured LLM and get a response")]
    async fn chat(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let prompt = get_string(&params, "prompt")?;
        let response = APP.chat(prompt).await.map_err(internal)?;
        Ok(tool_json(json!({ "response": response })))
    }

    #[tool(description = "Test if a Canvas API token is valid and return the associated user")]
    async fn test_token(
        &self,
        Parameters(params): Parameters<Map<String, Value>>,
    ) -> Result<CallToolResult, ErrorData> {
        let token = get_string(&params, "token")?;
        APP.test_token(&token)
            .await
            .map(tool_json)
            .map_err(internal)
    }
}

#[tool_handler]
impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(
            ServerCapabilities::builder().enable_tools().build(),
        )
        .with_server_info(Implementation::from_build_env())
        .with_protocol_version(ProtocolVersion::V_2024_11_05)
        .with_instructions(
            "Canvas course management assistant. Use list_courses to browse courses, \
            list_course_assignments/files/folders/users/students for course details, \
            and get_my_single_submission to check your own submissions."
                .to_string(),
        )
    }
}

#[derive(Clone)]
struct PublicTools;

impl ServerHandler for PublicTools {
    fn get_info(&self) -> ServerInfo { McpServer.get_info().with_protocol_version(ProtocolVersion::LATEST) }
    fn get_tool(&self, name: &str) -> Option<Tool> { McpServer.get_tool(name) }
    async fn list_tools(&self, request: Option<PaginatedRequestParams>, context: RequestContext<RoleServer>) -> Result<ListToolsResult, ErrorData> {
        McpServer.list_tools(request, context).await
    }
    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResult, ErrorData> {
        if request.name != "transcribe_course_video" {
            let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
            return McpServer.call_tool(request, context).await;
        }
        let args = serde_json::from_value(Value::Object(request.arguments.unwrap_or_default())).map_err(invalid)?;
        let ct = context.ct.clone();
        learning::request_transcription(args, || ct.is_cancelled(), |message| async move {
            if !context.peer.supported_elicitation_modes().contains(&rmcp::service::ElicitationMode::Form) {
                return Err(invalid("This MCP client cannot request user authorization. Start transcription from Agents in the app."));
            }
            let schema = ElicitationSchema::builder().required_bool("confirm").build().map_err(invalid)?;
            let approval = context.peer.create_elicitation(CreateElicitationRequestParams::FormElicitationParams {
                meta: None, message, requested_schema: schema,
            });
            let reply = tokio::select! {
                biased;
                _ = context.ct.cancelled() => return Err(invalid("Transcription request cancelled")),
                reply = approval => reply.map_err(internal)?,
            };
            Ok(if reply.action == ElicitationAction::Cancel { "cancel" }
                else if reply.action == ElicitationAction::Accept && reply.content.is_some_and(|content| content["confirm"] == true) { "accept" }
                else { "decline" })
        }).await
    }
}

pub fn start_mcp_server(listener: tokio::net::TcpListener) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let ct = CancellationToken::new();

        let service = StreamableHttpService::new(
            || Ok(PublicTools),
            LocalSessionManager::default().into(),
            StreamableHttpServerConfig::default()
                .with_sse_keep_alive(Some(std::time::Duration::from_secs(15)))
                .with_stateful_mode(true)
                .with_cancellation_token(ct.child_token()),
        );

        let router = Router::new()
            .route(
                "/health",
                axum::routing::get(|| async { Json(json!({"status": "ok"})) }),
            )
            .fallback_service(service);

        if let Err(error) = axum::serve(listener, router)
            .with_graceful_shutdown(async move { ct.cancelled().await; })
            .await
        {
            tracing::error!(%error, "MCP server stopped");
        }
    })
}

#[derive(Clone)]
struct AgentTools {
    closed: CancellationToken,
    activity: tokio::sync::broadcast::Sender<ToolActivity>,
    turn: AgentTurnState,
}

fn agent_tool_allowed(name: &str) -> bool {
    learning::is_learning_tool(name) || matches!(name,
        "list_courses" | "list_course_assignments" | "list_course_files" | "list_folder_files"
        | "list_course_folders" | "list_folder_folders" | "list_calendar_events"
        | "list_discussion_topics" | "get_full_discussion" | "get_my_single_submission"
        | "list_course_assignment_submissions" | "get_single_course_assignment_submission"
    )
}

impl ServerHandler for AgentTools {
    fn get_info(&self) -> ServerInfo {
        McpServer.get_info()
            .with_protocol_version(ProtocolVersion::LATEST)
            .with_instructions(format!(
                "Canvas course, assignment, file, discussion, calendar, submission, syllabus and recording queries. When missing subtitles are important, transcribe_course_video obtains the user's authorization before sending audio to the SJTU AI transcription service. Call transcribe_course_video directly, without a separate consent question. Group all needed recordings of one course using additional_recording_keys in the same call. Use ask_user only for task clarifications. {} {}",
                crate::agent_reference::INSTRUCTIONS,
                presentation::INSTRUCTIONS,
            ))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        if let Some(tool) = subtitles::definition(name) { return Some(tool); }
        if name == crate::conversation_files::NAME { return Some(crate::conversation_files::definition()); }
        if name == interaction::TOOL_NAME { return Some(interaction::definition()); }
        if name == presentation::VIEW_TOOL { return Some(presentation::view_definition()); }
        if name == presentation::METADATA_TOOL {
            return Some(presentation::definition());
        }
        if name == presentation::RECORDING_TOPICS_TOOL {
            return Some(presentation::recording_topics_definition());
        }
        if name == conversation_history::NAME {
            return Some(conversation_history::definition());
        }
        if agent_tool_allowed(name) {
            McpServer.get_tool(name)
        } else {
            None
        }
    }

    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let mut result = McpServer.list_tools(request, context).await?;
        result.tools.retain(|tool| agent_tool_allowed(&tool.name));
        result.tools.push(presentation::definition());
        result.tools.push(presentation::view_definition());
        result.tools.push(presentation::recording_topics_definition());
        result.tools.push(conversation_history::definition());
        result.tools.push(interaction::definition());
        result.tools.extend([live::CONTEXT, live::AUDIO, live::FRAME].map(live::definition));
        result.tools.push(crate::conversation_files::definition());
        // CLIs cache the catalog at startup, before a turn exists. Access
        // is checked against the current turn again on every invocation.
        result.tools.extend([subtitles::READ, subtitles::APPLY].into_iter().filter_map(subtitles::definition));
        Ok(result)
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let is_presentation = request.name == presentation::METADATA_TOOL || request.name == presentation::VIEW_TOOL;
        let is_recording_topics = request.name == presentation::RECORDING_TOPICS_TOOL;
        let is_history = request.name == conversation_history::NAME;
        let is_question = request.name == interaction::TOOL_NAME;
        let workspace = request.name == crate::conversation_files::NAME;
        let is_revision = matches!(request.name.as_ref(), subtitles::READ | subtitles::APPLY);
        let is_live = matches!(request.name.as_ref(), live::CONTEXT | live::FRAME | live::AUDIO);
        if !is_live && !is_revision && !workspace && !is_presentation && !is_recording_topics && !is_history && !is_question && !agent_tool_allowed(&request.name) {
            return Err(invalid("This tool is unavailable in an external Agent session"));
        }
        let cancelled = context.ct.clone();
        let name = request.name.clone();
        let input = Value::Object(request.arguments.clone().unwrap_or_default());
        let activity = ToolActivity::start(&name, input.as_object());
        let _ = self.activity.send(activity.clone());
        let turn = self.turn.lock().expect("active Agent turn").clone();
        let query = async {
            if is_live {
                let turn = turn.ok_or_else(|| invalid("No active conversation"))?;
                let interactions = turn.interactions.ok_or_else(|| invalid("No active player"))?;
                return tokio::select! {
                    biased;
                    _ = turn.closed.cancelled() => Err(invalid("Agent turn ended")),
                    result = live::call(&name, &interactions) => result.map_err(invalid),
                };
            }
            if is_revision {
                let turn = turn.ok_or_else(|| invalid("No active conversation"))?;
                let editor = turn.presentation.subtitles.ok_or_else(|| invalid("No recording authorized for proofreading on this turn"))?;
                let interactions = turn.interactions.ok_or_else(|| invalid("Interaction is unavailable"))?;
                return tokio::select! {
                    biased;
                    _ = turn.closed.cancelled() => Err(invalid("Agent turn ended")),
                    result = editor.call(&name, input.clone(), &interactions) => result.map(tool_json).map_err(invalid),
                };
            }
            if workspace {
                let turn = turn.ok_or_else(|| invalid("No active conversation"))?;
                let files = turn.presentation.workspace.ok_or_else(|| invalid("Workspace unavailable"))?;
                let result = files.call(input.clone()).await.map_err(invalid)?;
                return Ok(CallToolResult::success(vec![Content::text(result)]));
            }
            if is_recording_topics {
                let turn = turn.ok_or_else(|| invalid("This tool requires an active app reply"))?;
                let text = turn.presentation.propose_recording_topics(&input.to_string()).map_err(invalid)?;
                return Ok(CallToolResult::success(vec![Content::text(text)]));
            }
            if is_presentation {
                let turn = turn.ok_or_else(|| invalid("This tool requires an active app reply"))?;
                let text = if name == presentation::VIEW_TOOL {
                    turn.presentation.propose_view(&input.to_string())
                } else {
                    turn.presentation.call(&input.to_string()).await
                }.map_err(invalid)?;
                return Ok(CallToolResult::success(vec![Content::text(text)]));
            }
            if is_history {
                let turn = turn.ok_or_else(|| invalid("This tool requires an active app reply"))?;
                let history = turn.history.ok_or_else(|| invalid("No conversation was attached by the user"))?;
                let arguments = input.to_string();
                return tokio::select! {
                    biased;
                    _ = turn.closed.cancelled() => Err(invalid("This tool requires an active app reply")),
                    result = history.read(&arguments) => result.map(tool_json).map_err(invalid),
                };
            }
            if is_question {
                let turn = turn.ok_or_else(|| invalid("This tool requires an active app reply"))?;
                let interactions = turn.interactions.ok_or_else(|| invalid("Interaction is unavailable"))?;
                return tokio::select! {
                    biased;
                    _ = turn.closed.cancelled() => Err(invalid("Agent turn ended")),
                    result = interactions.ask(input["message"].as_str().unwrap_or_default(), input["requestedSchema"].clone()) => result.map(tool_json).map_err(invalid),
                };
            }
            if name == "transcribe_course_video" {
                let turn = turn.ok_or_else(|| invalid("Transcription requires an active app reply"))?;
                let interactions = turn.interactions.ok_or_else(|| invalid("Transcription approval is unavailable"))?;
                let args = serde_json::from_value(input.clone()).map_err(invalid)?;
                return tokio::select! {
                    biased;
                    _ = turn.closed.cancelled() => Err(invalid("Agent turn ended")),
                    result = learning::transcription(args, &interactions) => result,
                };
            }
            let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
            if self.closed.is_cancelled() {
                return Err(internal("External Agent session closed"));
            }
            McpServer.call_tool(request, context).await
        };
        let mut result = tokio::select! {
            biased;
            _ = self.closed.cancelled() => Err(internal("External Agent session closed")),
            _ = cancelled.cancelled() => Err(internal("Canvas query cancelled")),
            result = query => result,
        };
        let (output, failure) = match &result {
            Ok(reply) if reply.is_error != Some(true) => (
                reply.content
                    .first()
                    .and_then(|content| content.as_text())
                    .map(|text| text.text.as_str()),
                None,
            ),
            Err(_) if is_live => (None, Some("本轮直播材料不可用或未获授权。")),
            Err(_) if name == "list_course_live_sessions" => (None, Some("无法查询直播，请检查视频登录状态。")),
            Err(error) if error.code == ErrorCode::INVALID_PARAMS => {
                (None, Some("工具参数无效。"))
            }
            _ if cancelled.is_cancelled() || self.closed.is_cancelled() => {
                (None, Some("Canvas 查询已取消。"))
            }
            _ => (None, Some("Canvas 查询失败。")),
        };
        let mut activity = activity.finish(output, failure);
        if let Ok(reply) = &mut result {
            if reply.is_error != Some(true) {
                if let Some(content) = reply.content.first_mut() {
                    if let Some(text) = content.as_text() {
                        let mut output = text.text.clone();
                        activity.references = crate::agent_reference::annotate_text(&name, &input, &mut output);
                        if !activity.references.is_empty() {
                            *content = Content::text(output);
                        }
                    }
                }
            }
        }
        let _ = self.activity.send(activity);
        result
    }
}

pub(crate) struct AgentMcp {
    pub(crate) url: String,
    pub(crate) token: String,
    closed: CancellationToken,
    task: tokio::task::JoinHandle<()>,
    activity: tokio::sync::broadcast::Sender<ToolActivity>,
    turn: AgentTurnState,
}

#[derive(Clone)]
struct AgentTurn {
    presentation: TurnTools,
    history: Option<HistoryAccess>,
    closed: CancellationToken,
    interactions: Option<crate::canvas_agent::interaction::Interactions>,
}

type AgentTurnState = Arc<Mutex<Option<AgentTurn>>>;

pub(crate) struct ActiveAgentTurn(AgentTurnState);

impl Drop for ActiveAgentTurn {
    fn drop(&mut self) {
        if let Some(turn) = self.0.lock().expect("active Agent turn").take() {
            turn.closed.cancel();
        }
    }
}

impl AgentMcp {
    pub(crate) fn subscribe(&self) -> tokio::sync::broadcast::Receiver<ToolActivity> {
        self.activity.subscribe()
    }

    pub(crate) fn begin_turn(&self, presentation: TurnTools, history: Option<HistoryAccess>, interactions: Option<crate::canvas_agent::interaction::Interactions>) -> ActiveAgentTurn {
        *self.turn.lock().expect("active Agent turn") = Some(AgentTurn { presentation, history, closed: self.closed.child_token(), interactions });
        ActiveAgentTurn(self.turn.clone())
    }
}

impl Drop for AgentMcp {
    fn drop(&mut self) {
        self.closed.cancel();
        self.task.abort();
    }
}

pub(crate) async fn start_agent_mcp(closed: CancellationToken) -> std::io::Result<AgentMcp> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let url = format!("http://{}/mcp", listener.local_addr()?);
    let token = Uuid::new_v4().simple().to_string();
    let authorization = HeaderValue::from_str(&format!("Bearer {token}"))
        .expect("UUID is valid in a header");
    let (activity, _) = tokio::sync::broadcast::channel(32);
    let turn = AgentTurnState::default();
    let tools = AgentTools {
        closed: closed.clone(),
        activity: activity.clone(),
        turn: turn.clone(),
    };
    let service = StreamableHttpService::new(
        move || Ok(tools.clone()),
        LocalSessionManager::default().into(),
        StreamableHttpServerConfig::default().with_cancellation_token(closed.child_token()),
    );
    let access = closed.clone();
    let router = Router::new().route_service("/mcp", service).layer(middleware::from_fn(
        move |request: Request, next: Next| {
            let authorized = !access.is_cancelled() && request.headers().get(AUTHORIZATION) == Some(&authorization);
            async move {
                if authorized {
                    next.run(request).await
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }
        },
    ));
    let task = tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, router).await {
            tracing::warn!(%error, "External Agent MCP listener failed");
        }
    });
    Ok(AgentMcp {
        url,
        token,
        closed,
        task,
        activity,
        turn,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn agent_mcp_requires_its_session_token_and_scopes_tools_to_agent_replies() {
        let server = start_agent_mcp(CancellationToken::new()).await.unwrap();
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .build().unwrap();
        let initialize = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "test", "version": "1"},
        }});
        let post = || client.post(&server.url).header("accept", "application/json, text/event-stream");
        let unauthorized = post().json(&initialize).send().await.unwrap();
        assert_eq!(unauthorized.status().as_u16(), 401);
        let initialized = post().bearer_auth(&server.token).json(&initialize).send().await.unwrap();
        assert!(initialized.status().is_success());
        let session_id = initialized.headers().get("mcp-session-id").unwrap().clone();
        let post_session = || post().bearer_auth(&server.token)
            .header("mcp-session-id", &session_id)
            .header("mcp-protocol-version", "2025-11-25");
        let acknowledged = post_session().json(&json!({
            "jsonrpc": "2.0", "method": "notifications/initialized",
        })).send().await.unwrap();
        assert!(acknowledged.status().is_success());
        let tools = post_session().json(&json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/list",
        })).send().await.unwrap().error_for_status().unwrap().text().await.unwrap();
        let response = tools
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str::<Value>(data).ok())
            .find(|message| message["id"] == 2)
            .unwrap();
        let tools = response["result"]["tools"].as_array().unwrap();
        let schema = |name: &str| {
            tools.iter().find(|tool| tool["name"] == name)
                .map(|tool| &tool["inputSchema"])
        };
        // Codex with approvalPolicy=never rejects unannotated MCP tools before
        // sending a request. Only query tools may use the read-only hint.
        for tool in tools {
            let name = tool["name"].as_str().unwrap();
            if agent_tool_allowed(name) && name != "transcribe_course_video" {
                assert_eq!(tool["annotations"]["readOnlyHint"], true, "{name}");
            }
            if matches!(name, "transcribe_course_video" | crate::conversation_files::NAME | subtitles::APPLY) {
                assert_ne!(tool["annotations"]["readOnlyHint"], true, "{name}");
            }
        }
        let assignments = schema("list_course_assignments").unwrap();
        assert_eq!(assignments["required"], json!(["course_id"]));
        assert_eq!(assignments["properties"]["course_id"]["type"], "integer");
        let calendar = schema("list_calendar_events").unwrap();
        assert_eq!(calendar["properties"]["context_codes"]["type"], "array");
        assert_eq!(
            calendar["properties"]["context_codes"]["items"]["type"],
            "string"
        );
        assert!(schema(subtitles::READ).is_some());
        assert!(schema(subtitles::APPLY).is_some());
        assert!(schema("test_token").is_none());
        assert!(schema("explain_file").is_none());
        assert!(schema("read_course_file").is_some());
        assert!(schema("get_course_syllabus").is_some());
        assert!(schema("list_video_space_courses").is_some());
        assert!(schema("list_course_videos").is_some());
        assert!(schema("get_course_video_ocr").is_some());
        assert_eq!(tools.iter().find(|tool| tool["name"] == "get_course_video_timeline").unwrap()["annotations"]["readOnlyHint"], true);
        assert_eq!(schema("get_course_video_subtitles").unwrap()["required"], json!(["recording_key"]));
        assert_eq!(tools.iter().find(|tool| tool["name"] == "transcribe_course_video").unwrap()["annotations"]["readOnlyHint"], false);
        assert_eq!(schema(presentation::METADATA_TOOL).unwrap()["additionalProperties"], false);
        assert_eq!(schema(conversation_history::NAME).unwrap()["required"], json!(["ref_id"]));
        assert_eq!(schema(interaction::TOOL_NAME).unwrap()["required"], json!(["message", "requestedSchema"]));
        let question = || post_session().json(&json!({
            "jsonrpc": "2.0", "id": 7, "method": "tools/call",
            "params": {"name": interaction::TOOL_NAME, "arguments": {
                "message": "How many examples?", "requestedSchema": {
                    "type": "object", "properties": {"count": {"type": "integer", "minimum": 1, "maximum": 5}},
                    "required": ["count"]
                }
            }},
        }));
        let transcribe = || post_session().json(&json!({
            "jsonrpc": "2.0", "id": 8, "method": "tools/call",
            "params": {"name": "transcribe_course_video", "arguments": {"course_id": 1, "recording_key":"example"}},
        }));
        let read_history = || post_session().json(&json!({
            "jsonrpc": "2.0", "id": 6, "method": "tools/call",
            "params": {"name": conversation_history::NAME, "arguments": {"ref_id": "unattached"}},
        }));
        let suggest_title = || post_session().json(&json!({
            "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": {"name": presentation::METADATA_TOOL, "arguments": {
                "title": "Demo",
            }},
        }));
        let inactive = suggest_title().send().await.unwrap().text().await.unwrap();
        assert!(inactive.contains("This tool requires an active app reply"));
        let inactive = question().send().await.unwrap().text().await.unwrap();
        assert!(inactive.contains("This tool requires an active app reply"));
        let inactive = transcribe().send().await.unwrap().text().await.unwrap();
        assert!(inactive.contains("Transcription requires an active app reply"));
        let turn = TurnTools::default();
        let access = serde_json::from_value(json!({"account": "unused", "references": [{
            "refId": "attached", "collection": "canvas-agent", "key": "source", "throughMessageId": "last",
        }]})).unwrap();
        let active = server.begin_turn(turn.clone(), Some(access), None);
        let attached = suggest_title().send().await.unwrap().text().await.unwrap();
        assert!(attached.contains("Proposal received for this reply."));
        assert_eq!(serde_json::to_value(turn.artifacts()).unwrap()["update"]["title"], "Demo");
        let denied = read_history().send().await.unwrap().text().await.unwrap();
        assert!(denied.contains("Use a ref_id from a conversation explicitly attached by the user"));
        let unavailable = question().send().await.unwrap().text().await.unwrap();
        assert!(unavailable.contains("Interaction is unavailable"));
        let unavailable = transcribe().send().await.unwrap().text().await.unwrap();
        assert!(unavailable.contains("Transcription approval is unavailable"));
        drop(active);
        let inactive = suggest_title().send().await.unwrap().text().await.unwrap();
        assert!(inactive.contains("This tool requires an active app reply"));
        let inactive = read_history().send().await.unwrap().text().await.unwrap();
        assert!(inactive.contains("This tool requires an active app reply"));

        let (events_tx, mut events_rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let events = tauri::ipc::Channel::new(move |body| {
            events_tx.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        });
        let interactions = interaction::Interactions::new(events, CancellationToken::new());
        let active = server.begin_turn(TurnTools::default(), None, Some(interactions));
        let (reply, ()) = tokio::join!(async {
            question().send().await.unwrap().text().await.unwrap()
        }, async {
            let request = tokio::time::timeout(std::time::Duration::from_secs(5), events_rx.recv()).await.unwrap().unwrap();
            assert_eq!(request["message"], "How many examples?");
            assert_eq!(request["approval"], false);
            let id = request["id"].as_str().unwrap().to_owned();
            assert!(interaction::resolve_agent_interaction(id.clone(), "accept".into(), Some(json!({"count":6}))).is_err());
            interaction::resolve_agent_interaction(id, "accept".into(), Some(json!({"count":3}))).unwrap();
        });
        let response = reply.lines().filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str::<Value>(data).ok())
            .find(|message| message["id"] == 7).unwrap();
        let answer: Value = serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(answer, json!({"action":"accept", "content":{"count":3}}));
        let closed = events_rx.recv().await.unwrap();
        assert_eq!(closed["type"], "interaction_closed");
        assert_eq!(closed["response"], answer);
        drop(active);

        let mut activity = server.subscribe();
        post_session()
            .json(&json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": {"name": "list_calendar_events", "arguments": {}},
            }))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let started = serde_json::to_value(activity.try_recv().unwrap()).unwrap();
        let finished = serde_json::to_value(activity.try_recv().unwrap()).unwrap();
        assert_eq!(started["name"], "list_calendar_events");
        assert_eq!(started["status"], "running");
        assert_eq!(finished["id"], started["id"]);
        assert_eq!(finished["status"], "failed");

        server.closed.cancel();
        let blocked = post_session().json(&json!({
            "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "list_courses"},
        })).send().await.unwrap();
        assert_eq!(blocked.status().as_u16(), 401);
    }
}
