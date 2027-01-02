use std::time::Instant;

use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToolActivity {
    pub(crate) id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) detail: Option<String>,
    pub(crate) name: String,
    pub(crate) label: &'static str,
    pub(crate) status: ToolStatus,
    input: Map<String, Value>,
    duration_ms: Option<u64>,
    result_count: Option<usize>,
    failure: Option<&'static str>,
    #[serde(skip)]
    pub(crate) references: Vec<crate::agent_reference::AgentReference>,
    #[serde(skip)]
    started: Instant,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolStatus {
    Running,
    Completed,
    Failed,
}

impl ToolActivity {
    pub(crate) fn start(name: &str, arguments: Option<&Map<String, Value>>) -> Self {
        let mut input = Map::new();
        if let Some(arguments) = arguments {
            if name == "workspace_files" && arguments.get("action").and_then(Value::as_str) == Some("write") {
                if let Some(path) = arguments.get("name").and_then(Value::as_str).filter(|p| p.len() <= 4096) {
                    input.insert("workspace_path".to_owned(), Value::from(path));
                }
            }
            for key in ["course_id", "assignment_id", "file_id", "folder_id", "topic_id", "teaching_class_id"] {
                if let Some(value) = arguments.get(key).and_then(Value::as_i64) {
                    input.insert(key.to_owned(), Value::from(value));
                }
            }
            for key in ["start_date", "end_date"] {
                if let Some(date) = arguments
                    .get(key)
                    .and_then(Value::as_str)
                    .and_then(|date| chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
                {
                    input.insert(key.to_owned(), Value::from(date.to_string()));
                }
            }
            if let Some(contexts) = arguments.get("context_codes").and_then(Value::as_array) {
                input.insert("context_count".to_owned(), Value::from(contexts.len()));
            }
        }
        let label = match name {
            "native_command" => "执行命令",
            "native_search" => "搜索文件",
            "native_web_search" => "搜索网页",
            "native_read" => "读取本地文件",
            "native_edit" => "编辑本地文件",
            "workspace_files" => match arguments.and_then(|a| a.get("action")).and_then(Value::as_str) {
                Some("write") => "生成工作区文件",
                Some("read") => "读取工作区文件",
                _ => "查看工作区文件",
            },
            "list_courses" => "读取课程列表",
            "propose_learning_view" => "准备学习资料入口",
            "propose_conversation_update" => "准备会话信息",
            super::presentation::RECORDING_TOPICS_TOOL => "生成课堂主题",
            super::conversation_history::NAME => "读取引用会话",
            "get_course_syllabus" => "读取教学大纲",
            "list_video_space_courses" => "列出视频空间课程",
            "list_course_videos" => "列出课堂录像",
            "get_course_video_subtitles" => "读取课堂录像字幕",
            crate::app::video_library::revision::NAME => "重新精校字幕",
            crate::app::video_library::revision::external::READ => "读取待精校字幕",
            crate::app::video_library::revision::external::APPLY => "确认并保存精校字幕",
            "read_slides" => "查阅本节幻灯片",
            "list_handouts" => "查找本课讲义",
            "read_handout" => "核对讲义术语",
            "get_course_video_ocr" => "读取课堂录像 OCR",
            "list_course_live_sessions" => "查询课程直播",
            "get_live_context" => "查看直播现场",
            "read_live_audio" => "听取直播片段",
            "read_live_frame" => "查看直播画面",
            "get_course_video_timeline" => "读取课堂字幕与 OCR 时间线",
            "transcribe_course_video" => "发起课堂录像转录",
            "get_me" => "读取个人资料",
            "list_course_assignments" => "读取课程作业",
            "list_course_files" | "list_folder_files" => "列出文件",
            "read_course_file" => "读取课程文件",
            "ask_user" => "询问用户",
            "list_course_folders" | "list_folder_folders" | "list_my_folders" => "列出文件夹",
            "get_folder_by_id" => "读取文件夹",
            "list_calendar_events" => "查询课程日历",
            "list_discussion_topics" => "列出讨论主题",
            "get_full_discussion" => "读取讨论和回复",
            "get_my_single_submission" => "读取我的提交",
            "list_course_assignment_submissions" => "列出作业提交",
            "get_single_course_assignment_submission" => "读取学生提交",
            "list_user_submissions" => "汇总学生提交",
            "list_course_users" | "list_course_students" => "读取课程成员",
            "get_colors" => "读取课程配色",
            "list_course_images" => "列出课程图片",
            "list_external_module_items" => "读取课程外链",
            _ => "查询 Canvas",
        };
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            detail: None,
            name: name.to_owned(),
            label,
            status: ToolStatus::Running,
            input,
            duration_ms: None,
            result_count: None,
            failure: None,
            references: Vec::new(),
            started: Instant::now(),
        }
    }

    pub(crate) fn finish(mut self, output: Option<&str>, failure: Option<&'static str>) -> Self {
        self.duration_ms = Some(self.started.elapsed().as_millis() as u64);
        self.failure = failure;
        self.status = if failure.is_some() {
            ToolStatus::Failed
        } else {
            ToolStatus::Completed
        };
        self.result_count = output
            .filter(|text| text.trim_start().starts_with('['))
            .and_then(|text| serde_json::from_str::<Vec<serde::de::IgnoredAny>>(text).ok())
            .map(|items| items.len());
        self
    }
}
