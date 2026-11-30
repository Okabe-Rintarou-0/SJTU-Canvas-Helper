use super::{failure, App, RecordingRequest};
use crate::{
    app::ppt::{ocr_words, slide_seconds},
    error::Result,
    model::{CanvasVideo, VideoSource},
};
use serde_json::{json, Value};
use std::ops::RangeInclusive;

#[derive(Clone, Copy)]
pub(crate) enum VideoCourseScope {
    Canvas(i64),
    VideoSpace(i64),
}

impl App {
    async fn legacy_agent_recordings(&self, course_id: i64) -> Result<Vec<CanvasVideo>> {
        let course = self
            .list_courses()
            .await?
            .into_iter()
            .find(|course| course.id == course_id)
            .ok_or_else(|| failure("当前账号的课程列表中没有这门课"))?;
        let teachers = course
            .teachers
            .into_iter()
            .map(|teacher| teacher.display_name)
            .collect::<Vec<_>>();
        self.get_legacy_videos(course_id, &course.name, &course.term.name, &teachers)
            .await
    }

    async fn video_space_agent_recordings(
        &self,
        teaching_class_id: i64,
    ) -> Result<Vec<CanvasVideo>> {
        if !self
            .list_video_space_courses()
            .await?
            .iter()
            .any(|course| course.id == teaching_class_id)
        {
            return Err(failure("当前账号的视频空间课程列表中没有这个教学班"));
        }
        self.get_video_space_videos(teaching_class_id).await
    }

    pub(crate) async fn list_agent_recordings(&self, scope: VideoCourseScope) -> Result<Value> {
        let videos = match scope {
            VideoCourseScope::Canvas(course_id) => match self.get_canvas_videos(course_id).await {
                Ok(videos) if !videos.is_empty() => videos,
                modern => match self.legacy_agent_recordings(course_id).await {
                    Ok(videos) if !videos.is_empty() => videos,
                    legacy => match (modern, legacy) {
                        (Ok(videos), Ok(_)) => videos,
                        (Err(error), Ok(videos)) if no_live_teaching_class(&error.to_string()) => {
                            videos
                        }
                        (Err(error), Err(legacy)) => {
                            return Err(failure(format!(
                                "Canvas 录像：{error}；旧版录像：{legacy}"
                            )))
                        }
                        (Err(error), _) | (_, Err(error)) => return Err(error),
                    },
                },
            },
            VideoCourseScope::VideoSpace(id) => self.video_space_agent_recordings(id).await?,
        };
        Ok(json!(videos
            .iter()
            .map(|video| json!({
                "recording_key": recording_key(video),
                "title": video.video_name,
                "start_time": video.course_begin_time,
                "end_time": video.course_end_time,
                "week": video.week_number,
                "playable": video.playable,
                "materials_hint": video.ai_available,
            }))
            .collect::<Vec<_>>()))
    }

    pub(crate) async fn agent_recording(
        &self,
        scope: VideoCourseScope,
        key: &str,
    ) -> Result<CanvasVideo> {
        let source = key.split_once(':').map(|(source, _)| source);
        // Resolve against the caller's course catalog so tools never accept arbitrary media URLs.
        let videos = match (scope, source) {
            (VideoCourseScope::Canvas(id), Some("canvas")) => self.get_canvas_videos(id).await?,
            (VideoCourseScope::Canvas(id), Some("legacy")) => {
                self.legacy_agent_recordings(id).await?
            }
            (VideoCourseScope::VideoSpace(id), Some("videoSpace")) => {
                self.video_space_agent_recordings(id).await?
            }
            _ => {
                return Err(failure(
                    "录像标识与课程来源不匹配，请使用 list_course_videos 返回的标识",
                ))
            }
        };
        videos
            .into_iter()
            .find(|video| recording_key(video) == key)
            .ok_or_else(|| failure("当前课程没有这条录像，请重新列出课堂视频"))
    }

    async fn agent_recording_request(&self, scope: VideoCourseScope, key: &str) -> Result<RecordingRequest> {
        let video = self.agent_recording(scope, key).await?;
        Ok(RecordingRequest {
            key: key.into(),
            title: video.video_name.clone(),
            candidates: vec![video],
        })
    }

    pub(crate) async fn agent_recording_subtitles(
        &self,
        scope: VideoCourseScope,
        key: &str,
        offset: usize,
        request_transcription: bool,
        window: Option<RangeInclusive<u64>>,
    ) -> Result<Value> {
        let request = self.agent_recording_request(scope, key).await?;
        let selected = self.recording_subtitle(&request, true).await?;
        if !selected.lines.is_empty() {
            let source = if selected.canvas_optimized {
                "canvas_ai_plus"
            } else if selected.proofread {
                "local_proofread"
            } else {
                "canvas"
            };
            let cues = selected.lines.iter().filter(|cue| {
                window.as_ref().is_none_or(|range| cue.ed >= *range.start() && cue.bg <= *range.end())
            }).map(|cue| {
                (
                    json!({"start_ms": cue.bg, "end_ms": cue.ed, "text": cue.res}),
                    cue.res.chars().count(),
                )
            });
            let (cues, next_offset) = material_page(cues, offset, 120);
            return Ok(json!({
                "recording_key": key, "title": request.title, "source": source,
                "cues": cues, "next_offset": next_offset,
                "transcription_available": false, "warnings": selected.warnings,
            }));
        }

        let account = self.video_data_account().await?;
        let (transcript, warnings) = match self.saved_video_transcript(&account, &request).await? {
            Some(text) => (Some(text), Vec::new()),
            None if request_transcription => {
                let (text, warnings) = self
                    .recording_transcript(&request, &|status| tracing::debug!(%status))
                    .await?;
                (Some(text), warnings)
            }
            None => (None, Vec::new()),
        };
        if let Some(transcript) = transcript {
            let mut chars = transcript.chars().skip(offset);
            let text: String = chars.by_ref().take(PAGE_TEXT_CHARS).collect();
            let next_offset = chars.next().map(|_| offset + text.chars().count());
            return Ok(json!({
                "recording_key": key, "title": request.title, "source": "sjtu_transcription",
                "text": text, "next_offset": next_offset, "timed": false,
                "transcription_available": false, "warnings": warnings,
            }));
        }

        let unavailable = if !request.candidates.iter().any(|video| video.playable) {
            Some("这条录像目前不可播放")
        } else if self.config.read().await.ja_auth_cookie.trim().is_empty() {
            Some("请在应用设置中完成额外扫码登录后再使用校内转录")
        } else {
            None
        };
        Ok(json!({
            "recording_key": key, "title": request.title, "source": null,
            "cues": [], "transcription_available": unavailable.is_none(),
            "transcription_unavailable_reason": unavailable, "next_offset": null,
        }))
    }

    pub(crate) async fn agent_recording_ocr(
        &self,
        scope: VideoCourseScope,
        key: &str,
        offset: usize,
        window: Option<RangeInclusive<u64>>,
    ) -> Result<Value> {
        let request = self.agent_recording_request(scope, key).await?;
        let slides = self.recording_slides_raw(&request).await?;
        let slides = slides.iter().map(|slide| (slide, slide_seconds(&slide.create_sec)));
        let preceding = window.as_ref().and_then(|range| {
            slides.clone().filter_map(|(_, seconds)| seconds)
                .filter(|seconds| seconds.saturating_mul(1000) < *range.start()).max()
        });
        let pages = slides.filter_map(|(slide, seconds)| {
            if window.as_ref().is_some_and(|range| {
                !seconds.is_some_and(|time| Some(time) == preceding || range.contains(&time.saturating_mul(1000)))
            }) {
                return None;
            }
            let (text, keywords_only) = if slide.ocr_text.trim().is_empty() {
                (ocr_words(slide).join(" · "), true)
            } else {
                (slide.ocr_text.trim().to_owned(), false)
            };
            let size = text.chars().count();
            (size > 0).then(|| (json!({
                "time_seconds": seconds, "text": text, "keywords_only": keywords_only,
            }), size))
        });
        let (pages, next_offset) = material_page(pages, offset, 30);
        Ok(
            json!({"recording_key": key, "title": request.title, "slides": pages, "next_offset": next_offset}),
        )
    }
}

const PAGE_TEXT_CHARS: usize = 8_000;

fn material_page<T>(
    items: impl Iterator<Item = (T, usize)>,
    offset: usize,
    max_items: usize,
) -> (Vec<T>, Option<usize>) {
    let mut page = Vec::new();
    let mut chars = 0;
    for (item, size) in items.skip(offset) {
        if page.len() == max_items || (!page.is_empty() && chars + size > PAGE_TEXT_CHARS) {
            let next = offset + page.len();
            return (page, Some(next));
        }
        page.push(item);
        chars += size;
    }
    (page, None)
}

fn recording_key(video: &CanvasVideo) -> String {
    let source = match video.source {
        VideoSource::Canvas => "canvas",
        VideoSource::VideoSpace => "videoSpace",
        VideoSource::Legacy => "legacy",
    };
    format!("{source}:{}", video.video_id)
}

fn no_live_teaching_class(error: &str) -> bool {
    error.contains("当前课程暂未安排直录播") || error.contains("Teaching class id is missing")
}
