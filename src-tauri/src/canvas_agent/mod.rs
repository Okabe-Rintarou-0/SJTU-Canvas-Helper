use futures::StreamExt;
use rig::{
    agent::MultiTurnStreamItem,
    client::CompletionClient,
    completion::{Message, ToolDefinition},
    streaming::{StreamedAssistantContent, StreamingPrompt},
    tool::{Tool, ToolDyn, ToolError},
    wasm_compat::WasmBoxedFuture,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::ipc::Channel;

use crate::{
    client::MARKDOWN_ANSWER_FORMAT,
    error::{AppError, Result},
    external_agent::Event,
    model::{
        Assignment, CalendarEvent, Colors, Course, DiscussionTopic, File, Folder, FullDiscussion,
        LLMChatMessage, ModuleItem, Submission, User, UserSubmissions, VideoPreparedContext,
        VideoSummaryOptions,
    },
    APP,
};

pub(crate) mod activity;
pub(crate) mod conversation_history;
pub(crate) mod presentation;
use activity::ToolActivity;

#[derive(Debug, thiserror::Error)]
pub enum CanvasAgentToolError {
    #[error("{0}")]
    App(#[from] AppError),
}

fn course_id_schema(description: &str) -> serde_json::Value {
    json!({
        "type": "object",
        "properties": {
            "course_id": {
                "type": "number",
                "description": description
            }
        },
        "required": ["course_id"]
    })
}

fn folder_id_schema(description: &str) -> serde_json::Value {
    json!({
        "type": "object",
        "properties": {
            "folder_id": {
                "type": "number",
                "description": description
            }
        },
        "required": ["folder_id"]
    })
}

#[derive(Deserialize)]
struct CourseIdArgs {
    course_id: i64,
}

#[derive(Deserialize)]
struct EmptyArgs {}

const DEFAULT_MAX_TURNS: usize = 6;
const MIN_MAX_TURNS: usize = 1;
const MAX_MAX_TURNS: usize = 12;

const DEFAULT_MAX_TOKENS: u64 = 4096;
const MIN_MAX_TOKENS: u64 = 256;
const MAX_MAX_TOKENS: u64 = 8192;

#[derive(Debug, Clone, Deserialize)]
pub struct CanvasAgentOptions {
    pub max_turns: Option<usize>,
    pub max_tokens: Option<u64>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum SummaryTask {
    FileSummary,
    VideoSummary {
        text: String,
        options: VideoSummaryOptions,
        prepared_context: Option<VideoPreparedContext>,
        has_file_references: bool,
    },
}

const FILE_SUMMARY_INSTRUCTIONS: &str = "以所引用文件的原文为依据。首次总结应覆盖全文，读取不完整时说明已读范围。对作业说明，整理原文明确列出的评分点、提交内容与格式、截止时间和容易遗漏的要求。追问以当前问题为准，必要时回查原文。";

#[derive(Deserialize)]
struct FolderIdArgs {
    folder_id: i64,
}

#[derive(Deserialize)]
struct CalendarArgs {
    context_codes: Vec<String>,
    start_date: String,
    end_date: String,
}

#[derive(Deserialize)]
struct DiscussionArgs {
    course_id: i64,
    topic_id: i64,
}

#[derive(Deserialize)]
struct AssignmentArgs {
    course_id: i64,
    assignment_id: i64,
}

#[derive(Deserialize)]
struct AssignmentStudentArgs {
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
}

#[derive(Deserialize)]
struct UserSubmissionsArgs {
    course_id: i64,
    student_ids: Vec<i64>,
}

#[derive(Deserialize, Serialize)]
struct ListCoursesTool;

impl Tool for ListCoursesTool {
    const NAME: &'static str = "list_courses";
    type Error = CanvasAgentToolError;
    type Args = EmptyArgs;
    type Output = Vec<Course>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List all Canvas courses for the current user".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        }
    }

    async fn call(&self, _args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_courses().await.map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetMeTool;

impl Tool for GetMeTool {
    const NAME: &'static str = "get_me";
    type Error = CanvasAgentToolError;
    type Args = EmptyArgs;
    type Output = User;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get the current Canvas user profile".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        }
    }

    async fn call(&self, _args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_me().await.map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseAssignmentsTool;

impl Tool for ListCourseAssignmentsTool {
    const NAME: &'static str = "list_course_assignments";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<Assignment>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List assignments for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_assignments(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseFilesTool;

impl Tool for ListCourseFilesTool {
    const NAME: &'static str = "list_course_files";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<File>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List files for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_files(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseFoldersTool;

impl Tool for ListCourseFoldersTool {
    const NAME: &'static str = "list_course_folders";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<Folder>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List folders for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_folders(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseUsersTool;

impl Tool for ListCourseUsersTool {
    const NAME: &'static str = "list_course_users";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<User>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List enrolled users for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_users(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseStudentsTool;

impl Tool for ListCourseStudentsTool {
    const NAME: &'static str = "list_course_students";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<User>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List enrolled students for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_students(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListFolderFilesTool;

impl Tool for ListFolderFilesTool {
    const NAME: &'static str = "list_folder_files";
    type Error = CanvasAgentToolError;
    type Args = FolderIdArgs;
    type Output = Vec<File>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List files inside a Canvas folder".to_string(),
            parameters: folder_id_schema("Canvas folder id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_folder_files(args.folder_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListFolderFoldersTool;

impl Tool for ListFolderFoldersTool {
    const NAME: &'static str = "list_folder_folders";
    type Error = CanvasAgentToolError;
    type Args = FolderIdArgs;
    type Output = Vec<Folder>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List subfolders inside a Canvas folder".to_string(),
            parameters: folder_id_schema("Canvas folder id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_folder_folders(args.folder_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListMyFoldersTool;

impl Tool for ListMyFoldersTool {
    const NAME: &'static str = "list_my_folders";
    type Error = CanvasAgentToolError;
    type Args = EmptyArgs;
    type Output = Vec<Folder>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List the current user's personal Canvas folders".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        }
    }

    async fn call(&self, _args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_my_folders().await.map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetFolderByIdTool;

impl Tool for GetFolderByIdTool {
    const NAME: &'static str = "get_folder_by_id";
    type Error = CanvasAgentToolError;
    type Args = FolderIdArgs;
    type Output = Folder;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get details for a Canvas folder".to_string(),
            parameters: folder_id_schema("Canvas folder id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_folder_by_id(args.folder_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetColorsTool;

impl Tool for GetColorsTool {
    const NAME: &'static str = "get_colors";
    type Error = CanvasAgentToolError;
    type Args = EmptyArgs;
    type Output = Colors;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get the current user's Canvas course color mapping".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        }
    }

    async fn call(&self, _args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_colors().await.map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCalendarEventsTool;

impl Tool for ListCalendarEventsTool {
    const NAME: &'static str = "list_calendar_events";
    type Error = CanvasAgentToolError;
    type Args = CalendarArgs;
    type Output = Vec<CalendarEvent>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List Canvas calendar events in a date range".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "context_codes": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Canvas context codes like course_12345"
                    },
                    "start_date": {
                        "type": "string",
                        "description": "Start date in ISO-8601 format"
                    },
                    "end_date": {
                        "type": "string",
                        "description": "End date in ISO-8601 format"
                    }
                },
                "required": ["context_codes", "start_date", "end_date"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_calendar_events(&args.context_codes, &args.start_date, &args.end_date)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListDiscussionTopicsTool;

impl Tool for ListDiscussionTopicsTool {
    const NAME: &'static str = "list_discussion_topics";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<DiscussionTopic>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List discussion topics for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_discussion_topics(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetFullDiscussionTool;

impl Tool for GetFullDiscussionTool {
    const NAME: &'static str = "get_full_discussion";
    type Error = CanvasAgentToolError;
    type Args = DiscussionArgs;
    type Output = FullDiscussion;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get a full Canvas discussion thread with replies".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "course_id": {
                        "type": "number",
                        "description": "Canvas course id"
                    },
                    "topic_id": {
                        "type": "number",
                        "description": "Canvas discussion topic id"
                    }
                },
                "required": ["course_id", "topic_id"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_full_discussion(args.course_id, args.topic_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseImagesTool;

impl Tool for ListCourseImagesTool {
    const NAME: &'static str = "list_course_images";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<File>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List image files for a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_images(args.course_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetMySingleSubmissionTool;

impl Tool for GetMySingleSubmissionTool {
    const NAME: &'static str = "get_my_single_submission";
    type Error = CanvasAgentToolError;
    type Args = AssignmentArgs;
    type Output = Submission;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get the current user's submission for an assignment".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "course_id": {
                        "type": "number",
                        "description": "Canvas course id"
                    },
                    "assignment_id": {
                        "type": "number",
                        "description": "Canvas assignment id"
                    }
                },
                "required": ["course_id", "assignment_id"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_my_single_submission(args.course_id, args.assignment_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListCourseAssignmentSubmissionsTool;

impl Tool for ListCourseAssignmentSubmissionsTool {
    const NAME: &'static str = "list_course_assignment_submissions";
    type Error = CanvasAgentToolError;
    type Args = AssignmentArgs;
    type Output = Vec<Submission>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List submissions for an assignment in a Canvas course".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "course_id": {
                        "type": "number",
                        "description": "Canvas course id"
                    },
                    "assignment_id": {
                        "type": "number",
                        "description": "Canvas assignment id"
                    }
                },
                "required": ["course_id", "assignment_id"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_course_assignment_submissions(args.course_id, args.assignment_id)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct GetSingleCourseAssignmentSubmissionTool;

impl Tool for GetSingleCourseAssignmentSubmissionTool {
    const NAME: &'static str = "get_single_course_assignment_submission";
    type Error = CanvasAgentToolError;
    type Args = AssignmentStudentArgs;
    type Output = Submission;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "Get one student's submission for a Canvas assignment".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "course_id": {
                        "type": "number",
                        "description": "Canvas course id"
                    },
                    "assignment_id": {
                        "type": "number",
                        "description": "Canvas assignment id"
                    },
                    "student_id": {
                        "type": "number",
                        "description": "Canvas student user id"
                    }
                },
                "required": ["course_id", "assignment_id", "student_id"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.get_single_course_assignment_submission(
            args.course_id,
            args.assignment_id,
            args.student_id,
        )
        .await
        .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListUserSubmissionsTool;

impl Tool for ListUserSubmissionsTool {
    const NAME: &'static str = "list_user_submissions";
    type Error = CanvasAgentToolError;
    type Args = UserSubmissionsArgs;
    type Output = Vec<UserSubmissions>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description:
                "List submissions across assignments for several students in a Canvas course"
                    .to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "course_id": {
                        "type": "number",
                        "description": "Canvas course id"
                    },
                    "student_ids": {
                        "type": "array",
                        "items": { "type": "number" },
                        "description": "Canvas student user ids"
                    }
                },
                "required": ["course_id", "student_ids"]
            }),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_user_submissions(args.course_id, &args.student_ids)
            .await
            .map_err(Into::into)
    }
}

#[derive(Deserialize, Serialize)]
struct ListExternalModuleItemsTool;

impl Tool for ListExternalModuleItemsTool {
    const NAME: &'static str = "list_external_module_items";
    type Error = CanvasAgentToolError;
    type Args = CourseIdArgs;
    type Output = Vec<ModuleItem>;

    async fn definition(&self, _prompt: String) -> ToolDefinition {
        ToolDefinition {
            name: Self::NAME.to_string(),
            description: "List external module items in a Canvas course".to_string(),
            parameters: course_id_schema("Canvas course id"),
        }
    }

    async fn call(&self, args: Self::Args) -> std::result::Result<Self::Output, Self::Error> {
        APP.list_external_module_items(args.course_id)
            .await
            .map_err(Into::into)
    }
}

fn boxed_tools() -> Vec<Box<dyn ToolDyn>> {
    vec![
        Box::new(ListCoursesTool),
        Box::new(GetMeTool),
        Box::new(ListCourseAssignmentsTool),
        Box::new(ListCourseFilesTool),
        Box::new(ListCourseFoldersTool),
        Box::new(ListCourseUsersTool),
        Box::new(ListCourseStudentsTool),
        Box::new(ListFolderFilesTool),
        Box::new(ListFolderFoldersTool),
        Box::new(ListMyFoldersTool),
        Box::new(GetFolderByIdTool),
        Box::new(GetColorsTool),
        Box::new(ListCalendarEventsTool),
        Box::new(ListDiscussionTopicsTool),
        Box::new(GetFullDiscussionTool),
        Box::new(ListCourseImagesTool),
        Box::new(GetMySingleSubmissionTool),
        Box::new(ListCourseAssignmentSubmissionsTool),
        Box::new(GetSingleCourseAssignmentSubmissionTool),
        Box::new(ListUserSubmissionsTool),
        Box::new(ListExternalModuleItemsTool),
    ]
}

struct TrackedTool {
    tool: Box<dyn ToolDyn>,
    events: Channel<Event>,
    references: std::sync::Arc<tokio::sync::Mutex<Vec<crate::agent_reference::AgentReference>>>,
}

impl ToolDyn for TrackedTool {
    fn name(&self) -> String {
        self.tool.name()
    }

    fn definition(&self, prompt: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        self.tool.definition(prompt)
    }

    fn call(&self, args: String) -> WasmBoxedFuture<'_, std::result::Result<String, ToolError>> {
        Box::pin(async move {
            let input: serde_json::Value = serde_json::from_str(&args).unwrap_or_default();
            let name = self.name();
            let activity = ToolActivity::start(&name, input.as_object());
            let _ = self.events.send(Event::Tool {
                tool: activity.clone(),
            });
            let mut result = self.tool.call(args).await;
            let failure = result.as_ref().err().map(|error| match error {
                ToolError::JsonError(_) => "工具参数或返回格式无效。",
                _ => "Canvas 查询失败。",
            });
            let _ = self.events.send(Event::Tool {
                tool: activity.finish(result.as_deref().ok(), failure),
            });
            if let Ok(text) = &mut result {
                let references = crate::agent_reference::annotate_text(&name, &input, text);
                if !references.is_empty() {
                    self.references.lock().await.extend(references.iter().cloned());
                    let _ = self.events.send(Event::References { references });
                }
            }
            result
        })
    }
}

fn split_messages(messages: &[LLMChatMessage]) -> Result<(&str, Vec<Message>)> {
    let (current, previous) = messages
        .split_last()
        .filter(|(current, _)| current.role == "user")
        .ok_or_else(|| AppError::LLMError("缺少本次问题".into()))?;
    let history = previous
        .iter()
        .map(|message| match message.role.as_str() {
            "user" => Ok(Message::user(message.content.clone())),
            "assistant" => Ok(Message::assistant(message.content.clone())),
            _ => Err(AppError::LLMError("对话角色无效".into())),
        })
        .collect::<Result<_>>()?;
    Ok((&current.content, history))
}

fn resolve_agent_options(options: Option<CanvasAgentOptions>) -> (usize, u64) {
    let max_turns = options
        .as_ref()
        .and_then(|value| value.max_turns)
        .unwrap_or(DEFAULT_MAX_TURNS)
        .clamp(MIN_MAX_TURNS, MAX_MAX_TURNS);

    let max_tokens = options
        .as_ref()
        .and_then(|value| value.max_tokens)
        .unwrap_or(DEFAULT_MAX_TOKENS)
        .clamp(MIN_MAX_TOKENS, MAX_MAX_TOKENS);

    (max_turns, max_tokens)
}

#[derive(Serialize)]
pub(crate) struct ChatReply {
    text: String,
    references: Vec<crate::agent_reference::AgentReference>,
    #[serde(rename = "preparedContext", skip_serializing_if = "Option::is_none")]
    prepared_context: Option<VideoPreparedContext>,
    artifacts: presentation::TurnArtifacts,
}

pub(crate) async fn chat(
    messages: &[LLMChatMessage],
    options: Option<CanvasAgentOptions>,
    task: Option<SummaryTask>,
    model_profile: Option<&str>,
    history_access: Option<conversation_history::HistoryAccess>,
    events: Channel<Event>,
) -> Result<ChatReply> {
    if messages.is_empty() {
        return Err(AppError::LLMError("Messages cannot be empty.".to_string()));
    }

    let snapshot = match model_profile {
        Some(name) => crate::client::LlmSnapshot::for_profile(&APP.get_config().await, name)?,
        None => APP.llm_snapshot().await?,
    };
    let references = std::sync::Arc::new(tokio::sync::Mutex::new(Vec::new()));
    let (max_turns, mut max_tokens) = resolve_agent_options(options);
    let video_task = matches!(task, Some(SummaryTask::VideoSummary { .. }));
    let mut preamble = format!(
        "You are Canvas Agent, an SJTU Canvas assistant. \
        Use the provided tools whenever the user asks for factual Canvas data. \
        Only transcribe recordings if the user explicitly requests transcription or confirms sending audio to SJTU AI. \
        Answer in Chinese by default, summarize tool results clearly, and do not invent missing data.\n\n{}\n\n{}\n{}\n\n{MARKDOWN_ANSWER_FORMAT}",
        crate::agent_reference::INSTRUCTIONS, presentation::INSTRUCTIONS,
        presentation::canvas_initial_instructions(),
    );
    let mut prepared_context = None;
    let prepared_messages;
    let mut use_file_tool = false;
    let messages = match task {
        Some(SummaryTask::VideoSummary {
            text,
            options,
            prepared_context: cached,
            has_file_references,
        }) => {
            use_file_tool = has_file_references;
            preamble.push_str("\n\n");
            preamble.push_str(crate::client::video_library::FIXED_RULES);
            if use_file_tool {
                preamble.push_str("\n若使用了引用的课程文件，请区分文件内容与课堂讲解。");
            }
            max_tokens = options.output_tokens.into();
            let (prepared, cached) = crate::client::video_library::prepare_agent_context(
                &snapshot,
                crate::client::video_library::VideoContextRequest {
                    text: &text,
                    history: messages,
                    options: &options,
                    cached,
                },
                &preamble,
                use_file_tool,
                &mut |text| {
                    let _ = events.send(Event::Status { text });
                },
            )
            .await?;
            prepared_context = cached;
            prepared_messages = prepared;
            let _ = events.send(Event::Status {
                text: "等待模型回复".into(),
            });
            prepared_messages.as_slice()
        }
        Some(SummaryTask::FileSummary) => {
            preamble.push_str("\n\n");
            preamble.push_str(FILE_SUMMARY_INSTRUCTIONS);
            messages
        }
        None => messages,
    };
    let (prompt, history) = split_messages(messages)?;
    let presentation = presentation::TurnTools::default();
    let tools = boxed_tools()
        .into_iter()
        .chain(crate::mcp::built_in_tools())
        .filter(|tool| !video_task || (use_file_tool && tool.name() == "read_course_file"))
        .chain([presentation.built_in_tool()])
        .chain(history_access.map(|access| Box::new(access) as Box<dyn ToolDyn>))
        .map(|tool| {
            Box::new(TrackedTool {
                tool,
                events: events.clone(),
                references: references.clone(),
            }) as Box<dyn ToolDyn>
        })
        .collect();
    let mut builder = snapshot
        .client
        .agent(&snapshot.model)
        .preamble(&preamble)
        .tools(tools)
        .default_max_turns(max_turns)
        .max_tokens(max_tokens);
    if let Some(temperature) = snapshot.temperature {
        builder = builder.temperature(f64::from(temperature));
    }
    let agent = builder.build();

    let mut stream = agent.stream_prompt(prompt).with_history(history).await;
    let mut text = String::new();
    let mut after_tools = false;
    let mut reasoning_reported = false;
    while let Some(item) = stream.next().await {
        match item.map_err(|error| AppError::LLMError(error.to_string()))? {
            MultiTurnStreamItem::StreamAssistantItem(StreamedAssistantContent::Text(chunk))
                if !chunk.text.is_empty() =>
            {
                let chunk = if std::mem::take(&mut after_tools) && !text.is_empty() {
                    format!("\n\n{}", chunk.text)
                } else {
                    chunk.text
                };
                text.push_str(&chunk);
                let _ = events.send(Event::Text { text: chunk });
            }
            MultiTurnStreamItem::StreamUserItem(_) => after_tools = true,
            MultiTurnStreamItem::StreamAssistantItem(
                StreamedAssistantContent::Reasoning(_)
                | StreamedAssistantContent::ReasoningDelta { .. },
            ) if video_task && !reasoning_reported && text.is_empty() => {
                reasoning_reported = true;
                let _ = events.send(Event::Status {
                    text: "正在思考".into(),
                });
            }
            MultiTurnStreamItem::CompletionCall(call) => {
                if let Some(usage) = call.usage.filter(|usage| usage.input_tokens > 0) {
                    tracing::info!(
                        prompt_count = usage.input_tokens,
                        cached_prompt_count = usage.cached_input_tokens,
                        "Canvas Agent prompt cache usage (tokens)"
                    );
                }
            }
            MultiTurnStreamItem::FinalResponse(final_reply) if text.is_empty() || after_tools => {
                let reply = final_reply.response();
                if !reply.is_empty() {
                    if !text.is_empty() {
                        text.push_str("\n\n");
                    }
                    text.push_str(reply);
                }
            }
            _ => {}
        }
    }
    let references = std::mem::take(&mut *references.lock().await);
    Ok(ChatReply {
        text,
        references,
        prepared_context,
        artifacts: presentation.artifacts(),
    })
}
