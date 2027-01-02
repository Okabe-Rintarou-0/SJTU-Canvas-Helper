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
    pub(super) course_id: Option<i64>,
    /// Video Space teaching class ID from list_video_space_courses.
    pub(super) teaching_class_id: Option<i64>,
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

#[derive(Deserialize, rmcp::schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub(super) struct TranscriptionArgs {
    #[serde(flatten)]
    pub(super) first: VideoMaterialArgs,
    /// Other recording keys in the same course requiring transcription. Submit together for one approval (12 total).
    #[serde(default)]
    pub(super) additional_recording_keys: Vec<String>,
}

impl TranscriptionArgs {
    fn keys(&self) -> Result<Vec<&str>, ErrorData> {
        let mut keys = Vec::new();
        for key in std::iter::once(&self.first.recording_key).chain(&self.additional_recording_keys) {
            let key = key.trim();
            if key.is_empty() { return Err(invalid("Expected a nonempty recording key")); }
            if !keys.contains(&key) { keys.push(key); }
            if keys.len() > 12 { return Err(invalid("At most 12 recordings per approval")); }
        }
        Ok(keys)
    }
}

#[test]
fn transcription_scope_is_bounded_and_deduplicated() {
    let mut args: TranscriptionArgs = serde_json::from_value(serde_json::json!({
        "course_id": 1, "recording_key": "a", "additional_recording_keys": ["b","a"," b "]
    })).unwrap();
    assert_eq!(args.keys().unwrap(), ["a", "b"]);
    args.additional_recording_keys = (0..12).map(|n| n.to_string()).collect();
    assert!(args.keys().is_err());
}

pub(super) async fn transcription(args: TranscriptionArgs, interactions: &crate::canvas_agent::interaction::Interactions)
    -> Result<CallToolResult, ErrorData> {
    request_transcription(args, || interactions.is_cancelled(), |message| async move {
        let response = interactions.approve(&message).await.map_err(invalid)?;
        Ok(match response["action"].as_str() {
            Some("accept") => "accept",
            Some("decline") => "decline",
            _ => "cancel",
        })
    }).await
}

// Both MCP elicitation and in-app approvals authorize exactly the displayed, resolved keys.
pub(super) async fn request_transcription<F: std::future::Future<Output = Result<&'static str, ErrorData>>>(
    request: TranscriptionArgs,
    cancelled: impl Fn() -> bool,
    approve: impl FnOnce(String) -> F,
) -> Result<CallToolResult, ErrorData> {
    let args = &request.first;
    let scope = args.course.scope()?;
    let keys = request.keys()?;
    let batch = keys.len() > 1;
    let mut results = Vec::new();
    let mut pending = Vec::new();
    let (account, config) = {
        let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
        let account = crate::app::App::read_account_info().map_err(internal)?.current_account;
        let config = APP.get_config().await;
        for key in keys {
            if cancelled() { return Err(invalid("Transcription request cancelled")); }
            let mut existing = APP.agent_recording_subtitles(scope, key, args.offset, false, args.time_window()?).await.map_err(internal)?;
            if existing["transcription_available"] != true {
                if !batch { return Ok(tool_json(existing)); }
                // Never return multiple full pages of captions in a batch status response.
                if let Some(object) = existing.as_object_mut() { object.remove("cues"); }
                results.push(existing);
                continue;
            }
            let authorization = APP.begin_transcription_authorization(scope, key).await
                .ok_or_else(|| invalid("Transcription authorization or processing is already in progress. Check get_course_video_subtitles."))?;
            let title = existing["title"].as_str().unwrap_or("课堂录像").replace(['\r', '\n'], " ");
            pending.push((key, title, authorization));
        }
        (account, config)
    };
    if pending.is_empty() { return Ok(tool_json(serde_json::json!({ "recordings": results }))); }
    let message = if pending.len() == 1 {
        format!("是否将「{}」的录像音频上传至 SJTU AI 校内转录服务？", pending[0].1)
    } else {
        let titles = pending.iter().map(|(_, title, _)| format!("· {title}")).collect::<Vec<_>>();
        format!("是否将以下 {} 节录像的音频上传至 SJTU AI 校内转录服务？\n{}", pending.len(), titles.join("\n"))
    };
    let action = approve(message).await?;
    if action != "accept" {
        for (_, _, authorization) in pending { authorization.resolve(action); }
        return Err(invalid(if action == "decline" {
            "User declined transcription authorization. No transcription was started."
        } else { "Transcription authorization was cancelled. No transcription was started." }));
    }
    let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
    let current = APP.get_config().await;
    if cancelled() || crate::app::App::read_account_info().map_err(internal)?.current_account != account
        || current.token != config.token || current.ja_auth_cookie != config.ja_auth_cookie || current.account_type != config.account_type {
        return Err(invalid("Transcription request expired after an account change or cancellation"));
    }
    for (key, _, authorization) in pending {
        if cancelled() { return Err(invalid("Transcription request cancelled")); }
        authorization.resolve("accept");
        match APP.start_agent_transcription(scope, key, args.offset).await {
            Ok(result) if !batch => return Ok(tool_json(result)),
            Ok(result) => results.push(result),
            Err(error) if !batch => return Err(internal(error)),
            Err(error) => results.push(serde_json::json!({ "recording_key": key,
                "transcription_status": "failed", "transcription_error": error.to_string() })),
        }
    }
    Ok(tool_json(serde_json::json!({ "recordings": results })))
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
    list_course_live_sessions,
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
