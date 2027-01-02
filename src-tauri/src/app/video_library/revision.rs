pub(crate) mod external;

use crate::{agent_reference::Scope, external_agent::Event, APP};
use rig::{
    completion::ToolDefinition,
    tool::{ToolDyn, ToolError},
    wasm_compat::WasmBoxedFuture,
};
use serde::Deserialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::ipc::Channel;

// The recording is fixed by the original attachment. Model arguments can only
// describe corrections, never redirect the write to another course or recording.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    scope: Scope,
    recording_key: String,
    canvas_course_id: Option<i64>,
}

pub(crate) const NAME: &str = "revise_subtitles";

pub(crate) fn tool(target: Target, events: Channel<Event>) -> Box<dyn ToolDyn> {
    Box::new(Revision {
        target,
        events,
        started: AtomicBool::new(false),
    })
}

struct Revision {
    target: Target,
    events: Channel<Event>,
    started: AtomicBool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    instructions: String,
}

impl ToolDyn for Revision {
    fn name(&self) -> String {
        NAME.into()
    }

    fn definition(&self, _: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        Box::pin(async {
            ToolDefinition {
                name: NAME.into(),
                description: "仅当用户当前消息明确要求修改或重新精校本节字幕时使用。根据原始字幕重新精校，成功后替换本地精校版。每轮最多一次。解释、询问、举例或仅讨论修改方案时不要调用。".into(),
                parameters: json!({
                    "type":"object",
                    "properties":{"instructions":{"type":"string","minLength":1,"maxLength":500,
                        "description":"汇总本次修改和仍适用的先前校订要求，保留术语原文。"}},
                    "required":["instructions"],"additionalProperties":false
                }),
            }
        })
    }

    fn call(&self, args: String) -> WasmBoxedFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            let fail = |message: &str| ToolError::ToolCallError(Box::new(std::io::Error::other(message.to_owned())));
            let request: Request = serde_json::from_str(&args).map_err(|_| fail("精校参数无效"))?;
            let instructions = request.instructions.trim();
            if instructions.is_empty() || instructions.chars().count() > 500 {
                return Err(fail("请提供 1 至 500 字的精校要求"));
            }
            if self.started.swap(true, Ordering::AcqRel) {
                return Err(fail("本轮已经发起精校"));
            }
            let scope = self.target.scope.course().map_err(|_| fail("课程标识无效"))?;
            let course = match self.target.scope {
                Scope::Canvas(id) => Some(id),
                Scope::VideoSpace(_) => self.target.canvas_course_id.filter(|id| *id > 0),
            };
            let recording = APP.agent_recording_request(scope, &self.target.recording_key)
                .await.map_err(|_| fail("无法定位原精校录像"))?;
            let result = APP.proofread_video_subtitles(recording, course, true, instructions, self.events.clone())
                .await.map_err(|error| fail(&error.to_string()))?;
            let report = result.report;
            let _ = self.events.send(Event::SubtitleUpdate {
                key: self.target.recording_key.clone(),
                track: Box::new(result.track),
                topic: report.topic,
            });
            Ok(json!({
                "lineCount":report.line_count, "changedLines":report.changed_lines,
                "warnings":result.material.warnings
            }).to_string())
        })
    }
}
