use super::{failure, App, RecordingRequest, SelectedSubtitles};
use crate::{
    app::ppt::{ocr_words, slide_seconds},
    error::Result,
    model::{CanvasVideo, CanvasVideoPPT, CanvasVideoSubTitle, VideoSource},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, ops::RangeInclusive, time::Duration};
use tokio::{sync::{Mutex, watch}, task::JoinHandle};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum VideoCourseScope {
    Canvas(i64),
    VideoSpace(i64),
}

enum TranscriptionState {
    Running(String),
    Completed(String, Vec<String>),
    Failed(String),
}

struct TranscriptionJob {
    title: String,
    state: watch::Receiver<TranscriptionState>,
    cancellation: CancellationToken,
    task: JoinHandle<()>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AuthorizationState {
    Pending,
    Granted,
    Declined,
    Cancelled,
    Interrupted,
}

impl AuthorizationState {
    fn label(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Granted => "granted",
            Self::Declined => "declined",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
        }
    }
}

/// Keeps an authorization outcome even if the originating MCP request is dropped.
pub(crate) struct TranscriptionAuthorization(watch::Sender<AuthorizationState>);

impl TranscriptionAuthorization {
    pub(crate) fn resolve(&self, action: &str) {
        let status = match action {
            "accept" => AuthorizationState::Granted,
            "decline" => AuthorizationState::Declined,
            "cancel" => AuthorizationState::Cancelled,
            _ => AuthorizationState::Interrupted,
        };
        self.0.send_replace(status);
    }
}

impl Drop for TranscriptionAuthorization {
    fn drop(&mut self) {
        let pending = *self.0.borrow() == AuthorizationState::Pending;
        if pending {
            self.0.send_replace(AuthorizationState::Interrupted);
        }
    }
}

/// Owned by the app; authorized jobs survive the requesting Agent turn.
#[derive(Default)]
pub(in crate::app) struct AgentTranscriptions {
    jobs: Mutex<HashMap<(VideoCourseScope, String), TranscriptionJob>>,
    authorizations: Mutex<HashMap<(VideoCourseScope, String), watch::Receiver<AuthorizationState>>>,
}

impl AgentTranscriptions {
    pub(in crate::app) async fn cancel_all(&self) {
        self.authorizations.lock().await.clear();
        let jobs = std::mem::take(&mut *self.jobs.lock().await);
        for job in jobs.values() {
            job.cancellation.cancel();
        }
        for (_, job) in jobs {
            let _ = job.task.await;
        }
    }

    async fn begin_authorization(&self, scope: VideoCourseScope, key: &str) -> Option<TranscriptionAuthorization> {
        let job_key = (scope, key.to_owned());
        let mut jobs = self.jobs.lock().await;
        if let Some(job) = jobs.get(&job_key) {
            match &*job.state.borrow() {
                TranscriptionState::Failed(_) => {},
                TranscriptionState::Running(_) if job.state.has_changed().is_err() => {},
                _ => return None,
            }
        }
        let mut authorizations = self.authorizations.lock().await;
        if authorizations.get(&job_key).is_some_and(|state| {
            matches!(*state.borrow(), AuthorizationState::Pending | AuthorizationState::Granted) && state.has_changed().is_ok()
        }) {
            return None;
        }
        jobs.remove(&job_key);
        let (sender, receiver) = watch::channel(AuthorizationState::Pending);
        authorizations.insert(job_key, receiver);
        Some(TranscriptionAuthorization(sender))
    }

    async fn authorization_status(&self, scope: VideoCourseScope, key: &str) -> Option<(AuthorizationState, bool)> {
        self.authorizations.lock().await.get(&(scope, key.to_owned())).map(|state| {
            let status = *state.borrow();
            let active = matches!(status, AuthorizationState::Pending | AuthorizationState::Granted) && state.has_changed().is_ok();
            (status, active)
        })
    }

    async fn status(&self, scope: VideoCourseScope, key: &str, offset: usize, wait: bool) -> Option<Value> {
        let (title, mut state) = {
            let jobs = self.jobs.lock().await;
            let job = jobs.get(&(scope, key.to_owned()))?;
            (job.title.clone(), job.state.clone())
        };
        if wait && matches!(*state.borrow(), TranscriptionState::Running(_)) {
            // Long-poll within ordinary MCP request deadlines, without repeated video queries.
            let _ = tokio::time::timeout(Duration::from_secs(15), state.wait_for(|state| !matches!(state, TranscriptionState::Running(_)))).await;
        }
        let status = state.borrow();
        if matches!(*status, TranscriptionState::Running(_)) && state.has_changed().is_err() {
            return Some(transcription_result(key, &title, offset, &TranscriptionState::Failed("转录任务已中断".into())));
        }
        Some(transcription_result(key, &title, offset, &status))
    }
}

fn transcript_page(key: &str, title: &str, offset: usize, transcript: &str, warnings: &[String]) -> Value {
    let mut chars = transcript.chars().skip(offset);
    let text: String = chars.by_ref().take(PAGE_TEXT_CHARS).collect();
    let next_offset = chars.next().map(|_| offset + text.chars().count());
    json!({
        "recording_key": key, "title": title, "source": "sjtu_transcription",
        "text": text, "next_offset": next_offset, "timed": false,
        "transcription_available": false, "transcription_status": "completed", "warnings": warnings,
    })
}

fn transcription_result(key: &str, title: &str, offset: usize, status: &TranscriptionState) -> Value {
    match status {
        TranscriptionState::Completed(text, warnings) => transcript_page(key, title, offset, text, warnings),
        TranscriptionState::Running(progress) => json!({
            "recording_key": key, "title": title, "source": null, "cues": [], "next_offset": null,
            "transcription_status": "running", "transcription_progress": progress, "transcription_available": false,
        }),
        TranscriptionState::Failed(error) => json!({
            "recording_key": key, "title": title, "source": null, "cues": [], "next_offset": null,
            "transcription_status": "failed", "transcription_error": error, "transcription_available": true,
        }),
    }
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
        // Each timestamp refers to one item of the same course catalog. This
        // in-memory cache is cleared on account change. Playback URLs are
        // still requested separately, and a miss always checks the live list.
        let course = match scope {
            VideoCourseScope::Canvas(id) => format!("canvas:{id}"),
            VideoCourseScope::VideoSpace(id) => format!("space:{id}"),
        };
        let cache_key = format!("agent-videos:{course}:{}", source.unwrap_or_default());
        if let Some(video) = self.cache.get_recent::<Vec<CanvasVideo>>(&cache_key, 120)?
            .and_then(|items| items.into_iter().find(|video| recording_key(video) == key))
        {
            return Ok(video);
        }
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
        self.cache.set_recent(&cache_key, &videos)?;
        videos
            .into_iter()
            .find(|video| recording_key(video) == key)
            .ok_or_else(|| failure("当前课程没有这条录像，请重新列出课堂视频"))
    }

    pub(super) async fn agent_recording_request(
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
        wait_for_transcription: bool,
        window: Option<RangeInclusive<u64>>,
    ) -> Result<Value> {
        if let Some(status) = self.agent_transcriptions.status(scope, key, offset, wait_for_transcription).await {
            return Ok(status);
        }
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
        if let Some(transcript) = self.saved_video_transcript(&account, &request).await? {
            return Ok(transcript_page(key, &request.title, offset, &transcript, &[]));
        }

        let unavailable = if !request.candidates.iter().any(|video| video.playable) {
            Some("这条录像目前不可播放")
        } else if self.config.read().await.ja_auth_cookie.trim().is_empty() {
            Some("请在应用设置中完成额外扫码登录后再使用校内转录")
        } else {
            None
        };
        let authorization = self.agent_transcriptions.authorization_status(scope, key).await;
        let authorization_message = match authorization.map(|(state, _)| state) {
            Some(AuthorizationState::Interrupted) => Some("The authorization request ended before completing approval. No transcription task was started by that request."),
            _ => None,
        };
        Ok(json!({
            "recording_key": key, "title": request.title, "source": null,
            "cues": [], "transcription_available": unavailable.is_none() && !authorization.is_some_and(|(_, active)| active),
            "transcription_status": "not_started", "authorization_status": authorization.map(|(state, _)| state.label()),
            "authorization_message": authorization_message,
            "transcription_unavailable_reason": unavailable, "next_offset": null,
        }))
    }

    /// Call under the account read guard after validating the recording and before requesting approval.
    pub(crate) async fn begin_transcription_authorization(&self, scope: VideoCourseScope, key: &str) -> Option<TranscriptionAuthorization> {
        self.agent_transcriptions.begin_authorization(scope, key).await
    }

    /// Call only after approval, while holding ACCOUNT_CHANGE's read guard.
    pub(crate) async fn start_agent_transcription(&'static self, scope: VideoCourseScope, key: &str, offset: usize) -> Result<Value> {
        let request = self.agent_recording_request(scope, key).await?;
        let mut jobs = self.agent_transcriptions.jobs.lock().await;
        let job_key = (scope, key.to_owned());
        if let Some(job) = jobs.get(&job_key) {
            let status = job.state.borrow();
            match &*status {
                TranscriptionState::Failed(_) => {},
                TranscriptionState::Running(_) if job.state.has_changed().is_err() => {},
                _ => return Ok(transcription_result(key, &job.title, offset, &status)),
            }
        }
        let title = request.title.clone();
        let initial = TranscriptionState::Running("等待转录".into());
        let result = transcription_result(key, &title, offset, &initial);
        let (sender, state) = watch::channel(initial);
        let completed_key = job_key.clone();
        let cancellation = CancellationToken::new();
        let task_cancellation = cancellation.clone();
        let task = tokio::spawn(async move {
            // A single approval can enqueue a whole class. Bound simultaneous audio
            // extraction and uploads, including across concurrent Agent turns.
            static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let _permit = tokio::select! {
                biased;
                _ = task_cancellation.cancelled() => return,
                permit = SLOTS.acquire() => permit.expect("static transcription semaphore never closes"),
            };
            sender.send_replace(TranscriptionState::Running("正在准备转录".into()));
            let result = self.recording_transcript(&request, &task_cancellation, &|progress| {
                sender.send_replace(TranscriptionState::Running(progress));
            }).await;
            let persisted = result.as_ref().is_ok_and(|(_, warnings)| warnings.is_empty());
            sender.send_replace(match result {
                Ok((text, warnings)) => TranscriptionState::Completed(text, warnings),
                Err(error) => TranscriptionState::Failed(error.to_string()),
            });
            if persisted {
                // Future reads use the saved transcript and retain the normal subtitle priority.
                self.agent_transcriptions.jobs.lock().await.remove(&completed_key);
            }
        });
        jobs.insert(job_key, TranscriptionJob { title, state, cancellation, task });
        Ok(result)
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

pub(super) fn recording_ocr<'a>(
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

    #[tokio::test]
    async fn authorization_outcome_survives_a_dropped_tool_request_and_distinguishes_user_cancellation() {
        let jobs = AgentTranscriptions::default();
        let scope = VideoCourseScope::Canvas(1);
        let key = "example";
        let status = || async { jobs.authorization_status(scope, key).await.map(|(state, active)| (state.label(), active)) };

        let request = jobs.begin_authorization(scope, key).await.unwrap();
        assert_eq!(status().await, Some(("pending", true)));
        assert!(jobs.begin_authorization(scope, key).await.is_none());
        drop(request);
        assert_eq!(status().await, Some(("interrupted", false)));

        let retry = jobs.begin_authorization(scope, key).await.unwrap();
        retry.resolve("cancel");
        drop(retry);
        assert_eq!(status().await, Some(("cancelled", false)));

        let retry = jobs.begin_authorization(scope, key).await.unwrap();
        retry.resolve("accept");
        assert_eq!(status().await, Some(("granted", true)));
        assert!(jobs.begin_authorization(scope, key).await.is_none());
        drop(retry);
        assert_eq!(status().await, Some(("granted", false)));
        jobs.cancel_all().await;
        assert_eq!(status().await, None);
    }

    #[tokio::test]
    async fn background_transcription_reports_progress_and_completion_for_the_requested_recording() {
        let jobs = AgentTranscriptions::default();
        let scope = VideoCourseScope::Canvas(1);
        let (sender, state) = watch::channel(TranscriptionState::Running("正在转录".into()));
        let cancellation = CancellationToken::new();
        let task_cancellation = cancellation.clone();
        let task = tokio::spawn(async move { task_cancellation.cancelled().await });
        jobs.jobs.lock().await.insert((scope, "recording".into()), TranscriptionJob {
            title: "示例录像".into(), state, cancellation, task,
        });
        let started = jobs.status(scope, "recording", 0, false).await.unwrap();
        assert_eq!(started["transcription_status"], "running");
        assert_eq!(started["transcription_progress"], "正在转录");
        assert_eq!(started["transcription_available"], false);
        assert!(jobs.status(VideoCourseScope::Canvas(2), "recording", 0, false).await.is_none());
        let (completed, _) = tokio::join!(jobs.status(scope, "recording", 1, true), async {
            sender.send_replace(TranscriptionState::Completed("甲乙丙".into(), Vec::new()));
        });
        let completed = completed.unwrap();
        assert_eq!(completed["source"], "sjtu_transcription");
        assert_eq!(completed["text"], "乙丙");
        assert_eq!(completed["timed"], false);
        jobs.cancel_all().await;
        assert!(jobs.status(scope, "recording", 0, false).await.is_none());
    }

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
