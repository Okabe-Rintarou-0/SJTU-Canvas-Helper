use super::{
    internal, invalid, tool_json, CallToolResult, ErrorData, McpServer, Parameters, ServerHandler,
    Tool,
};
use crate::{app::video_library::VideoCourseScope, APP};
use rig::{
    completion::ToolDefinition,
    tool::{ToolDyn, ToolError},
    wasm_compat::WasmBoxedFuture,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct EmptyArgs {}

#[derive(Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct FileTextArgs {
    /// Canvas file ID from a reference or a file listing.
    pub(super) file_id: i64,
    /// Canvas course ID, when known.
    pub(super) course_id: Option<i64>,
    /// True for an external PDF or DOCX attached from a Canvas module. Requires course_id.
    #[serde(default)]
    pub(super) module_item: bool,
    /// Character offset. Continue with next_offset until it is null.
    #[serde(default)]
    pub(super) offset: usize,
}

#[derive(Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct VideoListArgs {
    /// Canvas course ID from list_courses. Supply exactly one of course_id or teaching_class_id.
    course_id: Option<i64>,
    /// Video Space teaching class ID from list_video_space_courses.
    teaching_class_id: Option<i64>,
}

impl VideoListArgs {
    pub(super) fn scope(&self) -> Result<VideoCourseScope, ErrorData> {
        match (self.course_id, self.teaching_class_id) {
            (Some(id), None) if id > 0 => Ok(VideoCourseScope::Canvas(id)),
            (None, Some(id)) if id > 0 => Ok(VideoCourseScope::VideoSpace(id)),
            _ => Err(invalid(
                "Provide exactly one positive course_id or teaching_class_id",
            )),
        }
    }
}

#[derive(Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct VideoMaterialArgs {
    #[serde(flatten)]
    pub(super) course: VideoListArgs,
    /// The original recording_key from list_course_videos in the same course.
    pub(super) recording_key: String,
    /// Omit on the first call. On later pages supply the previous response's next_offset.
    #[serde(default)]
    pub(super) offset: usize,
}

pub(super) async fn subtitles(
    args: VideoMaterialArgs,
    transcribe: bool,
) -> Result<CallToolResult, ErrorData> {
    APP.agent_recording_subtitles(
        args.course.scope()?,
        &args.recording_key,
        args.offset,
        transcribe,
    )
    .await
    .map(tool_json)
    .map_err(internal)
}

type Handler = fn(String) -> WasmBoxedFuture<'static, Result<CallToolResult, ToolError>>;

struct LearningTool {
    schema: Tool,
    invoke: Handler,
}

impl ToolDyn for LearningTool {
    fn name(&self) -> String {
        self.schema.name.to_string()
    }

    fn definition(&self, _: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        Box::pin(async {
            ToolDefinition {
                name: self.name(),
                description: self
                    .schema
                    .description
                    .as_deref()
                    .unwrap_or_default()
                    .to_owned(),
                parameters: Value::Object((*self.schema.input_schema).clone()),
            }
        })
    }

    fn call(&self, args: String) -> WasmBoxedFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            let result = (self.invoke)(args).await?;
            Ok(result
                .content
                .first()
                .and_then(|content| content.as_text())
                .map(|content| content.text.clone())
                .unwrap_or_default())
        })
    }
}

macro_rules! register_learning_tools {
    ($($name:ident),+ $(,)?) => {
        pub(super) fn is_learning_tool(name: &str) -> bool {
            matches!(name, $(stringify!($name))|+)
        }

        pub(crate) fn built_in_tools() -> impl Iterator<Item = Box<dyn ToolDyn>> {
            [$(
                (stringify!($name), (|args: String| -> WasmBoxedFuture<'static, Result<CallToolResult, ToolError>> {
                    Box::pin(async move {
                        let params = serde_json::from_str(&args)?;
                        let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
                        McpServer.$name(Parameters(params)).await
                            .map_err(|error| ToolError::ToolCallError(Box::new(error)))
                    })
                }) as Handler),
            )+].into_iter().map(|(name, invoke)| {
                let schema = McpServer.get_tool(name).expect("registered Canvas learning tool");
                Box::new(LearningTool { schema, invoke }) as Box<dyn ToolDyn>
            })
        }
    };
}

register_learning_tools!(
    get_course_syllabus,
    read_course_file,
    list_video_space_courses,
    list_course_videos,
    get_course_video_subtitles,
    get_course_video_ocr,
    transcribe_course_video,
);
