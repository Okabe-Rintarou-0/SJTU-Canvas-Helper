use super::{video_sync::{asset_fingerprint, requires_audio, AssetKind, StagingDirectory, VideoAsset}, App};
use crate::{
    client::video::VideoChapterSegment,
    error::{unless_cancelled, AppError, Result},
    model::{CanvasVideo, CanvasVideoPPT, VideoInfo, VideoSource},
};
use tokio_util::sync::CancellationToken;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

mod agent;
pub(crate) mod revision;
mod lecture;
pub(crate) use agent::VideoCourseScope;
pub(super) use agent::AgentTranscriptions;

fn preferred_subtitles(
    sub: crate::model::CanvasVideoSubTitleResponseBody,
    prefer_before: bool,
) -> Vec<crate::model::CanvasVideoSubTitle> {
    let (preferred, fallback) = if prefer_before {
        (sub.before_assembly_list, sub.after_assembly_list)
    } else {
        (sub.after_assembly_list, sub.before_assembly_list)
    };
    let usable =
        |line: &crate::model::CanvasVideoSubTitle| !line.res.trim().is_empty() && line.ed > line.bg;
    let lines: Vec<_> = preferred.into_iter().filter(usable).collect();
    if lines.is_empty() {
        fallback.into_iter().filter(usable).collect()
    } else {
        lines
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransferPhase {
    Download,
    Teacher,
    Screen,
    Upload,
}

#[derive(Clone, Serialize)]
pub struct ExportProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fraction: Option<f64>,
    pub processed: u64,
    pub total: u64,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<TransferPhase>,
}

type Reporter = Arc<dyn Fn(ExportProgress) + Send + Sync>;

// Nest phases without losing the original byte counts used by the transfer estimator.
fn segment(report: &Reporter, index: usize, count: usize) -> Reporter {
    let report = report.clone();
    Arc::new(move |mut p| {
        let ratio = p.fraction.unwrap_or_else(|| if p.total > 0 { p.processed as f64 / p.total as f64 } else { 0.0 });
        p.fraction = Some((index as f64 + ratio.clamp(0.0, 1.0)) / count.max(1) as f64);
        report(p);
    })
}

fn media_progress(report: &Reporter, stage: &str, processed: u64, total: u64) {
    let stage = if total == 0 && processed > 0 {
        format!("{stage} · 已处理 {} 秒", processed / 1_000_000)
    } else { stage.into() };
    report(ExportProgress { fraction: None, processed, total, stage, transfer: None });
}

#[derive(Clone, Deserialize)]
pub struct RecordingRequest {
    pub key: String,
    pub title: String,
    pub candidates: Vec<CanvasVideo>,
}

const SUBTITLE_EMPTY: &str = "暂无可用字幕（交大平台可能尚未生成字幕）";

impl RecordingRequest {
    pub(super) fn asset_unavailable(&self, kind: AssetKind) -> Option<&'static str> {
        if self.candidates.is_empty() {
            return Some("该录像来源不提供此资料");
        }
        if matches!(kind, AssetKind::Video | AssetKind::Composite) {
            return (!self.candidates.iter().any(|candidate| candidate.playable))
                .then_some("该小节暂无可播放回放");
        }
        let mut modern = self.candidates.iter().filter(|candidate| candidate.source != VideoSource::Legacy).peekable();
        if modern.peek().is_none() {
            return Some("旧版课堂视频来源不提供 PPT 或字幕");
        }
        match kind {
            AssetKind::Ppt => modern.all(|candidate| candidate.ppt_available == Some(false))
                .then_some(super::ppt::PPT_PENDING),
            AssetKind::Subtitle => modern.all(|candidate| candidate.subtitle_available == Some(false))
                .then_some("字幕暂未生成，请稍后刷新录像列表"),
            AssetKind::Video | AssetKind::Composite => unreachable!(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMaterial {
    key: String,
    title: String,
    text: String,
    warnings: Vec<String>,
    srt: String,
    subtitle_available: bool,
    summary_subtitle_available: bool,
    ocr_available: bool,
    transcript_available: bool,
    proofread_available: bool,
    subtitle_source: Option<&'static str>,
}

#[derive(Serialize)]
pub struct ProofreadVideoResult {
    material: VideoMaterial,
    report: crate::client::subtitle_proofread::ProofreadResult,
    track: VideoSubtitleTrack,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSubtitleTrack {
    source: &'static str,
    srt: String,
    full_srt: String,
    chatter_count: usize,
    #[serde(flatten)]
    edges: SubtitleEdges,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct SubtitleEdges {
    #[serde(skip_serializing_if = "Option::is_none")]
    content_start_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_end_ms: Option<u64>,
    has_leading_excluded: bool,
    has_trailing_excluded: bool,
}

impl SubtitleEdges {
    fn from_lines(
        lines: &[crate::model::CanvasVideoSubTitle],
        excluded: &[crate::client::subtitle_proofread::SummaryExclusion],
    ) -> Self {
        use crate::client::subtitle_proofread::valid_edge_exclusions;
        if excluded.is_empty() || !valid_edge_exclusions(lines.len(), excluded) {
            return Self::default();
        }
        let ids: std::collections::HashSet<_> = excluded.iter().map(|item| item.id).collect();
        let kept = |(id, line): &(usize, &crate::model::CanvasVideoSubTitle)| {
            !ids.contains(id) && !line.res.trim().is_empty()
        };
        let Some((first, first_line)) = lines.iter().enumerate().find(kept) else {
            return Self::default();
        };
        let Some((last, last_line)) = lines.iter().enumerate().rfind(kept) else {
            return Self::default();
        };
        let has_leading_excluded = ids.iter().any(|id| *id < first);
        let has_trailing_excluded = ids.iter().any(|id| *id > last);
        Self {
            content_start_ms: has_leading_excluded.then_some(first_line.bg),
            content_end_ms: has_trailing_excluded.then_some(last_line.ed),
            has_leading_excluded,
            has_trailing_excluded,
        }
    }
}

#[cfg(test)]
mod subtitle_edge_tests {
    use super::*;
    use crate::{
        client::subtitle_proofread::{ExclusionReason, SummaryExclusion},
        model::CanvasVideoSubTitle,
    };

    #[test]
    fn reports_only_valid_excluded_edges_with_spoken_content() {
        let lines: Vec<_> = (0..5)
            .map(|id| CanvasVideoSubTitle {
                bg: id * 10_000,
                ed: id * 10_000 + 5000,
                res: if id == 1 { " " } else { "字幕" }.into(),
                ..Default::default()
            })
            .collect();
        for (ids, start, end) in [
            (&[0][..], Some(20_000), None),
            (&[4][..], None, Some(35_000)),
            (&[0, 4][..], Some(20_000), Some(35_000)),
            (&[][..], None, None),
            (&[2][..], None, None),
        ] {
            let excluded: Vec<_> = ids.iter().map(|&id| SummaryExclusion { id, reason: ExclusionReason::Chatter }).collect();
            let edges = SubtitleEdges::from_lines(&lines, &excluded);
            assert_eq!(edges.content_start_ms, start);
            assert_eq!(edges.content_end_ms, end);
            assert_eq!(edges.has_leading_excluded, start.is_some());
            assert_eq!(edges.has_trailing_excluded, end.is_some());
        }
    }
}

#[derive(Serialize)]
pub struct VideoSubtitleVersions {
    pub(super) tracks: Vec<VideoSubtitleTrack>,
    warnings: Vec<String>,
}

struct SelectedSubtitles {
    lines: Vec<crate::model::CanvasVideoSubTitle>,
    summary: Vec<crate::model::CanvasVideoSubTitle>,
    display: Vec<crate::model::CanvasVideoSubTitle>,
    warnings: Vec<String>,
    proofread: bool,
    canvas_optimized: bool,
}

impl SelectedSubtitles {
    fn refined(
        report: crate::client::subtitle_proofread::ProofreadResult,
        warnings: Vec<String>,
    ) -> Self {
        Self {
            display: crate::client::subtitle_proofread::playback_subtitles(&report, false),
            summary: crate::client::subtitle_proofread::summary_subtitles(
                &report.lines,
                &report.exclude_from_summary,
            ),
            lines: report.lines,
            warnings,
            proofread: true,
            canvas_optimized: false,
        }
    }
}

#[derive(Serialize)]
pub struct ExportResult {
    pub paths: Vec<String>,
    pub warnings: Vec<String>,
    pub notes: Vec<String>,
    #[serde(skip)]
    pub(super) synced: Vec<ExportedAsset>,
}

pub(super) struct ExportedAsset {
    key: String,
    asset: VideoAsset,
    pub(super) path: PathBuf,
    pub(super) needs_audio: bool,
    pub(super) subtitle_embed: SubtitleEmbedMode,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SubtitleEmbedMode {
    #[default]
    None,
    Soft,
    Hard,
}

impl SubtitleEmbedMode {
    pub(super) fn fingerprint_suffix(self) -> &'static str {
        match self {
            Self::None => "",
            Self::Soft => ":soft",
            Self::Hard => ":hard",
        }
    }
}

#[derive(Default)]
pub struct VideoExportTracks {
    pub numbers: Option<Vec<usize>>,
    pub composition: Option<crate::model::VideoComposition>,
    pub dub_silent_tracks: bool,
    pub subtitle_embed: SubtitleEmbedMode,
}

pub(super) struct ExportDestination<'a> {
    pub directory: String,
    pub tracks: VideoExportTracks,
    pub register: bool,
    pub cache: Option<&'a mut RecordingExportCache>,
}

#[derive(Default)]
pub(super) struct RecordingExportCache {
    // Keep clean frames alive through encoding, upload and removal of per-output staging files.
    inputs: [Option<(PathBuf, Option<StagingDirectory>)>; 2],
    pub(super) teacher_audio: TeacherAudio,
    subtitle: tokio::sync::OnceCell<Option<String>>,
}

#[derive(Default)]
pub(super) struct TeacherAudio {
    path: Option<PathBuf>,
    staging: Option<StagingDirectory>,
}

impl TeacherAudio {
    pub(super) fn remember(&mut self, path: PathBuf, staging: Option<StagingDirectory>) {
        self.path = Some(path);
        self.staging = staging;
    }

    async fn resolve(
        &mut self,
        app: &App,
        recording: (&str, &RecordingRequest),
        track: &crate::model::VideoPlayInfo,
        progress: &Arc<dyn Fn(ExportProgress) + Send + Sync>,
        cancel: &CancellationToken,
    ) -> Result<PathBuf> {
        if let Some(path) = self.path.as_ref().filter(|path| path.is_file()) {
            return Ok(path.clone());
        }
        if let Some(path) = unless_cancelled(cancel, app.local_teacher_video(recording.0, recording.1)).await? {
            self.remember(path.clone(), None);
            return Ok(path);
        }
        let staging = StagingDirectory::new(&std::env::temp_dir())?;
        let path = staging.0.join("teacher.mp4");
        app.client.download_video_stream(track, &path, |p| {
            progress(ExportProgress { fraction: None, processed: p.processed, total: p.total, stage: "正在下载教师机位音源".into(), transfer: Some(TransferPhase::Teacher) });
        }, cancel).await?;
        self.remember(path.clone(), Some(staging));
        Ok(path)
    }
}

fn failure(message: impl Into<String>) -> AppError {
    AppError::VideoDownloadError(message.into())
}
fn safe_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(100)
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    // Prefix also protects Windows device names such as CON and AUX.
    format!("课堂_{}", if clean.is_empty() { "资料" } else { clean })
}
fn reserve_output(directory: &str, name: &str, extension: &str) -> Result<PathBuf> {
    let dir = Path::new(directory);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(failure("请选择有效的绝对目录"));
    }
    for index in 0..10_000 {
        let suffix = if index == 0 {
            String::new()
        } else {
            format!(" ({index})")
        };
        let path = dir.join(format!("{}{suffix}.{extension}", safe_name(name)));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(failure("同名文件过多"))
}

pub fn create_export_directory(directory: &str, course: &str) -> Result<String> {
    let root = Path::new(directory);
    if !root.is_absolute() || !root.is_dir() {
        return Err(failure("请选择有效目录"));
    }
    let path = root.join(safe_name(course));
    fs::create_dir_all(&path)?;
    Ok(path.to_string_lossy().into_owned())
}

impl App {
    pub async fn get_video_chapters(&self, request: RecordingRequest) -> Vec<VideoChapterSegment> {
        for id in recording_material_ids(&request) {
            if let Ok(chapters) = self.client.get_video_text_summary(id).await {
                if !chapters.is_empty() {
                    return chapters;
                }
            }
        }
        Vec::new()
    }

    pub async fn get_video_subtitle_versions(
        &self,
        request: RecordingRequest,
    ) -> Result<VideoSubtitleVersions> {
        use crate::client::subtitle_proofread::{display_subtitles, playback_subtitles};
        let account = self.video_data_account().await?;
        let mut errors = Vec::new();
        let mut warnings = Vec::new();
        for id in recording_material_ids(&request) {
            let (subtitles, optimized) = match self.client.get_subtitle_with_source(id).await {
                Ok(value) => value,
                Err(error) => {
                    errors.push(error.to_string());
                    continue;
                }
            };
            let selected = preferred_subtitles(subtitles.clone(), true);
            let original = if optimized {
                match self.client.get_original_subtitle(id).await {
                    Ok(original) => preferred_subtitles(original, true),
                    Err(error) => {
                        warnings.push(format!("原始字幕读取失败：{error}"));
                        Vec::new()
                    }
                }
            } else {
                selected.clone()
            };
            let mut tracks = Vec::new();
            if optimized && !selected.is_empty() {
                let srt = self.client.convert_to_srt(&selected)?;
                tracks.push(VideoSubtitleTrack {
                    source: "canvasAi",
                    full_srt: srt.clone(),
                    srt,
                    chatter_count: 0,
                    edges: SubtitleEdges::default(),
                });
            }
            if !original.is_empty() {
                let report = match self
                    .saved_video_proofread(&account, &request.key, &original)
                    .await
                {
                    Ok(Some(report)) => Some(report),
                    Ok(None) => self.client.cached_proofread_subtitles(&request.key, &original).await,
                    Err(error) => {
                        warnings.push(format!("本地精校读取失败：{error}"));
                        None
                    }
                };
                if let Some(report) = report {
                    tracks.push(VideoSubtitleTrack {
                        source: "local",
                        srt: self
                            .client
                            .convert_to_srt(&playback_subtitles(&report, false))?,
                        full_srt: self
                            .client
                            .convert_to_srt(&display_subtitles(&report.lines, &report.join_next))?,
                        chatter_count: report.exclude_from_summary.len(),
                        edges: SubtitleEdges::from_lines(&report.lines, &report.exclude_from_summary),
                    });
                }
                let srt = self.client.convert_to_srt(&original)?;
                tracks.push(VideoSubtitleTrack {
                    source: "canvas",
                    full_srt: srt.clone(),
                    srt,
                    chatter_count: 0,
                    edges: SubtitleEdges::default(),
                });
            }
            if !tracks.is_empty() {
                return Ok(VideoSubtitleVersions { tracks, warnings });
            }
        }
        if !errors.is_empty() {
            return Err(failure(errors.join("；")));
        }
        Ok(VideoSubtitleVersions {
            tracks: Vec::new(),
            warnings,
        })
    }

    async fn recording_play_info(
        &self,
        request: &RecordingRequest,
        required_tracks: usize,
    ) -> Result<VideoInfo> {
        let mut fallback = None;
        let mut errors = Vec::new();
        for candidate in &request.candidates {
            match self
                .get_video_play_info(candidate.source, &candidate.video_id)
                .await
            {
                Ok(info) if info.video_play_response_vo_list.len() >= required_tracks => return Ok(info),
                Ok(info) if !info.video_play_response_vo_list.is_empty() && fallback.is_none() => fallback = Some(info),
                Ok(_) => {},
                Err(e) => errors.push(e.to_string()),
            }
        }
        match fallback {
            Some(info) => Ok(info),
            None if errors.is_empty() => Err(AppError::VideoAssetUnavailable("暂无可下载机位".into())),
            None => Err(failure(errors.join("；"))),
        }
    }

    async fn recording_subtitle(
        &self,
        request: &RecordingRequest,
        prefer_before: bool,
    ) -> Result<SelectedSubtitles> {
        self.recording_subtitle_version(request, prefer_before, true)
            .await
    }

    async fn subtitle_for_embedding(
        &self,
        request: &RecordingRequest,
        cancel: &CancellationToken,
    ) -> Result<Option<String>> {
        unless_cancelled(cancel, async {
            Ok(self.recording_subtitle(request, true).await.ok()
                .and_then(|selected| self.client.convert_to_srt(&selected.display).ok())
                .filter(|srt| !srt.trim().is_empty()))
        }).await
    }

    async fn recording_subtitle_version(
        &self,
        request: &RecordingRequest,
        prefer_before: bool,
        use_local: bool,
    ) -> Result<SelectedSubtitles> {
        if request.candidates.is_empty() {
            return Err(failure("该录像来源不提供此资料"));
        }
        let account = self.video_data_account().await?;
        let mut errors = Vec::new();
        for id in recording_material_ids(request) {
            match self.client.get_subtitle_with_source(id).await {
                Ok((sub, canvas_optimized)) => {
                    let mut warnings = Vec::new();
                    if use_local && !canvas_optimized {
                        let fine = preferred_subtitles(sub.clone(), true);
                        match self
                            .saved_video_proofread(&account, &request.key, &fine)
                            .await
                        {
                            Ok(Some(report)) => {
                                return Ok(SelectedSubtitles::refined(report, warnings))
                            }
                            Ok(None) => {
                                if let Some(report) =
                                    self.client.cached_proofread_subtitles(&request.key, &fine).await
                                {
                                    warnings.push("精校成果目前仅保留在内存，本地尚未保存".into());
                                    return Ok(SelectedSubtitles::refined(report, warnings));
                                }
                            }
                            Err(error) => warnings
                                .push(format!("本地精校读取失败：{error}；继续使用Canvas字幕")),
                        }
                    }
                    let lines = preferred_subtitles(sub, prefer_before);
                    if !lines.is_empty() {
                        return Ok(SelectedSubtitles {
                            display: lines.clone(),
                            summary: lines.clone(),
                            lines,
                            warnings,
                            proofread: false,
                            canvas_optimized,
                        });
                    }
                }
                Err(e) => errors.push(e.to_string()),
            }
        }
        if !errors.is_empty() {
            return Err(failure(format!("字幕读取失败：{}", errors.join("；"))));
        }
        Ok(SelectedSubtitles {
            lines: vec![],
            summary: vec![],
            display: vec![],
            warnings: vec![],
            proofread: false,
            canvas_optimized: false,
        })
    }

    pub(super) async fn recording_slides_raw(
        &self,
        request: &RecordingRequest,
    ) -> Result<Vec<CanvasVideoPPT>> {
        if request.candidates.is_empty() {
            return Err(failure("该录像来源不提供此资料"));
        }
        let mut errors = Vec::new();
        for id in recording_material_ids(request) {
            match self.client.get_ppt(id).await {
                Ok(slides) if !slides.is_empty() => return Ok(slides),
                Ok(_) => {}
                Err(e) => errors.push(e.to_string()),
            }
        }
        if !errors.is_empty() {
            return Err(failure(format!("课件读取失败：{}", errors.join("；"))));
        }
        Ok(Vec::new())
    }

    pub async fn get_video_subtitle_srt(&self, request: RecordingRequest) -> Result<String> {
        if let Some(reason) = request.asset_unavailable(AssetKind::Subtitle) {
            return Err(AppError::VideoAssetUnavailable(reason.into()));
        }
        let subtitles = self.recording_subtitle(&request, true).await?;
        if subtitles.display.is_empty() {
            return Err(AppError::VideoAssetUnavailable(SUBTITLE_EMPTY.into()));
        }
        self.client.convert_to_srt(&subtitles.display)
    }

    async fn recording_transcript(
        &self,
        request: &RecordingRequest,
        cancellation: &CancellationToken,
        on_status: &(dyn Fn(String) + Send + Sync),
    ) -> Result<(String, Vec<String>)> {
        let account = self.video_data_account().await?;
        if let Some(text) = self.saved_video_transcript(&account, request).await? {
            on_status("已读取本地保存的音视频转录".into());
            return Ok((text, Vec::new()));
        }
        let transcribe = async {
            // Camera angles share the same audio. Resolve only until one usable
            // angle is found, then extract it once; do not retry entire other angles.
            let mut audio_url = None;
            let mut errors = Vec::new();
            for candidate in &request.candidates {
                match self.get_video_play_info(candidate.source, &candidate.video_id).await {
                    Ok(info) => {
                        audio_url = first_audio_url(&info);
                        if audio_url.is_some() {
                            break;
                        }
                    }
                    Err(error) => errors.push(error.to_string()),
                }
            }
            let audio_url = audio_url.ok_or_else(|| {
                failure(if errors.is_empty() {
                    "播放信息未返回可用媒体地址，请刷新录像后重试".into()
                } else {
                    format!("读取录像播放信息失败：{}", errors.join("；"))
                })
            })?;
            self.client.transcribe_recording_audio(&request.key, &audio_url, on_status).await
        };
        let text = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(failure("转录任务已取消")),
            result = transcribe => result?,
        };
        // Complete any started disk write before a caller can clear data or change accounts.
        let warnings = self
            .save_video_transcript(&account, request, text.clone())
            .await
            .err()
            .map(|error| format!("转录已完成，但本地保存失败：{error}"));
        Ok((text, warnings.into_iter().collect()))
    }

    fn proofread_track(
        &self,
        report: &crate::client::subtitle_proofread::ProofreadResult,
    ) -> Result<VideoSubtitleTrack> {
        Ok(VideoSubtitleTrack {
            source: "local",
            srt: self.client.convert_to_srt(
                &crate::client::subtitle_proofread::playback_subtitles(report, false),
            )?,
            full_srt: self.client.convert_to_srt(
                &crate::client::subtitle_proofread::display_subtitles(
                    &report.lines,
                    &report.join_next,
                ),
            )?,
            chatter_count: report.exclude_from_summary.len(),
            edges: SubtitleEdges::from_lines(&report.lines, &report.exclude_from_summary),
        })
    }

    pub async fn proofread_video_subtitles(
        &'static self,
        request: RecordingRequest,
        course_id: Option<i64>,
        refresh: bool,
        instructions: &str,
        events: tauri::ipc::Channel<crate::external_agent::Event>,
    ) -> Result<ProofreadVideoResult> {
        let on_status = |text| { let _ = events.send(crate::external_agent::Event::Status { text }); };
        if instructions.chars().count() > 500 {
            return Err(failure("精校要求请控制在 500 字内"));
        }
        let refresh = refresh || !instructions.is_empty();
        let generation = self.client.subtitle_proofread_generation().await;
        let account = self.video_data_account().await?;
        on_status("正在读取 Canvas 优先版本字幕".into());
        let selected = self
            .recording_subtitle_version(&request, true, false)
            .await?;
        if selected.canvas_optimized {
            return Err(failure("已采用 Canvas AI+ 字幕，无需再次精校"));
        }
        let lines = selected.lines;
        if lines.is_empty() {
            return Err(failure("暂无可精校的字幕"));
        }
        let options = crate::model::VideoProofreadOptions::from(&*self.config.read().await);
        let snapshot = self.client.llm_snapshot().await?;
        let context = crate::client::subtitle_proofread::ProofreadContext {
            snapshot: Some(&snapshot),
            recording: &request.key,
            instructions,
            course_id,
            refresh,
            tools: Some(lecture::tools(self, &request, course_id, events.clone())),
        };
        let identity = context.identity(&snapshot, &options);
        let saved = self
            .saved_video_proofread(&account, &request.key, &lines)
            .await?;
        let (report, from_disk) = if let Some(report) = saved.filter(|r| !refresh && r.config_hash == identity)
        {
            (report, true)
        } else {
            let course = match course_id {
                Some(id) => tokio::time::timeout(std::time::Duration::from_secs(4), self.list_courses())
                    .await.ok().and_then(Result::ok).unwrap_or_default()
                    .into_iter().find(|c| c.id == id).map(|c| c.name).unwrap_or_default(),
                None => String::new(),
            };
            let date = request.candidates.first().map(|v| v.course_begin_time.as_str()).unwrap_or_default();
            let title = format!("{course} · {date} · {}", request.title);
            (
                self.client
                    .proofread_subtitles(&title, &lines, &on_status, generation, &options, context)
                    .await?,
                false,
            )
        };
        let mut warnings = Vec::new();
        if !from_disk {
            if self.client.subtitle_proofread_generation().await != generation || self.video_data_account().await? != account {
                return Err(failure("账号或缓存已切换，已丢弃本次精校结果"));
            }
            if let Err(error) = self
                .save_video_proofread(&account, &request.key, lines, &report)
                .await
            {
                warnings.push(format!("精校已完成，但本地保存失败：{error}"));
            }
        }
        let summary = crate::client::subtitle_proofread::summary_subtitles(
            &report.lines,
            &report.exclude_from_summary,
        );
        let (timeline, _, _) = super::ppt::material_timeline(&request.key, &summary, &[]);
        let track = self.proofread_track(&report)?;
        let material = VideoMaterial {
            key: request.key,
            title: request.title.clone(),
            text: format!("## {}\n{timeline}", request.title),
            warnings,
            srt: track.srt.clone(),
            subtitle_available: true,
            summary_subtitle_available: !summary.is_empty(),
            ocr_available: false,
            transcript_available: false,
            proofread_available: true,
            subtitle_source: Some("local"),
        };
        Ok(ProofreadVideoResult {
            material,
            report,
            track,
        })
    }

    pub async fn reset_video_subtitle_proofread(
        &self,
        request: RecordingRequest,
    ) -> Result<VideoMaterial> {
        let account = self.video_data_account().await?;
        let selected = self
            .recording_subtitle_version(&request, true, false)
            .await?;
        let canvas_optimized = selected.canvas_optimized;
        let lines = selected.lines;
        self.remove_video_proofread(&account, &request.key, &lines)
            .await?;
        let (timeline, _, _) = super::ppt::material_timeline(&request.key, &lines, &[]);
        Ok(VideoMaterial {
            key: request.key,
            title: request.title.clone(),
            text: format!("## {}\n{timeline}", request.title),
            warnings: vec![],
            srt: self.client.convert_to_srt(&lines)?,
            subtitle_available: true,
            summary_subtitle_available: !lines.is_empty(),
            ocr_available: false,
            transcript_available: false,
            proofread_available: false,
            subtitle_source: Some(if canvas_optimized {
                "canvasAi"
            } else {
                "canvas"
            }),
        })
    }

    pub async fn export_video_materials(
        &self,
        requests: Vec<RecordingRequest>,
        kind: String,
        directory: String,
        name: String,
        tracks: VideoExportTracks,
        progress: Arc<dyn Fn(ExportProgress) + Send + Sync>,
    ) -> Result<ExportResult> {
        let cancel = CancellationToken::new();
        if kind != "video" || tracks.composition.is_none() || requests.len() != 1 {
            return self.write_video_exports(requests, kind, name, ExportDestination {
                directory, tracks, register: true, cache: None,
            }, progress, &cancel).await;
        }
        let mut cache = RecordingExportCache::default();
        let composite = VideoExportTracks {
            composition: tracks.composition, subtitle_embed: tracks.subtitle_embed, ..Default::default()
        };
        let originals = self.write_video_exports(requests.clone(), kind, name.clone(), ExportDestination {
            directory: directory.clone(), tracks, register: true, cache: Some(&mut cache),
        }, segment(&progress, 0, 2), &cancel).await;
        let merged = self.write_video_exports(requests, "composite".into(), name, ExportDestination {
            directory, tracks: composite, register: true, cache: Some(&mut cache),
        }, segment(&progress, 1, 2), &cancel).await;
        match (originals, merged) {
            (Ok(mut result), Ok(other)) => {
                result.paths.extend(other.paths);
                result.warnings.extend(other.warnings);
                result.notes.extend(other.notes);
                result.notes.dedup();
                Ok(result)
            }
            (Ok(mut result), Err(error)) | (Err(error), Ok(mut result)) => {
                result.warnings.push(error.to_string());
                Ok(result)
            }
            (Err(first), Err(second)) => Err(failure(format!("{first}；{second}"))),
        }
    }

    pub(super) async fn write_video_exports(
        &self,
        requests: Vec<RecordingRequest>,
        kind: String,
        name: String,
        destination: ExportDestination<'_>,
        progress: Arc<dyn Fn(ExportProgress) + Send + Sync>,
        cancel: &CancellationToken,
    ) -> Result<ExportResult> {
        let ExportDestination { directory, tracks: VideoExportTracks { numbers: track_numbers, dub_silent_tracks, subtitle_embed, composition }, register, mut cache } = destination;
        let account = unless_cancelled(cancel, self.video_data_account()).await?;
        let output = if register {
            Some(self.download_output_for(&account, Path::new(&Self::config_dir()?))?)
        } else {
            None
        };
        let mut result = ExportResult {
            paths: vec![],
            warnings: vec![],
            notes: vec![],
            synced: vec![],
        };
        // Errors are logged when serialized; keep recording titles in user-facing exports only.
        let mut error_warnings = Vec::new();
        match kind.as_str() {
            "ppt" => {
                let mut slides = Vec::new();
                let enabled = self.config.read().await.experimental_ppt_cleanup;
                for (request_index, request) in requests.iter().enumerate() {
                    let prepared = unless_cancelled(cancel, async {
                        // The listing can predate slice generation. Explicit downloads check the actual list.
                        if !register || recording_material_ids(request).is_empty() {
                            if let Some(reason) = request.asset_unavailable(AssetKind::Ppt) {
                                return Err(AppError::VideoAssetUnavailable(reason.into()));
                            }
                        }
                        super::ppt::prepare_ppt_export(self.recording_slides_raw(request).await?, enabled)
                    }).await;
                    match prepared {
                        Ok((mut next, notes)) => {
                            result.notes.extend(
                                notes
                                    .into_iter()
                                    .map(|note| format!("{}：{note}", request.title)),
                            );
                            slides.append(&mut next);
                        }
                        Err(error @ AppError::VideoSyncCancelled) => return Err(error),
                        Err(error @ AppError::VideoAssetUnavailable(_)) if !register => return Err(error),
                        Err(e) => {
                            error_warnings.push(format!("第 {} 小节：{e}", request_index + 1));
                            result.warnings.push(format!("{}：{e}", request.title));
                        }
                    }
                }
                if !slides.is_empty() {
                    let suffix = if result.warnings.is_empty() {
                        ""
                    } else {
                        "（部分资料）"
                    };
                    let path = reserve_output(&directory, &format!("{name}{suffix}"), "pdf")?;
                    let report = progress.clone();
                    if let Err(e) = unless_cancelled(cancel, self
                        .client
                        .clone()
                        .download_ppt_pdf(&slides, &path.to_string_lossy(), move |p| {
                            report(ExportProgress {
                                fraction: None,
                                processed: p.processed + 1,
                                total: p.total,
                                stage: if p.processed + 1 >= p.total {
                                    "正在合并 PDF".into()
                                } else {
                                    "正在下载 PPT 切片".into()
                                },
                                transfer: None,
                            })
                        }))
                        .await
                    {
                        let _ = fs::remove_file(&path);
                        return Err(e);
                    }
                    result.paths.push(path.to_string_lossy().into_owned());
                    if let [request] = requests.as_slice() {
                        result.synced.push(ExportedAsset { key: request.key.clone(), asset: VideoAsset { kind: AssetKind::Ppt, track: 0 }, path, needs_audio: false, subtitle_embed: SubtitleEmbedMode::None });
                    }
                }
            }
            "subtitle" | "reading" | "subtitleWithTranscript" => {
                // One pass for an opted-in download. TXT-only transcripts never enter the SRT sync index.
                let fallback = kind == "subtitleWithTranscript" && register;
                let mut reading = String::new();
                let mut timed = false;
                for (request_index, request) in requests.iter().enumerate() {
                    let selected = unless_cancelled(cancel, async {
                        if !fallback || recording_material_ids(request).is_empty() {
                            if let Some(reason) = request.asset_unavailable(AssetKind::Subtitle) {
                                return Err(AppError::VideoAssetUnavailable(reason.into()));
                            }
                        }
                        let selected = self.recording_subtitle(request, true).await?;
                        if selected.lines.is_empty() {
                            return Err(AppError::VideoAssetUnavailable(SUBTITLE_EMPTY.into()));
                        }
                        Ok(selected)
                    }).await;
                    match selected {
                        Ok(selected) => {
                            result.warnings.extend(selected.warnings);
                            if kind == "subtitle" || fallback {
                                let path = reserve_output(&directory, &request.title, "srt")?;
                                fs::write(&path, self.client.convert_to_srt(&selected.display)?)?;
                                result.paths.push(path.to_string_lossy().into_owned());
                                result.synced.push(ExportedAsset { key: request.key.clone(), asset: VideoAsset { kind: AssetKind::Subtitle, track: 0 }, path, needs_audio: false, subtitle_embed: SubtitleEmbedMode::None });
                            }
                            if kind == "reading" || fallback {
                                timed = true;
                                reading.push_str(&format!("\n## {}\n", request.title));
                                for line in selected.lines {
                                    reading.push_str(&format!(
                                        "[{}] {}\n",
                                        crate::utils::time::format_time(line.bg),
                                        line.res
                                    ));
                                }
                            }
                        }
                        Err(AppError::VideoAssetUnavailable(_)) if fallback => {
                            if account != self.video_data_account().await? {
                                return Err(failure("账号已变更，转录已停止"));
                            }
                            let status = |stage| progress(ExportProgress {
                                fraction: None,
                                processed: request_index as u64, total: requests.len() as u64,
                                stage, transfer: None,
                            });
                            match self.recording_transcript(request, cancel, &status).await {
                                Ok((text, notes)) if !text.trim().is_empty() => {
                                    reading.push_str(&format!("\n## {}（转录 · 无时间戳）\n{}\n", request.title, text.trim()));
                                    result.notes.extend(notes);
                                    result.notes.push(format!("{}：缺少字幕，已保存为无时间戳 TXT", request.title));
                                }
                                outcome => {
                                    let error = outcome.err().map(|e| e.to_string()).unwrap_or_else(|| "转录未返回文本".into());
                                    error_warnings.push(format!("第 {} 小节转录失败：{error}", request_index + 1));
                                    result.warnings.push(format!("{} 转录失败：{error}", request.title));
                                }
                            }
                        }
                        Err(error @ AppError::VideoSyncCancelled) => return Err(error),
                        Err(error @ AppError::VideoAssetUnavailable(_)) if !register => return Err(error),
                        Err(e) => {
                            error_warnings.push(format!("第 {} 小节：{e}", request_index + 1));
                            result.warnings.push(format!("{}：{e}", request.title));
                        }
                    }
                }
                if !reading.is_empty() {
                    let path = reserve_output(&directory, &name, "txt")?;
                    fs::write(
                        &path,
                        format!(
                            "{name}\n{}{}\n{reading}",
                            if timed { "时间为各小节内时间。\n" } else { "" },
                            result.warnings.join("\n")
                        ),
                    )?;
                    result.paths.push(path.to_string_lossy().into_owned());
                }
            }
            "composite" => {
                let layout = composition.unwrap_or_default();
                if !layout.valid() || requests.len() != 1 {
                    return Err(failure("请按小节合成，并检查画中画参数"));
                }
                let request = &requests[0];
                let staging = StagingDirectory::new(Path::new(&directory))?;
                let mut own_cache = RecordingExportCache::default();
                let cache = cache.unwrap_or(&mut own_cache);
                let mut inputs = cache.inputs.each_ref().map(|entry| {
                    entry.as_ref().filter(|(path, _)| path.is_file()).map(|(path, _)| path.clone())
                });
                if inputs.iter().any(Option::is_none) {
                    let local = unless_cancelled(cancel, self.local_video_inputs(&account, request, true)).await?;
                    for (input, file) in inputs.iter_mut().zip(local) {
                        if input.is_none() { *input = file.map(|(path, _)| path); }
                    }
                }
                let steps = 1 + inputs.iter().filter(|p| p.is_none()).count();
                let mut downloaded = 0;
                let info = if inputs.iter().any(Option::is_none) {
                    let info = unless_cancelled(cancel, self.recording_play_info(request, 2)).await?;
                    if info.video_play_response_vo_list.len() < 2 && inputs[1].is_none() {
                        return Err(AppError::VideoAssetUnavailable("该小节缺少屏幕机位，无法合成".into()));
                    }
                    Some(info)
                } else {
                    None
                };
                let mut paths = Vec::with_capacity(2);
                for (index, input) in inputs.into_iter().enumerate() {
                    if let Some(path) = input {
                        paths.push(path);
                        continue;
                    }
                    let track = info.as_ref().and_then(|v| v.video_play_response_vo_list.get(index))
                        .ok_or_else(|| AppError::VideoAssetUnavailable("该小节缺少合成所需机位".into()))?;
                    let path = staging.0.join(format!("input{index}.mp4"));
                    let report = segment(&progress, downloaded, steps);
                    downloaded += 1;
                    self.client.download_video_stream(track, &path, |p| {
                        report(ExportProgress {
                            fraction: None,
                            processed: p.processed, total: p.total,
                            transfer: Some(if index == 0 { TransferPhase::Download } else { TransferPhase::Screen }),
                            stage: format!("正在准备合成素材 · 机位 {}", index + 1),
                        });
                    }, cancel).await?;
                    paths.push(path);
                }
                let encoding = segment(&progress, downloaded, steps);
                let mode = if subtitle_embed == SubtitleEmbedMode::None {
                    SubtitleEmbedMode::None
                } else {
                    media_progress(&encoding, "正在读取字幕", 0, 0);
                    if let Some(srt) = cache.subtitle.get_or_try_init(|| self.subtitle_for_embedding(request, cancel)).await?.as_deref() {
                        tokio::fs::write(staging.0.join("sub.srt"), srt).await?;
                        subtitle_embed
                    } else {
                        result.notes.push(format!("{}：未找到可用字幕，合成视频未内嵌字幕", request.title));
                        SubtitleEmbedMode::None
                    }
                };
                let stage = if mode == SubtitleEmbedMode::Hard { "正在合成双机位并烧录字幕" } else { "正在合成双机位" };
                media_progress(&encoding, stage, 0, 0);
                let params = crate::model::VideoAggregateParams {
                    main_video_path: paths[0].to_string_lossy().into_owned(),
                    sub_video_path: paths[1].to_string_lossy().into_owned(),
                    output_dir: staging.0.to_string_lossy().into_owned(),
                    output_name: "composite.mp4".into(),
                    composition: layout,
                };
                Self::compose_recording(&params, mode, &|us, total| media_progress(&encoding, stage, us, total), cancel).await?;
                let title: String = request.title.chars().take(90).collect();
                let path = reserve_output(&directory, &format!("{title} 画中画"), "mp4")?;
                if let Err(error) = fs::rename(staging.0.join(params.output_name), &path) {
                    let _ = fs::remove_file(&path);
                    return Err(error.into());
                }
                result.paths.push(path.to_string_lossy().into_owned());
                result.synced.push(ExportedAsset {
                    key: request.key.clone(), asset: VideoAsset { kind: AssetKind::Composite, track: 0 },
                    path, needs_audio: false, subtitle_embed: mode,
                });
            }
            "video" => {
                let track_numbers = track_numbers.map(|mut numbers| {
                    numbers.sort_unstable();
                    numbers.dedup();
                    numbers
                });
                if track_numbers
                    .as_ref()
                    .is_some_and(|numbers| numbers.is_empty() || numbers[0] == 0)
                {
                    return Err(failure("请选择有效的视频机位"));
                }
                for (request_index, request) in requests.iter().enumerate() {
                    let mut batch_cache = RecordingExportCache::default();
                    let cache = cache.as_deref_mut().unwrap_or(&mut batch_cache);
                    let required_tracks = if register { 1 } else {
                        track_numbers.as_ref().and_then(|numbers| numbers.last()).copied().unwrap_or(1)
                    };
                    let local = unless_cancelled(cancel, self.local_video_inputs(&account, request, false)).await?;
                    let local_track = |number: usize| local.get(number - 1).and_then(Option::as_ref);
                    let all_local = track_numbers.as_ref().is_some_and(|numbers| numbers.iter().all(|&n| {
                        local_track(n).is_some_and(|(_, silent)| !dub_silent_tracks || !silent || local[0].is_some())
                    }));
                    let info = if all_local {
                        Ok(None)
                    } else if let Some(reason) = request.asset_unavailable(AssetKind::Video) {
                        Err(AppError::VideoAssetUnavailable(reason.into()))
                    } else {
                        unless_cancelled(cancel, self.recording_play_info(request, required_tracks)).await.map(Some)
                    };
                    let info = match info {
                        Ok(info) => info,
                        Err(error @ AppError::VideoSyncCancelled) => return Err(error),
                        Err(error) if !register => return Err(error),
                        Err(error) => {
                            error_warnings.push(format!("第 {} 小节：{error}", request_index + 1));
                            result.warnings.push(format!("{}：{error}", request.title));
                            continue;
                        }
                    };
                    let tracks = info.as_ref().map(|v| v.video_play_response_vo_list.as_slice()).unwrap_or_default();
                    let default_numbers;
                    let numbers = if let Some(numbers) = &track_numbers {
                        numbers
                    } else {
                        default_numbers = (1..=tracks.len()).collect();
                        &default_numbers
                    };
                    let track_count = numbers
                        .iter()
                        .filter(|&&number| number <= tracks.len() || local_track(number).is_some())
                        .count();
                    let subtitle = if track_count > 0 && subtitle_embed != SubtitleEmbedMode::None {
                        progress(ExportProgress { fraction: None, processed: 0, total: 0, stage: "正在读取字幕".into(), transfer: None });
                        cache.subtitle.get_or_try_init(|| self.subtitle_for_embedding(request, cancel)).await?.as_deref()
                    } else {
                        None
                    };
                    let embedded_mode = if subtitle.is_some() { subtitle_embed } else { SubtitleEmbedMode::None };
                    let mut missing_subtitle = subtitle_embed != SubtitleEmbedMode::None && subtitle.is_none();
                    for (position, &number) in numbers.iter().enumerate() {
                        let track = tracks.get(number - 1);
                        let saved = local_track(number);
                        if track.is_none() && saved.is_none() {
                            if !register {
                                return Err(AppError::VideoAssetUnavailable("该小节缺少所选机位".into()));
                            }
                            error_warnings
                                .push(format!("第 {} 小节 机位{number}：不可用", request_index + 1));
                            result
                                .warnings
                                .push(format!("{} 机位{number}：不可用", request.title));
                            continue;
                        };
                        let stage = if track_numbers.is_some() && numbers.as_slice() != [1] {
                            format!("正在下载机位 {number}（{}/{track_count}）", position + 1)
                        } else {
                            format!("正在下载机位 {number}/{track_count}")
                        };
                        let path = reserve_output(
                            &directory,
                            &format!("{} 机位{number}", request.title),
                            "mp4",
                        )?;
                        let needs_audio = number > 1 && saved.map_or_else(|| track.is_some_and(requires_audio), |(_, silent)| *silent);
                        let dubbing = dub_silent_tracks && needs_audio;
                        let steps = 1 + usize::from(dubbing) + usize::from(dubbing || subtitle.is_some());
                        let track_progress = segment(&progress, position, track_count);
                        let report = segment(&track_progress, 0, steps);
                        let notify = |p: crate::model::ProgressPayload| {
                            report(ExportProgress {
                                fraction: None,
                                processed: p.processed,
                                total: p.total,
                                stage: stage.clone(),
                                transfer: Some(TransferPhase::Download),
                            });
                        };
                        let download = async {
                            if let Some((source, _)) = saved {
                                media_progress(&report, &format!("正在复用本地机位 {number}"), 0, 0);
                                tokio::fs::copy(source, &path).await?;
                            } else if let Some(track) = track {
                                self.client.download_video_stream(track, &path, notify, cancel).await?;
                            }
                            if composition.is_some() && number <= 2 {
                                cache.inputs[number - 1] = Some(if let Some((source, _)) = saved {
                                    (source.clone(), None)
                                } else if register && embedded_mode == SubtitleEmbedMode::None && !dubbing {
                                    (path.clone(), None)
                                } else {
                                    let parent = if register { PathBuf::from(&directory) } else { std::env::temp_dir() };
                                    let staging = StagingDirectory::new(&parent)?;
                                    let raw = staging.0.join("source.mp4");
                                    if tokio::fs::hard_link(&path, &raw).await.is_err() {
                                        tokio::fs::copy(&path, &raw).await?;
                                    }
                                    (raw, Some(staging))
                                });
                            }
                            let teacher = if !dubbing {
                                None
                            } else if let Some((path, _)) = cache.inputs[0].as_ref() {
                                Some(path.clone())
                            } else if let Some((path, _)) = &local[0] {
                                Some(path.clone())
                            } else if let Some(teacher) = tracks.first().filter(|teacher| !teacher.rtmp_url_hdv.trim().is_empty()) {
                                let fresh = cache.teacher_audio.path.is_none();
                                let teacher = cache.teacher_audio.resolve(self, (&account, request), teacher, &segment(&track_progress, 1, steps), cancel).await?;
                                if composition.is_some() && fresh && cache.teacher_audio.staging.is_some() {
                                    cache.inputs[0] = Some((teacher.clone(), None));
                                }
                                Some(teacher)
                            } else {
                                None
                            };
                            if teacher.is_some() || subtitle.is_some() {
                                let stage = if subtitle.is_some() { "正在内嵌字幕" } else { "正在补入教师音轨" };
                                let encoding = segment(&track_progress, steps - 1, steps);
                                media_progress(&encoding, stage, 0, 0);
                                Self::process_video_with_ffmpeg(&path, teacher.as_deref(), subtitle, embedded_mode,
                                    &|us, total| media_progress(&encoding, stage, us, total), cancel).await?;
                            }
                            if dub_silent_tracks && number == 1 && register {
                                cache.teacher_audio.remember(path.clone(), None);
                            }
                            Ok(needs_audio && teacher.is_none())
                        }.await;
                        match download {
                            Ok(needs_audio) => {
                                if missing_subtitle {
                                    result.notes.push(format!("{}：未找到可用字幕，已导出原视频", request.title));
                                    missing_subtitle = false;
                                }
                                result.paths.push(path.to_string_lossy().into_owned());
                                result.synced.push(ExportedAsset { key: request.key.clone(), asset: VideoAsset::video(number), path, needs_audio, subtitle_embed: embedded_mode });
                            }
                            Err(e) => {
                                let _ = fs::remove_file(&path);
                                if matches!(e, AppError::VideoSyncCancelled) || !register {
                                    return Err(e);
                                }
                                error_warnings.push(format!(
                                    "第 {} 小节 机位{number}：{e}",
                                    request_index + 1
                                ));
                                result.warnings.push(format!(
                                    "{} 机位{number}：{e}",
                                    request.title
                                ));
                            }
                        }
                    }
                }
            }
            _ => return Err(failure("未知资料类型")),
        }
        if result.paths.is_empty() {
            return Err(failure(if error_warnings.is_empty() { "暂无可导出的资料".into() } else { error_warnings.join("；") }));
        }
        if let Some(output) = output {
            for path in &result.paths { output.register(Path::new(path)).await?; }
            for entry in &result.synced {
                if let Some(request) = requests.iter().find(|request| request.key == entry.key) {
                    if let Err(error) = self.record_local_video(&account, &entry.key, &asset_fingerprint(request, entry.subtitle_embed, entry.asset, composition), entry.asset, &entry.path, entry.needs_audio).await {
                        result.warnings.push(format!("{}：无法登记本地同步状态：{error}", request.title));
                    }
                }
            }
        }
        Ok(result)
    }
}

fn first_audio_url(info: &VideoInfo) -> Option<String> {
    info.video_play_response_vo_list
        .iter()
        .map(|track| track.rtmp_url_hdv.trim())
        .find(|url| !url.is_empty())
        .map(str::to_owned)
}

// Transcript/PPT APIs use the recording id from the modern list. Their
// availability does not depend on the VOD playback-details endpoint.
fn recording_material_ids(request: &RecordingRequest) -> Vec<i64> {
    let mut ids = Vec::new();
    for candidate in &request.candidates {
        if candidate.source == VideoSource::Legacy {
            continue;
        }
        if let Ok(id) = candidate.video_id.parse::<i64>() {
            if id > 0 && !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    ids
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::basic::ffmpeg_command;

    const SUBTITLE: &str = "1\n00:00:00,000 --> 00:00:00,800\n字幕测试 Subtitle\n\n";

    async fn make_mp4(source: &str, codec: [&str; 2], output: &Path) {
        assert!(ffmpeg_command().unwrap()
            .args(["-v", "error", "-f", "lavfi", "-i", source])
            .args(codec).arg(output).status().await.unwrap().success());
    }

    async fn video_stream(path: &Path) -> Vec<u8> {
        let output = ffmpeg_command().unwrap()
            .args(["-v", "error", "-i"]).arg(path)
            .args(["-map", "0:v:0", "-c", "copy", "-f", "md5", "-"])
            .output().await.unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        output.stdout
    }

    async fn assert_soft_subtitles(path: &Path) {
        let extracted = ffmpeg_command().unwrap()
            .args(["-v", "error", "-i"]).arg(path)
            .args(["-map", "0:s:0", "-f", "srt", "-"]).output().await.unwrap();
        assert!(extracted.status.success(), "{}", String::from_utf8_lossy(&extracted.stderr));
        assert!(String::from_utf8(extracted.stdout).unwrap().contains("字幕测试 Subtitle"));
    }

    #[tokio::test]
    async fn ffmpeg_dubbing_replaces_only_a_successfully_muxed_track() {
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let screen = directory.0.join("screen.mp4");
        let teacher = directory.0.join("teacher.mp4");
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(matches!(App::process_video_with_ffmpeg(&screen, Some(&teacher), None, SubtitleEmbedMode::None, &|_, _| {}, &cancel).await, Err(AppError::VideoSyncCancelled)));
        if !App::is_ffmpeg_installed() {
            return;
        }
        make_mp4("color=c=black:s=32x32:d=1", ["-c:v", "mpeg4"], &screen).await;
        make_mp4("sine=frequency=440:duration=1", ["-c:a", "aac"], &teacher).await;
        let original = fs::read(&screen).unwrap();
        let cancel = CancellationToken::new();
        assert!(App::process_video_with_ffmpeg(&screen, Some(&screen), None, SubtitleEmbedMode::None, &|_, _| {}, &cancel).await.is_err());
        assert_eq!(fs::read(&screen).unwrap(), original);
        App::process_video_with_ffmpeg(&screen, Some(&teacher), None, SubtitleEmbedMode::None, &|_, _| {}, &cancel).await.unwrap();
        assert!(ffmpeg_command().unwrap()
            .args(["-v", "error", "-i"]).arg(&screen)
            .args(["-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-f", "null", "-"])
            .status().await.unwrap().success());
        assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 2);
    }

    #[tokio::test]
    async fn ffmpeg_muxes_soft_subtitles_with_and_without_teacher_audio() {
        if !App::is_ffmpeg_installed() {
            return;
        }
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let teacher = directory.0.join("教师声音.mp4");
        make_mp4("sine=frequency=440:duration=1", ["-c:a", "aac"], &teacher).await;
        for dub in [false, true] {
            let video = directory.0.join(format!("屏幕 {dub}.mp4"));
            make_mp4("color=c=black:s=160x96:d=1", ["-c:v", "mpeg4"], &video).await;
            let encoded_video = video_stream(&video).await;
            App::process_video_with_ffmpeg(&video, dub.then_some(teacher.as_path()), Some(SUBTITLE), SubtitleEmbedMode::Soft, &|_, _| {}, &CancellationToken::new())
                .await.unwrap();
            assert_soft_subtitles(&video).await;
            if dub {
                assert!(ffmpeg_command().unwrap()
                    .args(["-v", "error", "-i"]).arg(&video)
                    .args(["-map", "0:a:0", "-c", "copy", "-f", "null", "-"])
                    .status().await.unwrap().success());
            } else {
                assert_eq!(video_stream(&video).await, encoded_video);
            }
        }
    }

    #[tokio::test]
    async fn ffmpeg_burns_subtitles_from_a_unicode_staging_path() {
        if !App::is_ffmpeg_installed() {
            return;
        }
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let input_dir = directory.0.join("课堂 01's 视频");
        fs::create_dir(&input_dir).unwrap();
        let video = input_dir.join("屏幕.mp4");
        make_mp4("color=c=black:s=160x96:d=1", ["-c:v", "mpeg4"], &video).await;
        let filters = ffmpeg_command().unwrap().arg("-filters").output().await.unwrap();
        let supports_burn_in = String::from_utf8_lossy(&filters.stdout).lines()
            .any(|line| line.split_whitespace().nth(1) == Some("subtitles"));
        let result = App::process_video_with_ffmpeg(&video, None, Some(SUBTITLE), SubtitleEmbedMode::Hard, &|_, _| {}, &CancellationToken::new()).await;
        if !supports_burn_in {
            assert!(result.unwrap_err().to_string().contains("请改用软字幕模式"));
            return;
        }
        result.unwrap();
        let frame = ffmpeg_command().unwrap()
            .args(["-v", "error", "-ss", "0.2", "-i"]).arg(&video)
            .args(["-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
            .output().await.unwrap();
        assert!(frame.status.success(), "{}", String::from_utf8_lossy(&frame.stderr));
        assert!(frame.stdout.iter().any(|pixel| *pixel > 100), "expected visible subtitle pixels");
    }

    #[tokio::test]
    async fn ffmpeg_composes_cached_inputs_offline_with_subtitles_and_media_progress() {
        if !App::is_ffmpeg_installed() { return; }
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let mut cache = RecordingExportCache::default();
        for (i, input) in cache.inputs.iter_mut().enumerate() {
            let path = directory.0.join(format!("机位 {i}.mp4"));
            make_mp4("color=c=black:s=320x180:d=1", ["-c:v", "mpeg4"], &path).await;
            *input = Some((path, None));
        }
        cache.subtitle.set(Some(SUBTITLE.into())).unwrap();
        let filters = ffmpeg_command().unwrap().arg("-filters").output().await.unwrap();
        let burn = String::from_utf8_lossy(&filters.stdout).lines()
            .any(|line| line.split_whitespace().nth(1) == Some("subtitles"));
        for mode in [SubtitleEmbedMode::Soft, SubtitleEmbedMode::Hard] {
            if mode == SubtitleEmbedMode::Hard && !burn { continue; }
            let events = Arc::new(std::sync::Mutex::new(Vec::new()));
            let report = events.clone();
            let result = offline_app().write_video_exports(
                vec![RecordingRequest { key: "offline".into(), title: "课堂".into(), candidates: vec![] }],
                "composite".into(), "test".into(),
                ExportDestination {
                    directory: directory.0.to_string_lossy().into_owned(),
                    tracks: VideoExportTracks { subtitle_embed: mode, ..Default::default() },
                    register: false, cache: Some(&mut cache),
                },
                Arc::new(move |p| report.lock().unwrap().push(p)),
                &CancellationToken::new(),
            ).await.unwrap();
            assert!(events.lock().unwrap().iter().any(|p| p.total > 0 && p.processed > 0 && p.transfer.is_none()));
            let path = &result.synced[0].path;
            assert_eq!(result.synced[0].subtitle_embed, mode);
            if mode == SubtitleEmbedMode::Soft {
                assert_soft_subtitles(path).await;
            } else {
                let frame = ffmpeg_command().unwrap().args(["-v", "error", "-i"]).arg(path)
                    .args(["-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
                    .output().await.unwrap();
                assert!(frame.status.success() && frame.stdout.iter().any(|pixel| *pixel > 100));
            }
        }
    }

    #[tokio::test]
    async fn missing_subtitle_leaves_video_unchanged() {
        if !App::is_ffmpeg_installed() {
            return;
        }
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let video = directory.0.join("video.mp4");
        make_mp4("color=c=black:s=32x32:d=1", ["-c:v", "mpeg4"], &video).await;
        let original = fs::read(&video).unwrap();
        let request = RecordingRequest {
            key: "legacy:1".into(),
            title: "课堂".into(),
            candidates: vec![CanvasVideo { source: VideoSource::Legacy, ..Default::default() }],
        };
        let cancel = CancellationToken::new();
        let subtitle = offline_app().subtitle_for_embedding(&request, &cancel).await.unwrap();
        assert!(subtitle.is_none());
        App::process_video_with_ffmpeg(&video, None, subtitle.as_deref(), SubtitleEmbedMode::Soft, &|_, _| {}, &cancel)
            .await.unwrap();
        assert_eq!(fs::read(&video).unwrap(), original);
    }

    #[test]
    fn material_ids_are_independent_of_playability_and_deduplicated_across_modern_sources() {
        let request = RecordingRequest {
            key: "recording".into(),
            title: "class".into(),
            candidates: vec![
                CanvasVideo {
                    source: VideoSource::Canvas,
                    video_id: "123".into(),
                    playable: false,
                    ..Default::default()
                },
                CanvasVideo {
                    source: VideoSource::VideoSpace,
                    video_id: "123".into(),
                    ..Default::default()
                },
                CanvasVideo {
                    source: VideoSource::Legacy,
                    video_id: "456".into(),
                    playable: true,
                    ..Default::default()
                },
                CanvasVideo {
                    source: VideoSource::Canvas,
                    video_id: "789".into(),
                    ..Default::default()
                },
            ],
        };
        assert_eq!(recording_material_ids(&request), vec![123, 789]);
    }

    #[tokio::test]
    async fn video_exports_validate_tracks_and_report_unavailable_assets() {
        let empty = RecordingRequest {
            key: "empty".into(),
            title: "空小节".into(),
            candidates: Vec::new(),
        };
        assert!(empty.asset_unavailable(AssetKind::Video).is_some());

        let legacy = RecordingRequest {
            key: "legacy:1".into(),
            title: "旧版小节".into(),
            candidates: vec![CanvasVideo {
                source: VideoSource::Legacy,
                playable: false,
                ..Default::default()
            }],
        };
        assert!(legacy.asset_unavailable(AssetKind::Video).is_some());
        assert!(legacy.asset_unavailable(AssetKind::Ppt).is_some());
        assert!(legacy.asset_unavailable(AssetKind::Subtitle).is_some());

        let pending = RecordingRequest {
            key: "canvas:9".into(),
            title: "新课小节".into(),
            candidates: vec![CanvasVideo {
                source: VideoSource::Canvas,
                video_id: "9".into(),
                playable: false,
                ppt_available: Some(false),
                subtitle_available: Some(false),
                ..Default::default()
            }],
        };
        assert_eq!(pending.asset_unavailable(AssetKind::Ppt), Some(super::super::ppt::PPT_PENDING));
        assert!(pending
            .asset_unavailable(AssetKind::Subtitle)
            .unwrap()
            .contains("暂未生成"));

        let app = offline_app();
        assert!(matches!(
            app.get_video_subtitle_srt(legacy.clone()).await,
            Err(AppError::VideoAssetUnavailable(_))
        ));
        assert!(matches!(
            app.get_video_subtitle_srt(pending.clone()).await,
            Err(AppError::VideoAssetUnavailable(_))
        ));

        let dir = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let directory = dir.0.to_string_lossy().into_owned();
        let cancel = CancellationToken::new();
        for bad_tracks in [vec![], vec![0]] {
            let err = app
                .write_video_exports(
                    vec![pending.clone()],
                    "video".into(),
                    "test".into(),
                    ExportDestination {
                        directory: directory.clone(),
                        tracks: VideoExportTracks {
                            numbers: Some(bad_tracks),
                            composition: None,
                            dub_silent_tracks: false,
                            subtitle_embed: SubtitleEmbedMode::None,
                        },
                        register: false,
                        cache: None,
                    },
                    Arc::new(|_| {}),
                    &cancel,
                )
                .await
                .err()
                .expect("invalid tracks should fail");
            assert!(err.to_string().contains("有效的视频机位"));
        }

        let err = app
            .write_video_exports(
                vec![pending.clone()],
                "video".into(),
                "test".into(),
                ExportDestination {
                    directory,
                    tracks: VideoExportTracks {
                        numbers: Some(vec![1]),
                        composition: None,
                        dub_silent_tracks: false,
                        subtitle_embed: SubtitleEmbedMode::None,
                    },
                    register: false,
                    cache: None,
                },
                Arc::new(|_| {}),
                &cancel,
            )
            .await
            .err()
            .expect("unplayable video should fail");
        assert!(matches!(err, AppError::VideoAssetUnavailable(_)));
    }

    #[test]
    fn transcription_uses_only_the_first_nonempty_camera_url() {
        let info = VideoInfo {
            video_play_response_vo_list: vec![
                crate::model::VideoPlayInfo {
                    rtmp_url_hdv: " ".into(),
                    ..Default::default()
                },
                crate::model::VideoPlayInfo {
                    rtmp_url_hdv: "https://videos.sjtu.edu.cn/vod/one.mp4".into(),
                    ..Default::default()
                },
                crate::model::VideoPlayInfo {
                    rtmp_url_hdv: "https://videos.sjtu.edu.cn/vod/two.mp4".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        assert_eq!(
            first_audio_url(&info).as_deref(),
            Some("https://videos.sjtu.edu.cn/vod/one.mp4")
        );
        assert!(first_audio_url(&VideoInfo::default()).is_none());
    }

    #[test]
    fn excluded_chatter_is_hidden_from_playback_and_summary_evidence() {
        let lines = vec![
            crate::model::CanvasVideoSubTitle {
                bg: 100,
                ed: 200,
                res: "周末私事闲聊".into(),
                ..Default::default()
            },
            crate::model::CanvasVideoSubTitle {
                bg: 1000,
                ed: 2000,
                res: "本周作业与考试安排".into(),
                ..Default::default()
            },
        ];
        let mut report: crate::client::subtitle_proofread::ProofreadResult = serde_json::from_value(serde_json::json!({"model":"test","sourceHash":"test","configHash":"test","policy":crate::client::subtitle_proofread::POLICY,"joinNext":[],"excludeFromSummary":[{"id":0,"reason":"chatter"}],"displayCues":2,"lineCount":2,"changedLines":0,"batches":1,"elapsedMs":1,"promptTokens":1,"completionTokens":1,"cached":false,"mode":"test","batchMetrics":[]})).unwrap();
        report.lines = lines.clone();
        let selected = SelectedSubtitles::refined(report, vec![]);
        assert_eq!(selected.lines, lines);
        let srt = crate::client::Client::default()
            .convert_to_srt(&selected.display)
            .unwrap();
        assert!(!srt.contains("周末私事闲聊"));
        let (timeline, _, _) =
            super::super::ppt::material_timeline("canvas:test", &selected.summary, &[]);
        assert!(!timeline.contains("周末私事闲聊"));
        assert!(timeline.contains("本周作业与考试安排"));
        assert!(timeline.contains("&t=1"));
    }

    fn offline_app() -> App {
        App {
            client: Arc::new(crate::client::Client::new_without_proxy(
                "http://127.0.0.1",
                "",
                "",
                "",
                None,
            )),
            current_account: Default::default(),
            config: Default::default(),
            handle: Default::default(),
            mcp_handle: Default::default(),
            cache: Default::default(),
            agent_transcriptions: Default::default(),
        }
    }

    #[tokio::test]
    async fn office_conversion_error_omits_filename() {
        let file = crate::model::File {
            display_name: "张同学_202612345_私人课程作业".into(),
            ..Default::default()
        };
        let error = offline_app()
            .convert_office_file_to_pdf(&file)
            .await
            .unwrap_err();
        assert!(
            matches!(&error, AppError::UnsupportedFileExtensionError(extension) if extension == "(missing)")
        );
        assert!(!error.to_string().contains(&file.display_name));
        assert!(!serde_json::to_string(&error)
            .unwrap()
            .contains(&file.display_name));
    }

    #[tokio::test]
    async fn failed_exports_identify_sections_without_recording_titles() {
        let app = offline_app();
        let titles = ["张老师的私人课程", "李同学的私人课堂"];
        for kind in ["ppt", "subtitle", "reading"] {
            let requests = titles
                .iter()
                .map(|title| RecordingRequest {
                    key: String::new(),
                    title: (*title).into(),
                    candidates: vec![],
                })
                .collect();
            let error = app
                .export_video_materials(
                    requests,
                    kind.into(),
                    String::new(),
                    "私人导出标题".into(),
                    VideoExportTracks::default(),
                    Arc::new(|_| {}),
                )
                .await
                .err()
                .expect("recordings without candidates must fail");
            let raw = error.to_string();
            let serialized = serde_json::to_string(&error).unwrap();
            assert!(raw.contains("第 1 小节"));
            assert!(raw.contains("第 2 小节"));
            assert!(raw.contains("该录像来源不提供此资料"));
            for title in titles {
                assert!(!raw.contains(title));
                assert!(!serialized.contains(title));
            }
        }
    }

    #[tokio::test]
    async fn pending_ppt_without_lookup_id_reports_unavailable_for_batch_and_sync() {
        let app = offline_app();
        for cleanup in [false, true] {
            app.config.write().await.experimental_ppt_cleanup = cleanup;
            for register in [false, true] {
                let error = app.write_video_exports(
                    vec![RecordingRequest {
                        key: "canvas:1".into(),
                        title: "课堂".into(),
                        candidates: vec![CanvasVideo {
                            // Explicit downloads recheck the slice endpoint when an ID is available.
                            video_id: String::new(),
                            ppt_available: Some(false),
                            subtitle_available: Some(true),
                            ..Default::default()
                        }],
                    }],
                    "ppt".into(),
                    "课堂".into(),
                    ExportDestination { directory: String::new(), tracks: VideoExportTracks::default(), register, cache: None },
                    Arc::new(|_| {}),
                    &CancellationToken::new(),
                ).await.err().unwrap();
                let pending = super::super::ppt::PPT_PENDING;
                let expected = if register { format!("第 1 小节：{pending}") } else { pending.into() };
                assert_eq!(error.to_string(), expected);
                assert_eq!(matches!(error, AppError::VideoAssetUnavailable(_)), !register);
            }
        }
    }

    #[test]
    fn after_assembly_is_preferred_with_before_fallback() {
        use crate::model::{CanvasVideoSubTitle, CanvasVideoSubTitleResponseBody};
        let before = CanvasVideoSubTitle {
            bg: 1000,
            ed: 2000,
            res: "原始字幕".into(),
            ..Default::default()
        };
        let after = CanvasVideoSubTitle {
            bg: 1000,
            ed: 6000,
            res: "整理后的字幕".into(),
            ..Default::default()
        };
        let response = CanvasVideoSubTitleResponseBody {
            before_assembly_list: vec![before.clone()],
            after_assembly_list: vec![after.clone()],
        };
        assert_eq!(preferred_subtitles(response, false), vec![after]);
        let response = CanvasVideoSubTitleResponseBody {
            before_assembly_list: vec![before.clone()],
            after_assembly_list: vec![CanvasVideoSubTitle {
                res: " \n".into(),
                ..Default::default()
            }],
        };
        assert_eq!(preferred_subtitles(response, false), vec![before]);
        assert!(preferred_subtitles(Default::default(), false).is_empty());
    }
    #[test]
    fn playback_and_exports_prefer_before_assembly_with_after_fallback() {
        use crate::model::{CanvasVideoSubTitle, CanvasVideoSubTitleResponseBody};
        let before = CanvasVideoSubTitle {
            bg: 1000,
            ed: 2000,
            res: "原始字幕".into(),
            ..Default::default()
        };
        let after = CanvasVideoSubTitle {
            bg: 1000,
            ed: 6000,
            res: "整理后的字幕".into(),
            ..Default::default()
        };
        let response = CanvasVideoSubTitleResponseBody {
            before_assembly_list: vec![before.clone()],
            after_assembly_list: vec![after.clone()],
        };
        assert_eq!(preferred_subtitles(response, true), vec![before]);
        let response = CanvasVideoSubTitleResponseBody {
            before_assembly_list: vec![CanvasVideoSubTitle {
                res: " ".into(),
                ..Default::default()
            }],
            after_assembly_list: vec![after.clone()],
        };
        assert_eq!(preferred_subtitles(response, true), vec![after]);
        assert!(preferred_subtitles(Default::default(), true).is_empty());
    }
    #[test]
    fn citation_labels_use_seconds_without_srt_milliseconds() {
        assert_eq!(super::super::ppt::citation_time(356), "00:05:56");
        assert_eq!(super::super::ppt::citation_time(3723), "01:02:03");
    }
    #[test]
    fn output_names_cannot_escape_directory() {
        assert_eq!(safe_name("../CON:课/堂"), "课堂__CON_课_堂");
        assert!(!safe_name("中文\\文件").contains('\\'));
    }
    #[test]
    fn reserving_an_output_never_overwrites_existing_files() {
        let directory =
            std::env::temp_dir().join(format!("video-export-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let first = reserve_output(directory.to_str().unwrap(), "课程", "txt").unwrap();
        fs::write(&first, "保留原文").unwrap();
        let second = reserve_output(directory.to_str().unwrap(), "课程", "txt").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(&first).unwrap(), "保留原文");
        fs::remove_file(first).unwrap();
        fs::remove_file(second).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
