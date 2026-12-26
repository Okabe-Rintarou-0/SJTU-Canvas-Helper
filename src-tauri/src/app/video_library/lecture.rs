use super::{agent::recording_ocr, failure, App, RecordingRequest};
use crate::{
    canvas_agent::turn::{TaskTools, TASK_TOOL_LIMIT},
    client::file_parser::ExtractedFile,
    error::Result,
    model::File,
};
use serde_json::{json, Value};

use rig::{
    completion::ToolDefinition,
    tool::{ToolDyn, ToolError},
    wasm_compat::WasmBoxedFuture,
};
use std::{sync::Arc, time::Duration};
use tokio::sync::Mutex;

struct LectureTools {
    app: &'static App,
    request: RecordingRequest,
    course_id: Option<i64>,
    files: Option<Vec<File>>,
    offered: std::collections::HashSet<usize>,
    remaining: usize,
}

const GUIDE: &str = r#"先结合课程名、上课时间和字幕判断可能误听的专业术语。优先调用 read_slides 查本节幻灯片 OCR，若提供讲义工具，遇到疑难词时可用 list_handouts 列出本课资料，read_handout 读取目录中相关讲义。最多查阅4次。read_slides 和 read_handout 可带 query（一个关键词，留空时概览），read_handout 必须带 index（从 list_handouts 返回的序号）。只用与课堂语境一致的资料校对 terms，不从课件引入无关内容。"#;

fn readable(file: &File) -> bool {
    !file.locked
        && !file.url.is_empty()
        && file.size <= 24 * 1024 * 1024
        && file.display_name.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(ext.to_ascii_lowercase().as_str(), "pptx" | "pdf" | "docx")
        })
}

// For an overview sample the whole lecture, not just its cover and contents.
// For a query return only matching windows. Keep the payload bounded and omit download URLs.
fn excerpts<'a>(pages: impl Iterator<Item = &'a str>, query: &str) -> Vec<String> {
    let query = query.trim().to_lowercase();
    let mut rows: Vec<String> = Vec::new();
    for text in pages.take(1000) {
        if text.trim().is_empty() {
            continue;
        }
        if query.is_empty() {
            let chars: Vec<char> = text.chars().take(40_000).collect();
            for chunk in chars.chunks(290) {
                rows.push(chunk.iter().collect::<String>());
                if rows.len() >= 1200 {
                    break;
                }
            }
            if rows.len() >= 1200 {
                break;
            }
        } else {
            let text: String = text.chars().take(80_000).collect();
            let lower = text.to_lowercase();
            if let Some(pos) = lower.find(&query) {
                let start = lower[..pos].chars().count().saturating_sub(115);
                rows.push(text.chars().skip(start).take(290).collect());
                if rows.len() >= 12 {
                    break;
                }
            }
        }
    }
    if rows.len() <= 12 {
        return rows;
    }
    (0..12)
        .map(|n| rows[n * (rows.len() - 1) / 11].clone())
        .collect()
}

impl LectureTools {
    async fn load_files(&self) -> Result<Vec<File>> {
        let id = self
            .course_id
            .ok_or_else(|| failure("未关联 Canvas 课程"))?;
        let videos = self.app.get_canvas_videos(id).await?;
        // Resolve membership on the host, including merged video-space alternatives.
        if !videos.iter().any(|v| {
            self.request
                .candidates
                .iter()
                .any(|c| c.video_id == v.video_id)
        }) {
            return Err(failure("无法核实本节录像所属课程"));
        }
        let files = self.app.list_course_files(id).await?;
        Ok(files.into_iter().filter(readable).collect())
    }

    async fn read(&mut self, name: &str, args: &Value) -> Result<Value> {
        let query = args["query"].as_str().unwrap_or_default();
        match name {
            "read_slides" => {
                let slides = self.app.recording_slides_raw(&self.request).await?;
                let text: Vec<_> = recording_ocr(&slides, None)
                    .take(600)
                    .map(|(_, t, _)| t)
                    .collect();
                Ok(json!(excerpts(text.iter().map(String::as_str), query)))
            }
            "list_handouts" => {
                if self.files.is_none() {
                    self.files = Some(self.load_files().await?);
                }
                let query = query.to_lowercase();
                let files: Vec<_> = self.files.iter().flatten().enumerate()
                    .filter(|(_, file)| file.display_name.to_lowercase().contains(&query))
                    .take(60).map(|(index,f)| {
                        self.offered.insert(index);
                        json!({"index":index,"name":f.display_name.chars().take(64).collect::<String>()})
                    }).collect();
                Ok(json!(files))
            }
            "read_handout" => {
                let file = args["index"]
                    .as_u64()
                    .and_then(|i| usize::try_from(i).ok())
                    .filter(|i| self.offered.contains(i))
                    .and_then(|i| self.files.as_ref()?.get(i))
                    .ok_or_else(|| failure("讲义不在本课目录中"))?;
                let text = self.app.read_file_text(file, self.course_id, false).await?;
                Ok(json!(match text.as_ref() {
                    ExtractedFile::Pages(pages) =>
                        excerpts(pages.iter().map(String::as_str), query),
                    ExtractedFile::Text(s) => excerpts(std::iter::once(s.as_str()), query),
                }))
            }
            _ => Err(failure("不允许此工具")),
        }
    }
}

struct LectureTool {
    name: &'static str,
    state: Arc<Mutex<LectureTools>>,
}

pub(super) fn tools(
    app: &'static App,
    request: &RecordingRequest,
    course_id: Option<i64>,
    events: tauri::ipc::Channel<crate::external_agent::Event>,
) -> TaskTools {
    let state = Arc::new(Mutex::new(LectureTools {
        app,
        request: request.clone(),
        course_id,
        files: None,
        offered: Default::default(),
        remaining: TASK_TOOL_LIMIT,
    }));
    let tools = ["read_slides", "list_handouts", "read_handout"]
        .into_iter()
        .filter(|name| course_id.is_some() || *name == "read_slides")
        .map(|name| {
            Box::new(LectureTool {
                name,
                state: state.clone(),
            }) as Box<dyn ToolDyn>
        })
        .collect();
    TaskTools {
        instructions: GUIDE,
        events,
        tools,
    }
}

impl ToolDyn for LectureTool {
    fn name(&self) -> String {
        self.name.to_owned()
    }

    fn definition(&self, _: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        Box::pin(async move {
            let mut parameters = json!({
                "type":"object", "additionalProperties":false,
                "properties":{"query":{"type":"string","description":"一个关键词，留空时返回概览"}}
            });
            let description = match self.name {
                "read_slides" => "按关键词查阅本节幻灯片 OCR",
                "list_handouts" => "按文件名查找本课讲义，返回可读序号和文件名",
                _ => {
                    parameters["properties"]["index"] = json!({"type":"integer","minimum":0,"description":"list_handouts 返回的讲义序号"});
                    parameters["required"] = json!(["index"]);
                    "查阅本课指定讲义的相关片段"
                }
            };
            ToolDefinition {
                name: self.name(),
                description: description.into(),
                parameters,
            }
        })
    }

    fn call(&self, args: String) -> WasmBoxedFuture<'_, std::result::Result<String, ToolError>> {
        Box::pin(async move {
            // Multiple tool calls can arrive in one model turn. Enforce a shared
            // read budget even then, and keep transport errors out of the model.
            let unavailable = || Ok(r#"{"unavailable":true}"#.to_owned());
            if args.len() > 512 {
                return unavailable();
            }
            let Ok(args) = serde_json::from_str::<Value>(&args) else {
                return unavailable();
            };
            let mut state = self.state.lock().await;
            if state.remaining == 0 {
                return unavailable();
            }
            state.remaining -= 1;
            match tokio::time::timeout(Duration::from_secs(15), state.read(self.name, &args)).await
            {
                Ok(Ok(value)) => Ok(value.to_string()),
                _ => unavailable(),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_available_documents_and_bounded_matching_windows() {
        let mut file = File {
            display_name: "lecture.PDF".into(),
            url: "https://example.test".into(),
            ..Default::default()
        };
        assert!(readable(&file));
        file.locked = true;
        assert!(!readable(&file));
        file.locked = false;
        file.display_name = "recording.mp4".into();
        assert!(!readable(&file));
        let page = format!("{}FFT{}", "教学".repeat(150), "无关".repeat(500));
        let result = excerpts(["unrelated", page.as_str()].into_iter(), "fft");
        assert_eq!(result.len(), 1);
        assert!(result[0].contains("FFT"));
        assert!(result[0].chars().count() <= 290);
        assert!(excerpts(std::iter::repeat("反复出现的概念"), "").len() <= 12);
    }
}
