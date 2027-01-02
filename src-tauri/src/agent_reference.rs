use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    app::video_library::VideoCourseScope,
    error::{AppError, Result},
    model::{CanvasVideo, File},
    APP,
};

pub(crate) const INSTRUCTIONS: &str = "Cite Canvas sources using Markdown [short source label](#ref=REF_ID) with the exact ref_id returned by a Canvas tool or attached by the user. Keep citation links outside backticks and code blocks. To point to a time in a classroom recording, link to the recording itself with [short label and time](#ref=REF_ID&timeMs=12345), using the integer time_ms from its subtitle or OCR result. Use the recording link without a time for untimed material. For a PDF or PPTX with page or slide numbers from read_course_file, cite a specific page or slide with [short label and page](#ref=REF_ID&page=3), using the physical page or slide number from the extracted text. Never invent reference IDs, timestamps or page numbers.";

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(tag = "source", content = "id", rename_all = "camelCase")]
pub(crate) enum Scope {
    Canvas(i64),
    VideoSpace(i64),
}

impl Scope {
    fn from_input(input: &Value) -> Option<Self> {
        positive(&input["course_id"])
            .map(Self::Canvas)
            .or_else(|| positive(&input["teaching_class_id"]).map(Self::VideoSpace))
    }

    pub(crate) fn course(self) -> Result<VideoCourseScope> {
        match self {
            Self::Canvas(id) if id > 0 => Ok(VideoCourseScope::Canvas(id)),
            Self::VideoSpace(id) if id > 0 => Ok(VideoCourseScope::VideoSpace(id)),
            _ => Err(AppError::AgentReference("课程标识无效".to_owned())),
        }
    }

    fn input(self) -> Value {
        match self {
            Self::Canvas(id) => json!({"course_id": id}),
            Self::VideoSpace(id) => json!({"teaching_class_id": id}),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Target {
    File {
        course_id: Option<i64>,
        file_id: i64,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        module_item: bool,
    },
    Video {
        scope: Scope,
        recording_key: String,
    },
    Syllabus {
        course_id: i64,
    },
    Assignment {
        course_id: i64,
        assignment_id: i64,
    },
    Discussion {
        course_id: i64,
        topic_id: i64,
    },
}

#[derive(Clone, Serialize)]
pub(crate) struct AgentReference {
    id: String,
    label: String,
    #[serde(flatten)]
    target: Target,
}

fn positive(value: &Value) -> Option<i64> {
    value.as_i64().filter(|id| *id > 0)
}

fn register(node: &mut Value, target: Target, label: &str, refs: &mut Vec<AgentReference>) {
    // The same object keeps its ID across turns. Only objects resolved by Canvas are registered.
    use md5::{Digest, Md5};
    let id = format!(
        "r-{:x}",
        Md5::digest(serde_json::to_vec(&target).expect("serializable reference target"))
    );
    node["ref_id"] = json!(id);
    refs.push(AgentReference {
        id,
        target,
        label: label.chars().take(240).collect(),
    });
}

pub(crate) fn annotate(name: &str, input: &Value, output: &mut Value) -> Vec<AgentReference> {
    if name == "transcribe_course_video" {
        if let Some(items) = output.get_mut("recordings").and_then(Value::as_array_mut) {
            return items.iter_mut().flat_map(|item| annotate(name, input, item)).collect();
        }
    }
    let mut refs = Vec::new();
    let course_id = positive(&input["course_id"]);
    if let Some(items) = output.as_array_mut() {
        for item in items {
            let id = positive(&item["id"]);
            let target_and_label = match name {
                "list_course_files" | "list_folder_files" | "list_course_images" => {
                    id.map(|file_id| (Target::File { course_id, file_id, module_item: false }, &item["display_name"]))
                }
                "list_course_assignments" => id
                    .zip(positive(&item["course_id"]).or(course_id))
                    .map(|(assignment_id, course_id)| {
                        (
                            Target::Assignment {
                                course_id,
                                assignment_id,
                            },
                            &item["name"],
                        )
                    }),
                "list_discussion_topics" => id.zip(course_id).map(|(topic_id, course_id)| {
                    (
                        Target::Discussion {
                            course_id,
                            topic_id,
                        },
                        &item["title"],
                    )
                }),
                "list_course_videos" => Scope::from_input(input)
                    .zip(item["recording_key"].as_str())
                    .map(|(scope, key)| {
                        (
                            Target::Video {
                                scope,
                                recording_key: key.to_owned(),
                            },
                            &item["title"],
                        )
                    }),
                _ => None,
            };
            if let Some((target, label)) = target_and_label {
                let label = label.as_str().unwrap_or("Canvas 资料");
                let label = match item["start_time"].as_str() {
                    Some(start)
                        if name == "list_course_videos"
                            && !start.is_empty()
                            && !label.contains(start) =>
                    {
                        format!("{label} · {start}")
                    }
                    _ => label.to_owned(),
                };
                register(item, target, &label, &mut refs);
            }
        }
        return refs;
    }
    if !output.is_object() {
        return refs;
    }
    match name {
        "read_course_file" => {
            if let Some(file_id) = positive(&output["file_id"]) {
                let label = output["display_name"]
                    .as_str()
                    .unwrap_or("课程文件")
                    .to_owned();
                register(
                    output,
                    Target::File { course_id, file_id, module_item: input["module_item"].as_bool().unwrap_or(false) },
                    &label,
                    &mut refs,
                );
            }
        }
        "get_course_syllabus" => {
            if let Some(course_id) = course_id {
                let label = format!(
                    "{} · 教学大纲",
                    output["course_name"].as_str().unwrap_or("课程")
                );
                register(output, Target::Syllabus { course_id }, &label, &mut refs);
            }
        }
        "get_full_discussion" => {
            if let Some((course_id, topic_id)) = course_id.zip(positive(&input["topic_id"])) {
                register(
                    output,
                    Target::Discussion {
                        course_id,
                        topic_id,
                    },
                    "讨论主题",
                    &mut refs,
                );
            }
        }
        "get_course_video_subtitles" | "transcribe_course_video" | "get_course_video_ocr" | "get_course_video_timeline" => {
            let Some((scope, key)) = Scope::from_input(input).zip(output["recording_key"].as_str())
            else {
                return refs;
            };
            let key = key.to_owned();
            let title = output["title"].as_str().unwrap_or("课堂录像").to_owned();
            let ocr = name == "get_course_video_ocr";
            if let Some(entries) = output.get_mut(if ocr { "slides" } else { "cues" }).and_then(Value::as_array_mut) {
                for entry in entries {
                    let time_ms = if ocr {
                        entry["time_seconds"]
                            .as_u64()
                            .and_then(|sec| sec.checked_mul(1000))
                    } else {
                        entry["start_ms"].as_u64()
                    };
                    if let Some(time_ms) = time_ms {
                        entry["time_ms"] = json!(time_ms);
                    }
                }
            }
            register(
                output,
                Target::Video { scope, recording_key: key },
                &title,
                &mut refs,
            );
        }
        _ => {}
    }
    refs
}

pub(crate) fn annotate_text(name: &str, input: &Value, text: &mut String) -> Vec<AgentReference> {
    if !matches!(
        name,
        "list_course_files"
            | "list_folder_files"
            | "list_course_images"
            | "list_course_assignments"
            | "list_discussion_topics"
            | "get_full_discussion"
            | "get_course_syllabus"
            | "list_course_videos"
            | "read_course_file"
            | "get_course_video_subtitles"
            | "transcribe_course_video"
            | "get_course_video_ocr"
            | "get_course_video_timeline"
    ) {
        return Vec::new();
    }
    let Ok(mut data) = serde_json::from_str(text) else {
        return Vec::new();
    };
    let refs = annotate(name, input, &mut data);
    if !refs.is_empty() {
        *text = data.to_string();
    }
    refs
}

#[tauri::command]
pub(crate) async fn list_agent_references(
    scope: Scope,
    kind: String,
) -> Result<Vec<AgentReference>> {
    let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
    let video_scope = scope.course()?;
    let (name, mut output) = match (kind.as_str(), scope) {
        ("video", _) => (
            "list_course_videos",
            APP.list_agent_recordings(video_scope).await?,
        ),
        ("file", Scope::Canvas(id)) => {
            ("list_course_files", json!(APP.list_course_files(id).await?))
        }
        ("assignment", Scope::Canvas(id)) => (
            "list_course_assignments",
            json!(APP.list_course_assignments(id).await?),
        ),
        ("discussion", Scope::Canvas(id)) => (
            "list_discussion_topics",
            json!(APP.list_discussion_topics(id).await?),
        ),
        ("syllabus", Scope::Canvas(id)) => (
            "get_course_syllabus",
            json!({ "course_name": APP.get_course_syllabus(id).await?.name }),
        ),
        _ => {
            return Err(AppError::AgentReference(
                "此课程不支持该引用类型".to_owned(),
            ))
        }
    };
    Ok(annotate(name, &scope.input(), &mut output))
}

#[tauri::command]
pub(crate) async fn get_agent_reference_file(file_id: i64, course_id: Option<i64>, module_item: Option<bool>) -> Result<File> {
    let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
    if file_id <= 0 || course_id.is_some_and(|id| id <= 0) {
        return Err(AppError::AgentReference("文件标识无效".to_owned()));
    }
    if module_item.unwrap_or(false) { APP.get_reference_module_file(file_id, course_id).await }
    else { APP.get_reference_file(file_id, course_id).await }
}

#[tauri::command]
pub(crate) async fn get_agent_reference_video(
    scope: Scope,
    recording_key: String,
) -> Result<CanvasVideo> {
    let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
    APP.agent_recording(scope.course()?, &recording_key).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_results_link_to_the_same_course_resources_as_the_picker() {
        let input = json!({"course_id": 12});
        for (tool, output, kind, label) in [
            ("list_course_files", json!([{"id": 7, "display_name": "Sample notes.pdf"}]), "file", "Sample notes.pdf"),
            ("list_course_assignments", json!([{"id": 8, "name": "Sample design"}]), "assignment", "Sample design"),
            ("list_discussion_topics", json!([{"id": 9, "title": "Sample review"}]), "discussion", "Sample review"),
            ("get_course_syllabus", json!({"course_name": "Sample course"}), "syllabus", "Sample course · 教学大纲"),
        ] {
            let mut text = output.to_string();
            let refs = serde_json::to_value(annotate_text(tool, &input, &mut text)).unwrap();
            assert_eq!(refs.as_array().unwrap().len(), 1);
            assert_eq!(refs[0]["kind"], kind);
            assert_eq!(refs[0]["courseId"], 12);
            assert_eq!(refs[0]["label"], label);
            let annotated: Value = serde_json::from_str(&text).unwrap();
            let item = if annotated.is_array() { &annotated[0] } else { &annotated };
            assert_eq!(item["ref_id"], refs[0]["id"]);
        }

        let mut listing = json!([{"id": 7, "display_name": "Sample notes.pdf"}, {"id": -1}]);
        let listed = annotate("list_course_files", &input, &mut listing);
        assert_eq!(listed.len(), 1);
        assert!(listing[1].get("ref_id").is_none());
        let mut file = json!({"file_id": 7, "display_name": "Sample notes.pdf"});
        annotate("read_course_file", &input, &mut file);
        assert_eq!(listing[0]["ref_id"], file["ref_id"]);
        let mut module = json!({"file_id": 7, "display_name": "Sample notes.pdf"});
        annotate("read_course_file", &json!({"course_id": 12, "module_item": true}), &mut module);
        assert_ne!(file["ref_id"], module["ref_id"]);

        let mut invalid = "Not a structured Canvas response".to_owned();
        assert!(annotate_text("read_course_file", &input, &mut invalid).is_empty());
        assert_eq!(invalid, "Not a structured Canvas response");
    }

    #[test]
    fn video_tools_share_a_recording_reference_and_keep_timestamp_units() {
        let input = json!({"course_id": 12});
        let mut recordings = json!([{"recording_key": "canvas:recording", "title": "录像"}]);
        annotate("list_course_videos", &input, &mut recordings);
        let examples = [
            (
                "get_course_video_subtitles",
                json!({"cues": [{"start_ms": 1456, "text": "字幕"}]}),
                Some(1456),
                "cues",
            ),
            (
                "get_course_video_ocr",
                json!({"slides": [{"time_seconds": 16, "text": "幻灯片"}]}),
                Some(16000),
                "slides",
            ),
            (
                "get_course_video_timeline",
                json!({"entries": [{"kind": "subtitle", "time_ms": 1456, "text": "字幕"}]}),
                Some(1456),
                "entries",
            ),
            (
                "transcribe_course_video",
                json!({"text": "转录"}),
                None,
                "",
            ),
        ];
        for (tool, mut output, time_ms, rows) in examples {
            output["recording_key"] = json!("canvas:recording");
            output["title"] = json!("录像");
            let references = annotate(tool, &input, &mut output);
            let reference = serde_json::to_value(&references[0]).unwrap();
            assert_eq!(reference["scope"], json!({"source": "canvas", "id": 12}));
            assert_eq!(output["ref_id"], recordings[0]["ref_id"]);
            assert_eq!(output["ref_id"], reference["id"]);
            if let Some(time_ms) = time_ms {
                assert_eq!(output[rows][0]["time_ms"], time_ms);
                assert!(output[rows][0].get("ref_id").is_none());
            } else {
                assert!(output.get("time_ms").is_none());
            }
        }
    }
}
