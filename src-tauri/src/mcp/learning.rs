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
use std::ops::RangeInclusive;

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
    /// True for an external PDF, DOCX, or PPTX attached from a Canvas module. Requires course_id.
    #[serde(default)]
    pub(super) module_item: bool,
    /// Character offset. Continue with next_offset until it is null.
    #[serde(default)]
    pub(super) offset: usize,
    /// First physical PDF page or PPTX slide (1-based). Omit for full document.
    pub(super) start_page: Option<usize>,
    /// Last physical PDF page or PPTX slide (inclusive). Use the same bounds when continuing.
    pub(super) end_page: Option<usize>,
}

#[derive(Clone, Deserialize, rmcp::schemars::JsonSchema)]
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

#[derive(Clone, Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct VideoMaterialArgs {
    #[serde(flatten)]
    pub(super) course: VideoListArgs,
    /// The original recording_key from list_course_videos in the same course.
    pub(super) recording_key: String,
    /// Omit on the first call. On later pages supply the previous response's next_offset.
    #[serde(default)]
    pub(super) offset: usize,
    /// Optional lower bound on the recording timeline in milliseconds.
    pub(super) start_ms: Option<u64>,
    /// Optional upper bound on the recording timeline in milliseconds.
    pub(super) end_ms: Option<u64>,
}

impl VideoMaterialArgs {
    pub(super) fn time_window(&self) -> Result<Option<RangeInclusive<u64>>, ErrorData> {
        if self.start_ms.is_none() && self.end_ms.is_none() {
            return Ok(None);
        }
        let start = self.start_ms.unwrap_or(0);
        let end = self.end_ms.unwrap_or(u64::MAX);
        if start > end {
            return Err(invalid("start_ms must be less than or equal to end_ms"));
        }
        Ok(Some(start..=end))
    }
}

#[cfg(test)]
#[tokio::test]
async fn timeline_tool_validates_scope_and_bounds_before_fetching_materials() {
    use serde_json::json;

    let timeline = |arguments: Value| serde_json::from_value::<VideoMaterialArgs>(arguments).unwrap();
    let all = timeline(json!({"course_id": 42, "recording_key": "canvas:demo"}));
    assert!(matches!(all.course.scope(), Ok(VideoCourseScope::Canvas(42))));
    assert!(all.time_window().unwrap().is_none());
    let segment = timeline(json!({
        "teaching_class_id": 42, "recording_key": "videoSpace:demo", "end_ms": 9000, "offset": 4,
    }));
    assert!(matches!(segment.course.scope(), Ok(VideoCourseScope::VideoSpace(42))));
    assert_eq!(segment.time_window().unwrap(), Some(0..=9000));
    assert_eq!(segment.offset, 4);
    for input in [
        json!({"course_id": 42, "teaching_class_id": 42, "recording_key": "canvas:demo"}),
        json!({"course_id": 0, "recording_key": "canvas:demo"}),
        json!({"course_id": 42, "recording_key": "canvas:demo", "start_ms": 9000, "end_ms": 8000}),
    ] {
        let tool = built_in_tools().find(|tool| tool.name() == "get_course_video_timeline").unwrap();
        assert_eq!(tool.definition(String::new()).await.name, "get_course_video_timeline");
        assert!(tool.call(input.to_string()).await.is_err());
    }
}

pub(super) async fn subtitles(
    args: VideoMaterialArgs,
    wait_for_transcription: bool,
) -> Result<CallToolResult, ErrorData> {
    APP.agent_recording_subtitles(
        args.course.scope()?,
        &args.recording_key,
        args.offset,
        wait_for_transcription,
        args.time_window()?,
    )
    .await
    .map(tool_json)
    .map_err(internal)
}

pub(super) async fn transcription(args: VideoMaterialArgs, interactions: &crate::canvas_agent::interaction::Interactions)
    -> Result<CallToolResult, ErrorData> {
    let scope = args.course.scope()?;
    let (title, account, config, authorization) = {
        let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
        if interactions.is_cancelled() { return Err(invalid("Agent turn cancelled")); }
        let account = crate::app::App::read_account_info().map_err(internal)?.current_account;
        let config = APP.get_config().await;
        let existing = APP.agent_recording_subtitles(scope, &args.recording_key, args.offset, false, args.time_window()?).await.map_err(internal)?;
        if existing["transcription_available"] != true { return Ok(tool_json(existing)); }
        let authorization = APP.begin_transcription_authorization(scope, &args.recording_key).await
            .ok_or_else(|| invalid("Transcription authorization or processing is already in progress. Check get_course_video_subtitles."))?;
        let title = existing["title"].as_str().unwrap_or("课堂录像").to_owned();
        (title, account, config, authorization)
    };
    let response = interactions.approve(&format!("是否将「{title}」的录像音频上传至 SJTU AI 校内转录服务？")).await.map_err(invalid)?;
    let action = response["action"].as_str().unwrap_or_default();
    authorization.resolve(action);
    match action {
        "accept" => {},
        "decline" => return Err(invalid("User declined transcription authorization. No transcription was started.")),
        _ => return Err(invalid("Transcription authorization was cancelled. No transcription was started.")),
    }
    let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
    let current = APP.get_config().await;
    if interactions.is_cancelled() || crate::app::App::read_account_info().map_err(internal)?.current_account != account
        || current.token != config.token || current.ja_auth_cookie != config.ja_auth_cookie || current.account_type != config.account_type {
        return Err(invalid("Transcription request expired after an account change or cancellation"));
    }
    APP.start_agent_transcription(scope, &args.recording_key, args.offset).await.map(tool_json).map_err(internal)
}

pub(crate) struct TranscriptionTool(pub(crate) crate::canvas_agent::interaction::Interactions);

impl ToolDyn for TranscriptionTool {
    fn name(&self) -> String { "transcribe_course_video".into() }
    fn definition(&self, _: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        Box::pin(async {
            let schema = McpServer.get_tool("transcribe_course_video").expect("registered transcription tool");
            ToolDefinition { name: self.name(), description: schema.description.as_deref().unwrap_or_default().to_owned(), parameters: Value::Object((*schema.input_schema).clone()) }
        })
    }
    fn call(&self, args: String) -> WasmBoxedFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            let result = transcription(serde_json::from_str(&args)?, &self.0).await.map_err(|error| ToolError::ToolCallError(Box::new(error)))?;
            Ok(result.content.first().and_then(|content| content.as_text()).map(|text| text.text.clone()).unwrap_or_default())
        })
    }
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
    get_course_video_timeline,
    transcribe_course_video,
);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn video_time_window_is_optional_and_validated() {
        let args = |start, end| {
            serde_json::from_value::<VideoMaterialArgs>(json!({
                "course_id": 10, "recording_key": "canvas:video", "start_ms": start, "end_ms": end
            })).unwrap()
        };
        assert!(args(None, None).time_window().unwrap().is_none());
        assert_eq!(args(Some(0), Some(90_000)).time_window().unwrap(), Some(0..=90_000));
        assert!(args(Some(100), Some(50)).time_window().is_err());
        for name in ["get_course_video_subtitles", "get_course_video_ocr", "get_course_video_timeline"] {
            let schema = McpServer.get_tool(name).unwrap().input_schema;
            assert!(schema["properties"]["start_ms"].is_object());
            assert!(schema["properties"]["end_ms"].is_object());
        }
    }
}
