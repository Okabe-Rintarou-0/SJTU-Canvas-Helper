use super::{failure, App, RecordingRequest, SelectedSubtitles};
use crate::{
    app::ppt::{ocr_words, slide_seconds},
    error::Result,
    model::{CanvasVideo, CanvasVideoPPT, CanvasVideoSubTitle, VideoSource},
};
use serde::Serialize;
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

    async fn agent_recording_request(
        &self,
        scope: VideoCourseScope,
        key: &str,
    ) -> Result<RecordingRequest> {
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
            let cues = selected
                .lines
                .iter()
                .filter(|cue| subtitle_in_window(cue, window.as_ref()))
                .map(|cue| {
                    (
                        json!({"start_ms": cue.bg, "end_ms": cue.ed, "text": cue.res}),
                        cue.res.chars().count(),
                    )
                });
            let (cues, next_offset) = material_page(cues, offset, 120);
            return Ok(json!({
                "recording_key": key, "title": request.title, "source": subtitle_source(&selected),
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
        let pages =
            recording_ocr(&slides, window.as_ref()).map(|(seconds, text, keywords_only)| {
                let size = text.chars().count();
                (
                    json!({
                        "time_seconds": seconds, "text": text, "keywords_only": keywords_only,
                    }),
                    size,
                )
            });
        let (pages, next_offset) = material_page(pages, offset, 30);
        Ok(
            json!({"recording_key": key, "title": request.title, "slides": pages, "next_offset": next_offset}),
        )
    }

    pub(crate) async fn agent_recording_timeline(
        &self,
        scope: VideoCourseScope,
        key: &str,
        offset: usize,
        window: Option<RangeInclusive<u64>>,
    ) -> Result<Value> {
        let request = self.agent_recording_request(scope, key).await?;
        let (subtitles, slides) = tokio::join!(
            self.recording_subtitle(&request, true),
            self.recording_slides_raw(&request),
        );
        if let (Err(subtitles), Err(slides)) = (&subtitles, &slides) {
            return Err(failure(format!(
                "字幕读取失败：{subtitles}；课件读取失败：{slides}"
            )));
        }
        let mut warnings = Vec::new();
        let subtitles = match subtitles {
            Ok(subtitles) => {
                warnings.extend(subtitles.warnings.iter().cloned());
                Some(subtitles)
            }
            Err(error) => {
                warnings.push(format!("字幕读取失败：{error}"));
                None
            }
        };
        let slides = match slides {
            Ok(slides) => slides,
            Err(error) => {
                warnings.push(format!("课件读取失败：{error}"));
                Vec::new()
            }
        };
        let subtitle_source = subtitles
            .as_ref()
            .filter(|item| !item.lines.is_empty())
            .map(subtitle_source);
        let cues = subtitles
            .as_ref()
            .map_or(&[][..], |item| item.summary.as_slice());
        let (entries, next_offset) = timeline_page(cues, &slides, window.as_ref(), offset);
        Ok(json!({
            "recording_key": key, "title": request.title, "subtitle_source": subtitle_source,
            "entries": entries, "next_offset": next_offset, "warnings": warnings,
        }))
    }
}

fn subtitle_source(selected: &SelectedSubtitles) -> &'static str {
    if selected.canvas_optimized {
        "canvas_ai_plus"
    } else if selected.proofread {
        "local_proofread"
    } else {
        "canvas"
    }
}

fn subtitle_in_window(cue: &CanvasVideoSubTitle, window: Option<&RangeInclusive<u64>>) -> bool {
    window.is_none_or(|range| cue.ed >= *range.start() && cue.bg <= *range.end())
}

fn recording_ocr<'a>(
    slides: &'a [CanvasVideoPPT],
    window: Option<&'a RangeInclusive<u64>>,
) -> impl Iterator<Item = (Option<u64>, String, bool)> + 'a {
    let slides = slides
        .iter()
        .map(|slide| (slide, slide_seconds(&slide.create_sec)));
    let preceding = window.and_then(|range| {
        slides
            .clone()
            .filter_map(|(_, seconds)| seconds)
            .filter(|seconds| seconds * 1000 < *range.start())
            .max()
    });
    slides.filter_map(move |(slide, seconds)| {
        if window.is_some_and(|range| {
            !seconds.is_some_and(|time| Some(time) == preceding || range.contains(&(time * 1000)))
        }) {
            return None;
        }
        let full_text = slide.ocr_text.trim();
        let keywords_only = full_text.is_empty();
        let text = if keywords_only {
            ocr_words(slide).join(" · ")
        } else {
            full_text.to_owned()
        };
        (!text.is_empty()).then_some((seconds, text, keywords_only))
    })
}

#[derive(Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum TimelineEntry<'a> {
    Subtitle {
        time_ms: u64,
        end_ms: u64,
        text: &'a str,
    },
    Ocr {
        time_ms: Option<u64>,
        text: String,
        keywords_only: bool,
    },
}

fn timeline_page<'a>(
    subtitles: &'a [CanvasVideoSubTitle],
    slides: &[CanvasVideoPPT],
    window: Option<&RangeInclusive<u64>>,
    offset: usize,
) -> (Vec<TimelineEntry<'a>>, Option<usize>) {
    let cues = subtitles
        .iter()
        .filter(|cue| subtitle_in_window(cue, window))
        .map(|cue| TimelineEntry::Subtitle {
            time_ms: cue.bg,
            end_ms: cue.ed,
            text: &cue.res,
        });
    let slides =
        recording_ocr(slides, window).map(|(seconds, text, keywords_only)| TimelineEntry::Ocr {
            time_ms: seconds.map(|seconds| seconds * 1000),
            text,
            keywords_only,
        });
    let mut entries: Vec<_> = cues.chain(slides).collect();
    entries.sort_by_key(|entry| match entry {
        TimelineEntry::Subtitle { time_ms, .. } => (*time_ms, true),
        TimelineEntry::Ocr { time_ms, .. } => (time_ms.unwrap_or(u64::MAX), false),
    });
    entries.dedup_by(|entry, prior| {
        matches!(
            entry,
            TimelineEntry::Ocr {
                time_ms: Some(_),
                ..
            }
        ) && entry == prior
    });
    material_page(
        entries.into_iter().map(|entry| {
            let text = match &entry {
                TimelineEntry::Subtitle { text, .. } => *text,
                TimelineEntry::Ocr { text, .. } => text.as_str(),
            };
            let size = text.chars().count();
            (entry, size)
        }),
        offset,
        120,
    )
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_pages_keep_overlapping_cues_and_the_preceding_slide_in_order() {
        let subtitle = |bg, ed, text: &str| CanvasVideoSubTitle {
            bg,
            ed,
            res: text.into(),
            ..Default::default()
        };
        let slide = |seconds: &str, text: &str| CanvasVideoPPT {
            create_sec: seconds.into(),
            ocr_text: text.into(),
            ..Default::default()
        };
        let subtitles = [subtitle(2_000, 2_500, "文"), subtitle(1_250, 1_750, "甲")];
        let full_page = "乙".repeat(PAGE_TEXT_CHARS);
        let slides = [
            slide("2", &full_page),
            slide("0", "旧"),
            slide("1", "前"),
            slide("2", &full_page),
            slide("unknown", "未知"),
        ];
        let window = 1_500..=2_000;
        let (first, next) = timeline_page(&subtitles, &slides, Some(&window), 0);
        assert_eq!(next, Some(2));
        assert_eq!(
            json!(first),
            json!([
                {"kind":"ocr", "time_ms":1_000, "text":"前", "keywords_only":false},
                {"kind":"subtitle", "time_ms":1_250, "end_ms":1_750, "text":"甲"},
            ])
        );
        let (second, next) = timeline_page(&subtitles, &slides, Some(&window), next.unwrap());
        assert_eq!(json!(second)[0]["time_ms"], 2_000);
        assert_eq!(next, Some(3));
        let (third, next) = timeline_page(&subtitles, &slides, Some(&window), next.unwrap());
        assert_eq!(json!(third)[0]["kind"], "subtitle");
        assert_eq!(next, None);
        let (last, next) = timeline_page(&subtitles, &slides, None, 4);
        assert_eq!(json!(last)[1]["time_ms"], Value::Null);
        assert_eq!(json!(last)[1]["text"], "未知");
        assert_eq!(next, None);
    }
}
