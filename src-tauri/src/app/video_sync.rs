use super::{
    data::{Category, DataRequest},
    video_library::{
        ExportDestination, ExportProgress, RecordingExportCache, RecordingRequest,
        SubtitleEmbedMode, TransferPhase, VideoExportTracks,
    },
    App,
};
use crate::{
    client::jbox::{normalize_jbox_path, MediaUploadProgress},
    error::{unless_cancelled, AppError, Result},
    model::{JBoxConflictStrategy, JBoxEntry, VideoPlayInfo},
    utils::download::{
        course_cloud_directory, course_directory, display_path, safe_name, DownloadCourse,
    },
};
use futures::{stream, StreamExt};
use md5::{Digest, Md5};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex as StdMutex},
    time::Duration,
};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const TARGETS: &str = "video-sync-targets";
pub(crate) const MANIFEST: &str = "video-sync-manifest";
static MANIFEST_WRITES: Mutex<()> = Mutex::const_new(());
static SYNC_RUNS: Mutex<()> = Mutex::const_new(());
static VIDEO_SYNC_TRANSFERS: Semaphore = Semaphore::const_new(3);
static OPERATIONS: LazyLock<StdMutex<HashMap<Uuid, OperationState>>> =
    LazyLock::new(|| StdMutex::new(HashMap::new()));

/// Shared only by the video tracks of one recording in the same webview batch.
pub struct VideoSyncCache {
    account: String,
    key: String,
    cache: Mutex<RecordingExportCache>,
}

impl VideoSyncCache {
    pub fn new(account: String, key: String) -> Self {
        Self {
            account,
            key,
            cache: Mutex::default(),
        }
    }
}

impl tauri::Resource for VideoSyncCache {}

enum OperationState {
    Running(CancellationToken),
    CancelledBeforeStart,
}

struct VideoSyncOperation {
    id: Uuid,
    cancel: CancellationToken,
}

impl VideoSyncOperation {
    fn start(id: Uuid) -> Result<Self> {
        let mut operations = OPERATIONS.lock().unwrap();
        let cancel = CancellationToken::new();
        match operations.get(&id) {
            Some(OperationState::Running(_)) => return Err(invalid("视频同步操作编号已在使用")),
            Some(OperationState::CancelledBeforeStart) => cancel.cancel(),
            None => {}
        }
        operations.insert(id, OperationState::Running(cancel.clone()));
        Ok(Self { id, cancel })
    }
}

impl Drop for VideoSyncOperation {
    fn drop(&mut self) {
        OPERATIONS.lock().unwrap().remove(&self.id);
    }
}

pub async fn cancel_video_sync_operation(id: Uuid) {
    {
        let mut operations = OPERATIONS.lock().unwrap();
        match operations.get(&id) {
            Some(OperationState::Running(token)) => {
                token.cancel();
                return;
            }
            Some(OperationState::CancelledBeforeStart) => return,
            None => {
                operations.insert(id, OperationState::CancelledBeforeStart);
            }
        }
    }
    // IPC commands can be scheduled out of order when the dialog closes immediately.
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let mut operations = OPERATIONS.lock().unwrap();
        if matches!(
            operations.get(&id),
            Some(OperationState::CancelledBeforeStart)
        ) {
            operations.remove(&id);
        }
    });
}

fn check_cancelled(cancel: &CancellationToken) -> Result<()> {
    if cancel.is_cancelled() {
        Err(AppError::VideoSyncCancelled)
    } else {
        Ok(())
    }
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::VideoMetadataError(message.into())
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSyncSettings {
    pub local_dir: String,
    pub cloud_dir: String,
    pub conflict: Option<JBoxConflictStrategy>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoSyncTarget {
    Local,
    Cloud,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAsset {
    pub kind: AssetKind,
    pub track: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AssetKind {
    Video,
    Composite,
    Ppt,
    Subtitle,
}

impl VideoAsset {
    pub(crate) fn video(track: usize) -> Self {
        Self {
            kind: AssetKind::Video,
            track,
        }
    }

    fn kind(self) -> &'static str {
        match self.kind {
            AssetKind::Composite => "composite",
            AssetKind::Video => "video",
            AssetKind::Ppt => "ppt",
            AssetKind::Subtitle => "subtitle",
        }
    }

    fn file_name(self) -> String {
        match self.kind {
            AssetKind::Video => format!("机位 {}.mp4", self.track),
            AssetKind::Composite => "画中画.mp4".into(),
            AssetKind::Ppt => "PPT.pdf".into(),
            AssetKind::Subtitle => "字幕.srt".into(),
        }
    }

    fn valid(self) -> bool {
        match self.kind {
            AssetKind::Video => (1..=100).contains(&self.track),
            _ => self.track == 0,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedAsset {
    pub asset: VideoAsset,
    pub target: VideoSyncTarget,
    pub path: String,
    pub size: u64,
    pub modified_at: String,
    pub needs_audio: bool,
    #[serde(default)]
    source: String,
}

fn candidate_key(video: &crate::model::CanvasVideo) -> String {
    let source = match video.source {
        crate::model::VideoSource::Canvas => "canvas",
        crate::model::VideoSource::VideoSpace => "videoSpace",
        crate::model::VideoSource::Legacy => "legacy",
    };
    format!("{source}:{}", video.video_id)
}

fn candidate_fingerprint(video: &crate::model::CanvasVideo) -> String {
    format!(
        "{:x}",
        Md5::digest(format!(
            "{}:{}",
            candidate_key(video),
            video.course_end_time
        ))
    )
}

pub(crate) fn export_fingerprint(request: &RecordingRequest) -> String {
    export_fingerprint_for_mode(request, SubtitleEmbedMode::None)
}

pub(super) fn export_fingerprint_for_mode(request: &RecordingRequest, mode: SubtitleEmbedMode) -> String {
    request
        .candidates
        .first()
        .map(|video| candidate_fingerprint(video) + mode.fingerprint_suffix())
        .unwrap_or_default()
}

pub(super) fn asset_fingerprint(
    request: &RecordingRequest, mode: SubtitleEmbedMode, asset: VideoAsset,
    composition: Option<crate::model::VideoComposition>,
) -> String {
    let mut source = export_fingerprint_for_mode(request, mode);
    if asset.kind == AssetKind::Composite {
        source.push_str(&composition.unwrap_or_default().fingerprint());
    }
    source
}

fn matches_source(file: &SyncedAsset, request: &RecordingRequest, mode: SubtitleEmbedMode) -> bool {
    let Some(source) = file.source.strip_suffix(mode.fingerprint_suffix()) else {
        return false;
    };
    request
        .candidates
        .iter()
        .any(|video| source == candidate_fingerprint(video))
}

fn local_snapshot(path: &Path) -> Option<(u64, String)> {
    let metadata = path.metadata().ok()?;
    if !metadata.is_file() || metadata.len() == 0 {
        return None;
    }
    Some((
        metadata.len(),
        chrono::DateTime::<chrono::Utc>::from(metadata.modified().ok()?).to_rfc3339(),
    ))
}

impl SyncedAsset {
    pub(super) fn local_path(&self) -> Option<PathBuf> {
        if self.target != VideoSyncTarget::Local {
            return None;
        }
        let path = Path::new(&self.path);
        let canonical = path.canonicalize().ok()?;
        (path == canonical && local_snapshot(path)? == (self.size, self.modified_at.clone()))
            .then_some(canonical)
    }

    fn inside(&self, root: &str) -> bool {
        match self.target {
            VideoSyncTarget::Local => Path::new(root)
                .canonicalize()
                .ok()
                .is_some_and(|root| Path::new(&self.path).starts_with(root)),
            VideoSyncTarget::Cloud => {
                root.is_empty()
                    || self
                        .path
                        .strip_prefix(root)
                        .is_some_and(|rest| rest.starts_with('/'))
            }
        }
    }
}

pub(crate) fn requires_audio(track: &VideoPlayInfo) -> bool {
    reqwest::Url::parse(&track.rtmp_url_hdv)
        .ok()
        .is_some_and(|url| {
            url.host_str() == Some("videos.sjtu.edu.cn")
                && url.path().starts_with("/vod/")
                && url.path().rsplit('/').next().is_some_and(|name| {
                    !name.starts_with("1_") && !name.starts_with("7_")
                        && (track.cdvi_channel_num == 0
                            || name.starts_with("0_") && name.to_ascii_lowercase().ends_with(".mp4"))
                })
        })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSyncRequest {
    account: String,
    course: DownloadCourse,
    settings: VideoSyncSettings,
    target: VideoSyncTarget,
    recordings: Vec<RecordingRequest>,
    assets: Vec<VideoAsset>,
    composition: Option<crate::model::VideoComposition>,
    #[serde(default)]
    dub_silent_tracks: bool,
    #[serde(default)]
    subtitle_embed: SubtitleEmbedMode,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum PlanState {
    New,
    Current,
    Unavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSyncPlanItem {
    key: String,
    title: String,
    asset: VideoAsset,
    state: PlanState,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

#[derive(Serialize)]
pub struct VideoSyncPlan {
    items: Vec<VideoSyncPlanItem>,
    cancelled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSyncProgress {
    item: usize,
    count: usize,
    title: String,
    #[serde(flatten)]
    progress: ExportProgress,
}

type VideoSyncReporter = dyn Fn(VideoSyncProgress) + Send + Sync;

#[derive(Default, Serialize)]
pub struct VideoSyncResult {
    completed: usize,
    failures: Vec<String>,
    skipped: Vec<String>,
    notes: Vec<String>,
    cancelled: bool,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum VideoSyncItemResult {
    Completed { path: String, notes: Vec<String> },
    Skipped { reason: String },
    Cancelled,
}

fn comparison_progress(report: &VideoSyncReporter, stage: &str, done: usize, total: usize) {
    report(VideoSyncProgress {
        item: done,
        count: total,
        title: String::new(),
        progress: ExportProgress {
            fraction: None,
            processed: done as u64,
            total: total as u64,
            stage: stage.into(),
            transfer: None,
        },
    });
}

pub(super) struct StagingDirectory(pub(super) PathBuf);

impl StagingDirectory {
    pub(super) fn new(parent: &Path) -> Result<Self> {
        let directory = parent.join(format!(".canvas-video-{}", Uuid::new_v4()));
        std::fs::create_dir(&directory)?;
        Ok(Self(directory))
    }
}

impl Drop for StagingDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn cloud_parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

async fn build_video_sync_plan<'a, M, L>(
    request: &'a VideoSyncRequest,
    root: &str,
    cancel: &CancellationToken,
    report: &VideoSyncReporter,
    load_manifest: impl Fn(&'a RecordingRequest) -> M,
    list_directory: impl Fn(String) -> L,
) -> Result<Vec<VideoSyncPlanItem>>
where
    M: std::future::Future<Output = Result<Vec<SyncedAsset>>>,
    L: std::future::Future<Output = Result<Vec<JBoxEntry>>>,
{
    let mut manifests = Vec::with_capacity(request.recordings.len());
    let mut directories = HashSet::new();
    let count = request.recordings.len();
    comparison_progress(report, "正在读取同步记录", 0, count);
    for (index, recording) in request.recordings.iter().enumerate() {
        let mut files = unless_cancelled(cancel, load_manifest(recording)).await?;
        files.retain(|file| request.assets.contains(&file.asset) && request.accepts_copy(file, recording));
        if request.target == VideoSyncTarget::Cloud {
            directories.extend(
                files
                    .iter()
                    .filter(|file| file.target == VideoSyncTarget::Cloud && file.inside(root))
                    .map(|file| cloud_parent(&file.path).to_owned()),
            );
        }
        manifests.push(files);
        comparison_progress(report, "正在读取同步记录", index + 1, count);
    }

    let mut cloud_dirs: HashMap<String, Vec<JBoxEntry>> = HashMap::new();
    let directory_count = directories.len();
    if directory_count > 0 {
        comparison_progress(report, "正在比对云盘目录", 0, directory_count);
        let mut listings = stream::iter(directories)
            .map(|directory| {
                let listing = list_directory(directory.clone());
                async move {
                    let entries = listing.await;
                    match entries {
                        Ok(entries) => Ok((directory, entries)),
                        Err(AppError::JBoxDirectoryNotFound) => Ok((directory, Vec::new())),
                        Err(error) => Err(error),
                    }
                }
            })
            .buffer_unordered(6);
        while let Some((directory, entries)) =
            unless_cancelled(cancel, async { listings.next().await.transpose() }).await?
        {
            cloud_dirs.insert(directory, entries);
            comparison_progress(
                report,
                "正在比对云盘目录",
                cloud_dirs.len(),
                directory_count,
            );
        }
    }

    let total = count * request.assets.len();
    let mut plan = Vec::with_capacity(total);
    comparison_progress(report, "正在比对资料", 0, total);
    let mut assets = request.assets.clone();
    if request.dub_silent_tracks {
        // Prepare the teacher track first so subsequent transfers can reuse it.
        assets.sort_by_key(|asset| *asset != VideoAsset::video(1));
    }
    for (recording, files) in request.recordings.iter().zip(manifests) {
        for &asset in &assets {
            check_cancelled(cancel)?;
            let current = files
                .iter()
                .filter(|file| {
                    file.asset == asset && file.target == request.target && file.inside(root)
                })
                .any(|file| match request.target {
                    VideoSyncTarget::Local => file.local_path().is_some(),
                    VideoSyncTarget::Cloud => {
                        cloud_dirs[cloud_parent(&file.path)].iter().any(|entry| {
                            entry.path == file.path
                                && entry.size.is_none_or(|size| file.size == size)
                                && entry.modification_time.as_ref().is_none_or(|time| {
                                    file.modified_at.is_empty() || *time == file.modified_at
                                })
                        })
                    }
                });
            let reason = recording.asset_unavailable(asset.kind);
            let (state, reason) = if current {
                (PlanState::Current, None)
            } else if reason.is_none()
                || files
                    .iter()
                    .any(|file| file.asset == asset && file.local_path().is_some())
            {
                (PlanState::New, None)
            } else {
                (PlanState::Unavailable, reason)
            };
            plan.push(VideoSyncPlanItem {
                key: recording.key.clone(),
                title: recording.title.clone(),
                asset,
                state,
                reason,
            });
        }
        comparison_progress(report, "正在比对资料", plan.len(), total);
    }
    check_cancelled(cancel)?;
    Ok(plan)
}

async fn acquire_video_sync_transfer(
    asset: VideoAsset,
    cancel: &CancellationToken,
) -> Result<Option<tokio::sync::SemaphorePermit<'static>>> {
    check_cancelled(cancel)?;
    if matches!(asset.kind, AssetKind::Video | AssetKind::Composite) {
        let permit = unless_cancelled(cancel, async {
            Ok(VIDEO_SYNC_TRANSFERS
                .acquire()
                .await
                .expect("video sync semaphore stays open"))
        })
        .await?;
        Ok(Some(permit))
    } else {
        Ok(None)
    }
}

impl App {
    async fn video_sync_read<T: DeserializeOwned>(
        &self,
        account: &str,
        collection: &str,
        key: &str,
    ) -> Result<Option<T>> {
        let value = self
            .application_data(
                account.into(),
                DataRequest::Get {
                    category: Category::State,
                    collection: collection.into(),
                    key: key.into(),
                },
            )
            .await
            .map_err(invalid)?;
        if value.is_null() {
            return Ok(None);
        }
        if value["version"] != 1 {
            return Err(invalid("视频同步数据版本不兼容"));
        }
        Ok(Some(serde_json::from_value(value["value"].clone())?))
    }

    async fn video_sync_write(
        &self,
        account: &str,
        collection: &str,
        key: &str,
        value: &impl Serialize,
    ) -> Result<()> {
        self.application_data(
            account.into(),
            DataRequest::Put {
                category: Category::State,
                collection: collection.into(),
                key: key.into(),
                version: 1,
                value: serde_json::to_value(value)?,
                if_absent: false,
            },
        )
        .await
        .map_err(invalid)?;
        Ok(())
    }

    pub async fn video_sync_settings(
        &self,
        account: &str,
        course: &DownloadCourse,
    ) -> Result<VideoSyncSettings> {
        if let Some(settings) = self
            .video_sync_read(account, TARGETS, &course.id.to_string())
            .await?
        {
            return Ok(settings);
        }
        let config = self.config.read().await;
        Ok(VideoSyncSettings {
            local_dir: display_path(
                &course_directory(Path::new(&config.save_path), course).join("视频"),
            ),
            cloud_dir: course_cloud_directory(course, "视频"),
            conflict: Some(JBoxConflictStrategy::Rename),
        })
    }

    pub async fn video_sync_status(
        &self,
        account: &str,
        keys: &[String],
    ) -> Result<BTreeMap<String, Vec<SyncedAsset>>> {
        let mut status = BTreeMap::new();
        for key in keys {
            let mut files = self.video_manifest(account, key).await?;
            files.retain(|file| {
                file.target == VideoSyncTarget::Cloud || file.local_path().is_some()
            });
            if !files.is_empty() {
                status.insert(key.clone(), files);
            }
        }
        Ok(status)
    }

    pub(super) async fn video_manifest(
        &self,
        account: &str,
        key: &str,
    ) -> Result<Vec<SyncedAsset>> {
        Ok(self
            .video_sync_read(account, MANIFEST, key)
            .await?
            .unwrap_or_default())
    }

    async fn manifests_for_recording(
        &self,
        account: &str,
        request: &RecordingRequest,
    ) -> Result<Vec<SyncedAsset>> {
        let mut keys = std::collections::HashSet::new();
        let mut files = Vec::new();
        for key in
            std::iter::once(request.key.clone()).chain(request.candidates.iter().map(candidate_key))
        {
            if keys.insert(key.clone()) {
                files.extend(self.video_manifest(account, &key).await?);
            }
        }
        Ok(files)
    }

    pub(super) async fn local_video_inputs(&self, account: &str, request: &RecordingRequest, allow_soft: bool) -> Result<[Option<(PathBuf, bool)>; 2]> {
        let files = self.manifests_for_recording(account, request).await?;
        Ok([1, 2].map(|track| files.iter().filter(|file| {
            file.asset == VideoAsset::video(track)
                && [SubtitleEmbedMode::None, SubtitleEmbedMode::Soft].into_iter()
                    .any(|mode| (allow_soft || mode == SubtitleEmbedMode::None) && matches_source(file, request, mode))
        }).find_map(|file| file.local_path().map(|path| (path, file.needs_audio)))))
    }

    pub(super) async fn local_teacher_video(&self, account: &str, request: &RecordingRequest) -> Result<Option<PathBuf>> {
        Ok(self.manifests_for_recording(account, request).await?.iter()
            .filter(|file| file.asset == VideoAsset::video(1)
                && [SubtitleEmbedMode::None, SubtitleEmbedMode::Soft, SubtitleEmbedMode::Hard]
                    .into_iter().any(|mode| matches_source(file, request, mode)))
            .find_map(SyncedAsset::local_path))
    }

    async fn record_video_sync(&self, account: &str, key: &str, file: SyncedAsset) -> Result<()> {
        let _write = MANIFEST_WRITES.lock().await;
        let mut files = self.video_manifest(account, key).await?;
        files.retain(|old| {
            old.path != file.path || old.asset != file.asset || old.target != file.target
        });
        files.insert(0, file);
        self.video_sync_write(account, MANIFEST, key, &files).await
    }

    pub(crate) async fn record_local_video(
        &self,
        account: &str,
        key: &str,
        source: &str,
        asset: VideoAsset,
        path: &Path,
        needs_audio: bool,
    ) -> Result<()> {
        let path = path.canonicalize()?;
        let (size, modified_at) =
            local_snapshot(&path).ok_or_else(|| invalid("同步文件不存在或为空"))?;
        self.record_video_sync(
            account,
            key,
            SyncedAsset {
                asset,
                target: VideoSyncTarget::Local,
                path: path.to_string_lossy().into_owned(),
                size,
                modified_at,
                needs_audio,
                source: source.into(),
            },
        )
        .await
    }

    pub async fn plan_video_sync(
        &self,
        request: &VideoSyncRequest,
        operation_id: Uuid,
        report: &VideoSyncReporter,
    ) -> Result<VideoSyncPlan> {
        let operation = VideoSyncOperation::start(operation_id)?;
        match self
            .video_sync_plan(request, &request.root()?, &operation.cancel, report)
            .await
        {
            Ok(items) => Ok(VideoSyncPlan {
                items,
                cancelled: false,
            }),
            Err(AppError::VideoSyncCancelled) => Ok(VideoSyncPlan {
                items: Vec::new(),
                cancelled: true,
            }),
            Err(error) => Err(error),
        }
    }

    async fn video_sync_plan(
        &self,
        request: &VideoSyncRequest,
        root: &str,
        cancel: &CancellationToken,
        report: &VideoSyncReporter,
    ) -> Result<Vec<VideoSyncPlanItem>> {
        if unless_cancelled(cancel, self.video_data_account()).await? != request.account {
            return Err(invalid("账号已切换，请重新打开视频同步"));
        }
        build_video_sync_plan(
            request,
            root,
            cancel,
            report,
            |recording| self.manifests_for_recording(&request.account, recording),
            |directory| async move {
                self.with_jbox_retry(Some(&request.account), |info| {
                    let directory = &directory;
                    async move { self.client.list_jbox_directory(directory, &info).await }
                })
                .await
            },
        )
        .await
    }

    pub async fn save_video_sync_settings(&self, request: &VideoSyncRequest) -> Result<()> {
        request.root()?;
        if self.video_data_account().await? != request.account {
            return Err(invalid("账号已切换，请重新打开视频同步"));
        }
        self.video_sync_write(
            &request.account,
            TARGETS,
            &request.course.id.to_string(),
            &request.settings,
        )
        .await
    }

    pub async fn run_video_sync_item(
        &self,
        request: VideoSyncRequest,
        operation_id: Uuid,
        cache: Option<Arc<VideoSyncCache>>,
        report: Arc<VideoSyncReporter>,
    ) -> Result<VideoSyncItemResult> {
        let operation = VideoSyncOperation::start(operation_id)?;
        let ([recording], [asset]) = (request.recordings.as_slice(), request.assets.as_slice())
        else {
            return Err(invalid("每个同步任务只能包含一个小节的一项资料"));
        };
        let cancel = &operation.cancel;
        let root = request.root()?;
        let progress: Arc<dyn Fn(ExportProgress) + Send + Sync> = {
            let title = recording.title.clone();
            Arc::new(move |progress| {
                report(VideoSyncProgress {
                    item: 1,
                    count: 1,
                    title: title.clone(),
                    progress,
                })
            })
        };
        let result = async {
            let mut local_cache = RecordingExportCache::default();
            let mut shared_cache = match &cache {
                Some(cache)
                    if matches!(asset.kind, AssetKind::Video | AssetKind::Composite)
                        && cache.key == recording.key
                        && cache.account == request.account =>
                {
                    Some(unless_cancelled(cancel, async { Ok(cache.cache.lock().await) }).await?)
                }
                Some(_) => return Err(invalid("同步机位缓存与所选小节不匹配")),
                None => None,
            };
            let _permit = acquire_video_sync_transfer(*asset, cancel).await?;
            let plan = self
                .video_sync_plan(&request, &root, cancel, &|_| {})
                .await?;
            match plan[0].state {
                PlanState::Current => {
                    return Ok(VideoSyncItemResult::Skipped {
                        reason: "目标资料已是最新".into(),
                    })
                }
                PlanState::Unavailable => {
                    return Err(AppError::VideoAssetUnavailable(
                        plan[0].reason.unwrap_or("资料暂不可用").into(),
                    ))
                }
                PlanState::New => {}
            }
            let (path, notes) = self
                .sync_video_asset(
                    &request,
                    &root,
                    recording,
                    *asset,
                    (
                        shared_cache.as_deref_mut().unwrap_or(&mut local_cache),
                        progress,
                    ),
                    cancel,
                )
                .await?;
            Ok(VideoSyncItemResult::Completed { path, notes })
        }
        .await;
        match result {
            Err(AppError::VideoSyncCancelled) => Ok(VideoSyncItemResult::Cancelled),
            Err(AppError::VideoAssetUnavailable(reason)) => {
                Ok(VideoSyncItemResult::Skipped { reason })
            }
            Err(AppError::JBoxNameConflict) if request.conflict() == JBoxConflictStrategy::Ask => {
                Ok(VideoSyncItemResult::Skipped {
                    reason: "云盘已有同名文件或目录".into(),
                })
            }
            Err(AppError::IO(error))
                if request.conflict() == JBoxConflictStrategy::Ask
                    && error.kind() == std::io::ErrorKind::AlreadyExists =>
            {
                Ok(VideoSyncItemResult::Skipped {
                    reason: "本地已有同名文件或目录".into(),
                })
            }
            result => result,
        }
    }

    pub async fn run_video_sync(
        &self,
        request: VideoSyncRequest,
        operation_id: Uuid,
        report: Arc<VideoSyncReporter>,
    ) -> Result<VideoSyncResult> {
        let operation = VideoSyncOperation::start(operation_id)?;
        let mut result = VideoSyncResult::default();
        match self
            .execute_video_sync(&request, &operation.cancel, report, &mut result)
            .await
        {
            Ok(()) => {}
            Err(AppError::VideoSyncCancelled) => result.cancelled = true,
            Err(error) => return Err(error),
        }
        Ok(result)
    }

    async fn execute_video_sync(
        &self,
        request: &VideoSyncRequest,
        cancel: &CancellationToken,
        report: Arc<VideoSyncReporter>,
        result: &mut VideoSyncResult,
    ) -> Result<()> {
        let _run = unless_cancelled(cancel, async { Ok(SYNC_RUNS.lock().await) }).await?;
        let root = request.root()?;
        let plan = self
            .video_sync_plan(request, &root, cancel, report.as_ref())
            .await?;
        check_cancelled(cancel)?;
        self.save_video_sync_settings(request).await?;
        let items = plan
            .into_iter()
            .filter(|item| match item.state {
                PlanState::New => true,
                PlanState::Current => false,
                PlanState::Unavailable => {
                    result.skipped.push(format!(
                        "{} · {}：{}",
                        item.title,
                        item.asset.file_name(),
                        item.reason.unwrap_or("资料暂不可用")
                    ));
                    false
                }
            })
            .collect::<Vec<_>>();
        let count = items.len();
        let recordings: HashMap<_, _> = request
            .recordings
            .iter()
            .map(|recording| (recording.key.as_str(), recording))
            .collect();
        let mut cache = RecordingExportCache::default();
        let mut notes = HashSet::new();
        let mut previous_key = "";
        for (index, item) in items.into_iter().enumerate() {
            check_cancelled(cancel)?;
            let recording = recordings[item.key.as_str()];
            if previous_key != recording.key {
                cache = RecordingExportCache::default();
                previous_key = &recording.key;
            }
            let title = format!("{} · {}", item.title, item.asset.file_name());
            let callback = Arc::clone(&report);
            let label = title.clone();
            let progress: Arc<dyn Fn(ExportProgress) + Send + Sync> = Arc::new(move |progress| {
                callback(VideoSyncProgress {
                    item: index + 1,
                    count,
                    title: label.clone(),
                    progress,
                })
            });
            progress(ExportProgress {
                fraction: None,
                processed: 0,
                total: 0,
                stage: "准备资料".into(),
                transfer: None,
            });
            let _permit = acquire_video_sync_transfer(item.asset, cancel).await?;
            match self
                .sync_video_asset(request, &root, recording, item.asset, (&mut cache, progress), cancel)
                .await
            {
                Ok((_, export_notes)) => {
                    result.completed += 1;
                    result.notes.extend(export_notes.into_iter().filter(|note| notes.insert(note.clone())));
                }
                Err(error @ AppError::VideoSyncCancelled) => return Err(error),
                Err(AppError::VideoAssetUnavailable(reason)) => {
                    result.skipped.push(format!("{title}：{reason}"))
                }
                Err(error) => result.failures.push(format!("{title}：{error}")),
            }
        }
        check_cancelled(cancel)
    }

    async fn sync_video_asset(
        &self,
        request: &VideoSyncRequest,
        root: &str,
        recording: &RecordingRequest,
        asset: VideoAsset,
        (cache, progress): (&mut RecordingExportCache, Arc<dyn Fn(ExportProgress) + Send + Sync>),
        cancel: &CancellationToken,
    ) -> Result<(String, Vec<String>)> {
        let files = unless_cancelled(
            cancel,
            self.manifests_for_recording(&request.account, recording),
        )
        .await?;
        let copy = files.iter().find_map(|file| {
            (file.asset == asset && request.accepts_copy(file, recording))
                .then(|| file.local_path())
                .flatten()
                .map(|path| (file, path))
        });
        let suffix = format!("{:x}", Md5::digest(recording.key.as_bytes()));
        let title: String = recording.title.chars().take(60).collect();
        let folder = format!("{} [{}]", safe_name(&title), &suffix[..12]);
        let local_dir =
            (request.target == VideoSyncTarget::Local).then(|| Path::new(root).join(&folder));
        if let Some(dir) = &local_dir {
            tokio::fs::create_dir_all(dir).await?;
        }
        check_cancelled(cancel)?;
        let mut staging = if copy.is_none() {
            let parent = local_dir.clone().unwrap_or_else(std::env::temp_dir);
            Some(StagingDirectory::new(&parent)?)
        } else {
            None
        };
        let (path, needs_audio, source, notes) = if let Some((file, path)) = copy {
            (path, file.needs_audio, file.source.clone(), Vec::new())
        } else {
            let export = self
                .write_video_exports(
                    vec![recording.clone()],
                    asset.kind().into(),
                    asset.file_name(),
                    ExportDestination {
                        directory: display_path(&staging.as_ref().expect("staging directory").0),
                        tracks: VideoExportTracks {
                            composition: request.composition,
                            numbers: (asset.kind == AssetKind::Video).then(|| vec![asset.track]),
                            dub_silent_tracks: request.dub_silent_tracks,
                            subtitle_embed: request.subtitle_embed,
                        },
                        register: false,
                        cache: Some(cache),
                    },
                    progress.clone(),
                    cancel,
                )
                .await?;
            let entry = export
                .synced
                .into_iter()
                .next()
                .ok_or_else(|| invalid("资料未能导出"))?;
            (
                entry.path,
                entry.needs_audio,
                asset_fingerprint(recording, entry.subtitle_embed, asset, request.composition),
                export.notes,
            )
        };
        let staged = staging.is_some();
        if request.dub_silent_tracks && asset == VideoAsset::video(1) && request.target == VideoSyncTarget::Cloud {
            cache.teacher_audio.remember(path.clone(), staging.take());
        }
        let (size, modified_at) =
            local_snapshot(&path).ok_or_else(|| invalid("待同步文件已移动或为空"))?;
        check_cancelled(cancel)?;
        let file = match local_dir {
            Some(dir) => {
                progress(ExportProgress {
                    fraction: None,
                    processed: 0,
                    total: 0,
                    stage: "正在保存到本地目录".into(),
                    transfer: None,
                });
                let output = if staged {
                    install_local_file(&path, &dir, &asset.file_name(), request.conflict()).await?
                } else {
                    sync_local_copy(&path, &dir, &asset.file_name(), request.conflict(), cancel)
                        .await?
                };
                self.download_output_for(&request.account, Path::new(&Self::config_dir()?))?
                    .register(&output)
                    .await?;
                let output = output.canonicalize()?;
                let (_, modified_at) =
                    local_snapshot(&output).ok_or_else(|| invalid("无法读取已同步文件"))?;
                SyncedAsset {
                    asset,
                    target: request.target,
                    path: output.to_string_lossy().into_owned(),
                    size,
                    modified_at,
                    needs_audio,
                    source,
                }
            }
            None => {
                let dir = if root.is_empty() {
                    folder
                } else {
                    format!("{root}/{folder}")
                };
                let name = asset.file_name();
                let target = format!("{dir}/{name}");
                let confirmed = self
                    .with_jbox_retry_cancelable(Some(&request.account), cancel, |info| {
                        let (path, dir, target, progress) = (&path, &dir, &target, &progress);
                        async move {
                            unless_cancelled(cancel, self.client.create_jbox_directory(dir, &info))
                                .await?;
                            let report = Arc::clone(progress);
                            self.client
                                .upload_local_file(
                                    path,
                                    target,
                                    &info,
                                    request.conflict(),
                                    MediaUploadProgress {
                                        cancel,
                                        report: Arc::new(move |processed, total| {
                                            report(ExportProgress {
                                                fraction: None,
                                                processed,
                                                total,
                                                stage: "正在上传交大云盘".into(),
                                                transfer: Some(TransferPhase::Upload),
                                            })
                                        }),
                                    },
                                )
                                .await
                        }
                    })
                    .await?;
                let path = if confirmed.path.is_empty() {
                    format!(
                        "{dir}/{}",
                        if confirmed.name.is_empty() {
                            &name
                        } else {
                            &confirmed.name
                        }
                    )
                } else {
                    confirmed.path.join("/")
                };
                if request.conflict() == JBoxConflictStrategy::Rename
                    && confirmed.path.is_empty()
                    && confirmed.name.is_empty()
                {
                    return Err(invalid("云盘未返回确认后的文件名"));
                }
                let path = normalize_jbox_path(&path)?;
                if cloud_parent(&path) != dir
                    || confirmed
                        .size
                        .parse::<u64>()
                        .is_ok_and(|cloud_size| cloud_size != size)
                {
                    return Err(invalid("云盘确认的文件路径或大小与上传任务不符"));
                }
                SyncedAsset {
                    asset,
                    target: request.target,
                    path,
                    size,
                    modified_at: confirmed.modification_time,
                    needs_audio,
                    source,
                }
            }
        };
        if (!staged || request.target == VideoSyncTarget::Cloud)
            && local_snapshot(&path) != Some((size, modified_at))
        {
            return Err(invalid("同步期间源文件已被修改，请重新同步"));
        }
        let output_path = file.path.clone();
        self.record_video_sync(&request.account, &recording.key, file)
            .await?;
        Ok((output_path, notes))
    }
}

impl VideoSyncRequest {
    fn accepts_copy(&self, file: &SyncedAsset, recording: &RecordingRequest) -> bool {
        if file.asset.kind == AssetKind::Composite {
            let suffix = self.composition.unwrap_or_default().fingerprint();
            return file.source.strip_suffix(&suffix).is_some_and(|source|
                recording.candidates.iter().any(|video| candidate_fingerprint(video) + self.subtitle_embed.fingerprint_suffix() == source));
        }
        let mode = if file.asset.kind == AssetKind::Video { self.subtitle_embed } else { SubtitleEmbedMode::None };
        matches_source(file, recording, mode)
            && !(self.dub_silent_tracks && file.asset.kind == AssetKind::Video && file.asset.track > 1 && file.needs_audio)
    }

    fn conflict(&self) -> JBoxConflictStrategy {
        self.settings
            .conflict
            .unwrap_or(JBoxConflictStrategy::Rename)
    }

    fn root(&self) -> Result<String> {
        let mut keys = std::collections::HashSet::new();
        let mut assets = std::collections::HashSet::new();
        if self.recordings.is_empty()
            || self.assets.is_empty()
            || self
                .assets
                .iter()
                .any(|asset| !asset.valid() || !assets.insert(asset))
            || self
                .recordings
                .iter()
                .any(|recording| recording.key.is_empty() || !keys.insert(&recording.key))
        {
            return Err(invalid("请先选择要同步的小节和资料"));
        }
        match self.target {
            VideoSyncTarget::Local if Path::new(&self.settings.local_dir).is_absolute() => {
                Ok(self.settings.local_dir.clone())
            }
            VideoSyncTarget::Local => Err(invalid("请选择本地绝对目录")),
            VideoSyncTarget::Cloud => normalize_jbox_path(&self.settings.cloud_dir),
        }
    }
}

async fn sync_local_copy(
    path: &Path,
    dir: &Path,
    name: &str,
    strategy: JBoxConflictStrategy,
    cancel: &CancellationToken,
) -> Result<PathBuf> {
    let temp = dir.join(format!(".{}.part", Uuid::new_v4()));
    let result = async {
        let mut input = tokio::fs::File::open(path).await?;
        let mut output = tokio::fs::File::create_new(&temp).await?;
        let copy = unless_cancelled(cancel, async {
            Ok(tokio::io::copy(&mut input, &mut output).await?)
        })
        .await;
        let flush = tokio::io::AsyncWriteExt::flush(&mut output).await;
        copy?;
        flush?;
        output.sync_all().await?;
        drop(output);
        check_cancelled(cancel)?;
        install_local_file(&temp, dir, name, strategy).await
    }
    .await;
    let _ = tokio::fs::remove_file(&temp).await;
    result
}

async fn install_local_file(
    path: &Path,
    dir: &Path,
    name: &str,
    strategy: JBoxConflictStrategy,
) -> Result<PathBuf> {
    if strategy == JBoxConflictStrategy::Overwrite {
        let destination = dir.join(name);
        tokio::fs::rename(path, &destination).await?;
        return Ok(destination);
    }
    let (stem, ext) = name.rsplit_once('.').expect("asset extension");
    for index in 0..10_000 {
        let destination = if index == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({index}).{ext}"))
        };
        match tokio::fs::File::create_new(&destination).await {
            Ok(reservation) => {
                drop(reservation);
                if let Err(error) = tokio::fs::rename(path, &destination).await {
                    let _ = tokio::fs::remove_file(&destination).await;
                    return Err(error.into());
                }
                return Ok(destination);
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::AlreadyExists
                    && strategy == JBoxConflictStrategy::Rename =>
            {
                continue
            }
            Err(error) => return Err(error.into()),
        }
    }
    Err(invalid("目标目录中有过多同名文件"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CanvasVideo, VideoSource};
    use std::future::{pending, ready};

    fn plan_request(target: VideoSyncTarget) -> VideoSyncRequest {
        let recordings = [
            CanvasVideo {
                video_id: "1".into(),
                playable: true,
                ..Default::default()
            },
            CanvasVideo {
                video_id: "2".into(),
                playable: true,
                source: VideoSource::Legacy,
                ..Default::default()
            },
            CanvasVideo {
                video_id: "3".into(),
                ppt_available: Some(false),
                subtitle_available: Some(false),
                ..Default::default()
            },
        ]
        .into_iter()
        .map(|video| RecordingRequest {
            key: candidate_key(&video),
            title: video.video_id.clone(),
            candidates: vec![video],
        })
        .collect();
        VideoSyncRequest {
            account: "Default".into(),
            course: DownloadCourse {
                id: "10".into(),
                name: "课程".into(),
                term: "秋季".into(),
            },
            settings: VideoSyncSettings::default(),
            target,
            recordings,
            composition: None,
            dub_silent_tracks: false,
            subtitle_embed: SubtitleEmbedMode::None,
            assets: vec![
                VideoAsset::video(2),
                VideoAsset {
                    kind: AssetKind::Ppt,
                    track: 0,
                },
                VideoAsset {
                    kind: AssetKind::Subtitle,
                    track: 0,
                },
            ],
        }
    }

    #[tokio::test]
    async fn dubbing_replans_silent_local_and_cloud_copies() {
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let path = directory.0.join("screen.mp4");
        std::fs::write(&path, b"silent track").unwrap();
        let path = path.canonicalize().unwrap();
        let (size, modified_at) = local_snapshot(&path).unwrap();
        for target in [VideoSyncTarget::Local, VideoSyncTarget::Cloud] {
            let mut request = plan_request(target);
            request.recordings.truncate(1);
            request.assets.truncate(1);
            let mut file = SyncedAsset {
                asset: VideoAsset::video(2),
                target,
                path: if target == VideoSyncTarget::Local { path.to_string_lossy().into_owned() } else { "Canvas/screen.mp4".into() },
                size,
                modified_at: modified_at.clone(),
                needs_audio: true,
                source: export_fingerprint(&request.recordings[0]),
            };
            for (dub, needs_audio, expected) in [
                (false, true, PlanState::Current),
                (true, true, PlanState::New),
                (true, false, PlanState::Current),
            ] {
                request.dub_silent_tracks = dub;
                file.needs_audio = needs_audio;
                let root = if target == VideoSyncTarget::Local { directory.0.to_string_lossy() } else { "Canvas".into() };
                let items = build_video_sync_plan(&request, &root, &CancellationToken::new(), &|_| {},
                    |_| ready(Ok(vec![file.clone()])),
                    |_| ready(Ok(vec![JBoxEntry { path: file.path.clone(), size: Some(size), ..Default::default() }])),
                ).await.unwrap();
                assert!(items[0].state == expected);
            }
        }
    }

    #[tokio::test]
    async fn subtitle_embed_mode_replans_video_without_invalidating_separate_subtitles() {
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let path = directory.0.join("saved.mp4");
        std::fs::write(&path, b"saved file").unwrap();
        let path = path.canonicalize().unwrap();
        let (size, modified_at) = local_snapshot(&path).unwrap();
        let mut request = plan_request(VideoSyncTarget::Local);
        request.recordings.truncate(1);
        request.assets.remove(1);
        for (stored, requested, expected) in [
            (SubtitleEmbedMode::None, SubtitleEmbedMode::Soft, PlanState::New),
            (SubtitleEmbedMode::Soft, SubtitleEmbedMode::Soft, PlanState::Current),
            (SubtitleEmbedMode::Soft, SubtitleEmbedMode::Hard, PlanState::New),
            (SubtitleEmbedMode::Hard, SubtitleEmbedMode::None, PlanState::New),
        ] {
            request.subtitle_embed = requested;
            let items = build_video_sync_plan(
                &request, &display_path(&directory.0), &CancellationToken::new(), &|_| {},
                |recording| ready(Ok(request.assets.iter().map(|&asset| SyncedAsset {
                    asset, target: VideoSyncTarget::Local, path: path.to_string_lossy().into_owned(), size, modified_at: modified_at.clone(),
                    needs_audio: false,
                    source: export_fingerprint_for_mode(recording, if asset.kind == AssetKind::Video { stored } else { SubtitleEmbedMode::None }),
                }).collect())),
                |_| ready(Ok(Vec::new())),
            ).await.unwrap();
            assert!(items[0].state == expected);
            assert!(items[1].state == PlanState::Current);
        }
    }

    #[tokio::test]
    async fn plan_distinguishes_pending_ppt_from_unknown_and_ready_subtitles() {
        let mut request = plan_request(VideoSyncTarget::Local);
        let candidate = &mut request.recordings[0].candidates[0];
        candidate.playable = false;
        candidate.ppt_available = Some(false);
        candidate.subtitle_available = Some(true);
        request.recordings[2].candidates[0].ppt_available = None;
        let plan = build_video_sync_plan(
            &request,
            "",
            &CancellationToken::new(),
            &|_| {},
            |_| ready(Ok(Vec::new())),
            |_| ready(Ok(Vec::new())),
        ).await.unwrap();
        assert!(plan[0].state == PlanState::Unavailable);
        assert!(plan[1].state == PlanState::Unavailable);
        assert_eq!(plan[1].reason, Some(super::super::ppt::PPT_PENDING));
        assert!(plan[2].state == PlanState::New);
        assert_eq!(plan[4].reason, Some("旧版课堂视频来源不提供 PPT 或字幕"));
        assert!(plan[7].state == PlanState::New);
    }

    #[tokio::test]
    async fn plan_uses_candidate_metadata_and_local_manifests_without_network_probes() {
        let mut request = plan_request(VideoSyncTarget::Local);
        request.recordings[0].candidates[0].playable = false;
        request.recordings[0].candidates.push(CanvasVideo {
            video_id: "4".into(),
            playable: true,
            source: VideoSource::Legacy,
            ..Default::default()
        });
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let path = directory.0.join("已有课件.pdf");
        std::fs::write(&path, b"pdf").unwrap();
        let path = path.canonicalize().unwrap();
        let (size, modified_at) = local_snapshot(&path).unwrap();
        let plan = build_video_sync_plan(
            &request,
            &display_path(&directory.0),
            &CancellationToken::new(),
            &|_| {},
            |recording| {
                ready(Ok(vec![SyncedAsset {
                    asset: VideoAsset {
                        kind: AssetKind::Ppt,
                        track: 0,
                    },
                    target: VideoSyncTarget::Local,
                    path: path.to_string_lossy().into_owned(),
                    size,
                    modified_at: modified_at.clone(),
                    needs_audio: false,
                    source: export_fingerprint(&request.recordings[0]),
                }]
                .into_iter()
                .filter(|file| matches_source(file, recording, SubtitleEmbedMode::None))
                .collect()))
            },
            |_| -> std::future::Ready<Result<Vec<JBoxEntry>>> {
                panic!("local preview must not list cloud directories")
            },
        )
        .await
        .unwrap();
        assert!(plan[1].state == PlanState::Current);
        assert!([0, 2, 3]
            .into_iter()
            .all(|index| plan[index].state == PlanState::New));
        assert!(plan[4..]
            .iter()
            .all(|item| item.state == PlanState::Unavailable));
    }

    #[tokio::test]
    async fn cancels_comparison_during_a_deduplicated_cloud_listing() {
        let request = plan_request(VideoSyncTarget::Cloud);
        let id = Uuid::new_v4();
        let operation = VideoSyncOperation::start(id).unwrap();
        let listing_started = tokio::sync::Notify::new();
        let listings = std::cell::Cell::new(0);
        let plan = build_video_sync_plan(
            &request,
            "Canvas",
            &operation.cancel,
            &|_| {},
            |recording| {
                ready(Ok(vec![SyncedAsset {
                    asset: VideoAsset::video(2),
                    target: VideoSyncTarget::Cloud,
                    path: format!("Canvas/同一目录/{}.mp4", recording.title),
                    size: 10,
                    modified_at: String::new(),
                    needs_audio: false,
                    source: export_fingerprint(recording),
                }]))
            },
            |directory| {
                assert_eq!(directory, "Canvas/同一目录");
                listings.set(listings.get() + 1);
                listing_started.notify_one();
                pending::<Result<Vec<JBoxEntry>>>()
            },
        );
        let (plan, ()) = tokio::join!(plan, async {
            listing_started.notified().await;
            cancel_video_sync_operation(id).await;
        });
        assert!(matches!(plan, Err(AppError::VideoSyncCancelled)));
        assert_eq!(listings.get(), 1);
        drop(operation);
        assert!(!OPERATIONS.lock().unwrap().contains_key(&id));
    }

    #[tokio::test]
    async fn sync_items_run_independently_and_cancel_while_waiting_for_the_teacher_track() {
        let app = App {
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
        };
        // Block account lookup so the commands stay in flight without touching app data.
        let _account = app.current_account.write().await;
        let make_request = |index, track| {
            let mut request = plan_request(VideoSyncTarget::Cloud);
            request.recordings = vec![request.recordings.remove(index)];
            request.assets = vec![VideoAsset::video(track)];
            request.dub_silent_tracks = true;
            request
        };
        let teacher_request = make_request(0, 1);
        let other_request = make_request(1, 1);
        let shared_cache = Arc::new(VideoSyncCache::new(
            teacher_request.account.clone(),
            teacher_request.recordings[0].key.clone(),
        ));
        let other_cache = Arc::new(VideoSyncCache::new(
            other_request.account.clone(),
            other_request.recordings[0].key.clone(),
        ));
        let (teacher_id, screen_id, other_id) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let _legacy_run = SYNC_RUNS.lock().await;
        let teacher = app.run_video_sync_item(
            teacher_request,
            teacher_id,
            Some(shared_cache.clone()),
            Arc::new(|_| {}),
        );
        let screen = app.run_video_sync_item(
            make_request(0, 2),
            screen_id,
            Some(shared_cache.clone()),
            Arc::new(|_| {}),
        );
        let other = app.run_video_sync_item(
            other_request,
            other_id,
            Some(other_cache.clone()),
            Arc::new(|_| {}),
        );
        tokio::pin!(teacher, screen, other);
        assert!(futures::poll!(teacher.as_mut()).is_pending());
        assert!(shared_cache.cache.try_lock().is_err());
        assert!(futures::poll!(screen.as_mut()).is_pending());
        assert!(futures::poll!(other.as_mut()).is_pending());
        assert!(other_cache.cache.try_lock().is_err());

        cancel_video_sync_operation(screen_id).await;
        assert!(matches!(
            screen.await.unwrap(),
            VideoSyncItemResult::Cancelled
        ));
        assert!(
            shared_cache.cache.try_lock().is_err(),
            "the teacher task still owns the recording cache"
        );
        cancel_video_sync_operation(teacher_id).await;
        cancel_video_sync_operation(other_id).await;
        assert!(matches!(
            teacher.await.unwrap(),
            VideoSyncItemResult::Cancelled
        ));
        assert!(matches!(
            other.await.unwrap(),
            VideoSyncItemResult::Cancelled
        ));
        assert!(shared_cache.cache.try_lock().is_ok());
        assert!(other_cache.cache.try_lock().is_ok());
    }

    #[tokio::test]
    async fn manifest_is_account_scoped_and_checks_the_recorded_file_snapshot() {
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let path = directory.0.join("测试.mp4");
        std::fs::write(&path, b"video").unwrap();
        let path = path.canonicalize().unwrap();
        let (size, modified_at) = local_snapshot(&path).unwrap();
        let file = SyncedAsset {
            asset: VideoAsset::video(2),
            target: VideoSyncTarget::Local,
            path: path.to_string_lossy().into_owned(),
            size,
            modified_at,
            needs_audio: true,
            source: "video-version".into(),
        };
        let data = directory.0.join("config");
        std::fs::create_dir(&data).unwrap();
        let key = "legacy:456";
        super::super::data::execute_request(
            data.clone(),
            "first",
            DataRequest::Put {
                category: Category::State,
                collection: MANIFEST.into(),
                key: key.into(),
                version: 1,
                value: serde_json::to_value([&file]).unwrap(),
                if_absent: false,
            },
        )
        .unwrap();
        let request = || DataRequest::Get {
            category: Category::State,
            collection: MANIFEST.into(),
            key: key.into(),
        };
        let restored =
            super::super::data::execute_request(data.clone(), "first", request()).unwrap();
        let files: Vec<SyncedAsset> = serde_json::from_value(restored["value"].clone()).unwrap();
        assert!(
            super::super::data::execute_request(data, "other", request())
                .unwrap()
                .is_null()
        );
        assert_eq!(files[0].local_path().as_deref(), Some(path.as_path()));
        std::fs::write(&path, b"changed file").unwrap();
        assert!(files[0].local_path().is_none());
        std::fs::remove_file(path).unwrap();
        assert!(files[0].local_path().is_none());
    }

    #[tokio::test]
    async fn keeps_conflicting_local_files_and_only_replaces_on_overwrite() {
        let dir = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let source = dir.0.join("source.mp4");
        let existing = dir.0.join("机位 1.mp4");
        std::fs::write(&source, b"new recording").unwrap();
        std::fs::write(&existing, b"previous").unwrap();
        let cancel = CancellationToken::new();
        assert!(sync_local_copy(
            &source,
            &dir.0,
            "机位 1.mp4",
            JBoxConflictStrategy::Ask,
            &cancel
        )
        .await
        .is_err());
        let renamed = sync_local_copy(
            &source,
            &dir.0,
            "机位 1.mp4",
            JBoxConflictStrategy::Rename,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(&renamed).unwrap(), b"new recording");
        assert_eq!(std::fs::read(&existing).unwrap(), b"previous");
        let replaced = sync_local_copy(
            &source,
            &dir.0,
            "机位 1.mp4",
            JBoxConflictStrategy::Overwrite,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(replaced, existing);
        assert_eq!(std::fs::read(&existing).unwrap(), b"new recording");
    }

    #[tokio::test]
    async fn validates_sync_roots_operations_and_transfer_permits() {
        let make_local = || {
            let mut req = plan_request(VideoSyncTarget::Local);
            req.settings.local_dir = std::env::temp_dir().to_string_lossy().into_owned();
            req
        };
        let mut request = make_local();
        request.settings.local_dir = "relative/path".into();
        assert!(request.root().is_err());

        assert!(make_local().root().is_ok());

        let mut empty_assets = make_local();
        empty_assets.assets.clear();
        assert!(empty_assets.root().is_err());

        let mut duplicate_assets = make_local();
        duplicate_assets.assets = vec![VideoAsset::video(1), VideoAsset::video(1)];
        assert!(duplicate_assets.root().is_err());

        let mut invalid_track = make_local();
        invalid_track.assets = vec![VideoAsset::video(0)];
        assert!(invalid_track.root().is_err());

        let mut duplicate_recordings = make_local();
        duplicate_recordings.recordings = vec![
            duplicate_recordings.recordings[0].clone(),
            duplicate_recordings.recordings[0].clone(),
        ];
        assert!(duplicate_recordings.root().is_err());

        let cancel = CancellationToken::new();
        assert!(acquire_video_sync_transfer(
            VideoAsset { kind: AssetKind::Ppt, track: 0 },
            &cancel
        )
        .await
        .unwrap()
        .is_none());
        let permit = acquire_video_sync_transfer(VideoAsset::video(1), &cancel)
            .await
            .unwrap();
        assert!(permit.is_some());
        drop(permit);
        cancel.cancel();
        assert!(matches!(
            acquire_video_sync_transfer(VideoAsset::video(1), &cancel).await,
            Err(AppError::VideoSyncCancelled)
        ));

        let op_id = Uuid::new_v4();
        let active = VideoSyncOperation::start(op_id).unwrap();
        assert!(VideoSyncOperation::start(op_id).is_err());
        drop(active);
        assert!(VideoSyncOperation::start(op_id).is_ok());
    }
}
