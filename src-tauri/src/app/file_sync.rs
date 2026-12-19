use super::{
    data::{self, Category, DataRequest},
    App,
};
use crate::{
    client::jbox::normalize_jbox_path,
    error::{AppError, Result},
    model::{
        ConfirmChunkUploadResult, Course, File, Folder, JBoxConflictStrategy, ProgressPayload,
    },
    utils::download::{course_cloud_directory, course_directory, course_file_path, display_path, relative_path, safe_name},
};
use futures::{stream, StreamExt, TryStreamExt};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs, io,
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const TARGETS: &str = "file-sync-targets";
const MANIFEST: &str = "file-sync-manifest";
const MY_FILES: &str = "我的Canvas文件";
static LOCAL_TRANSFERS: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
static MANIFEST_WRITES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static COPY_NAMES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn invalid(message: &str) -> AppError {
    io::Error::new(io::ErrorKind::InvalidInput, message).into()
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncTargetSettings {
    pub local_dir: Option<String>,
    pub cloud_dir: Option<String>,
    pub cloud_conflict_strategy: JBoxConflictStrategy,
    pub last_local_sync_at: Option<String>,
    pub last_cloud_sync_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTargets {
    pub settings: SyncTargetSettings,
    pub local_dir: String,
    pub cloud_dir: String,
    pub account: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncTarget {
    Local,
    Cloud,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputFormat {
    #[default]
    Original,
    Pdf,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopedFile {
    pub file: File,
    pub relative_folder: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlanRequest {
    pub course: Option<Course>,
    pub target: SyncTarget,
    pub folder_prefix: Option<String>,
    pub target_dir: Option<String>,
    pub selection: Option<SyncPlanSelection>,
    #[serde(default)]
    pub output_format: Option<OutputFormat>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlanSelection {
    files: Vec<ScopedFile>,
    folders: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSyncPlanRequest {
    pub courses: Vec<Course>,
    pub include_my_files: bool,
    pub target: SyncTarget,
    pub output_format: Option<OutputFormat>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSyncPlan {
    account: String,
    scopes: Vec<GlobalSyncScopePlan>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GlobalSyncScopePlan {
    scope_key: String,
    label: String,
    course: Option<Course>,
    plan: Option<SyncPlan>,
    error: Option<String>,

}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum PlanStatus {
    New,
    RemoteUpdated,
    Conflict,
    #[serde(rename = "up_to_date")]
    Synced,
    Unavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlanItem {
    #[serde(flatten)]
    entry: ScopedFile,
    output_format: OutputFormat,
    output_name: String,
    status: PlanStatus,
    reason: String,
    legacy_path: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedFile {
    key: String,
    name: String,
    relative_folder: String,
    size: u64,
    mtime_ms: i64,
    path: String,
    can_delete: bool,
    folder_prefix: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPlan {
    target_dir: String,
    items: Vec<SyncPlanItem>,
    remote_removed: Vec<RemovedFile>,
    cloud_conflict_strategy: JBoxConflictStrategy,
}

#[derive(Default)]
pub struct DownloadDestination {
    pub target_dir: Option<String>,
    pub override_name: Option<String>,
    pub save_path: Option<String>,
    pub account: Option<String>,
    pub keep_both: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncRecord {
    pub course: Option<Course>,
    pub root_dir: String,
    pub relative_folder: String,
    pub account: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalStatus {
    id: i64,
    uuid: String,
    status: &'static str,
    path: Option<String>,
    cloud_synced: bool,
    cloud_outdated: bool,
    cloud_path: Option<String>,
    legacy: bool,
    local_formats: Vec<LocalFormatStatus>,
    cloud_formats: Vec<CloudFormatStatus>,
    primary_local_format: Option<OutputFormat>,
    primary_cloud_format: Option<OutputFormat>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalFormatStatus {
    format: OutputFormat,
    status: &'static str,
    path: String,
    legacy: bool,
    preview_cached: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudFormatStatus {
    format: OutputFormat,
    outdated: bool,
    path: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Fingerprint {
    size: Option<u64>,
    mtime_ms: Option<i64>,
    crc64: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ManifestFile {
    file_id: i64,
    uuid: String,
    display_name: String,
    relative_folder: String,
    output_name: String,
    output_format: OutputFormat,
    remote_size: u64,
    remote_modified_at: Option<String>,
    remote_updated_at: Option<String>,
    fingerprint: Fingerprint,
    synced_at: String,
    #[serde(default)]
    explicit_path: Option<String>,
    #[serde(default)]
    external: bool,
}

impl ManifestFile {
    fn new(
        file: &File,
        folder: String,
        name: String,
        output_format: OutputFormat,
        fingerprint: Fingerprint,
    ) -> Self {
        Self {
            file_id: file.id,
            uuid: file.uuid.clone(),
            display_name: file_name(file).to_owned(),
            relative_folder: folder,
            output_name: name,
            output_format,
            remote_size: file.size,
            remote_modified_at: file.modified_at.clone(),
            remote_updated_at: file.updated_at.clone(),
            fingerprint,
            synced_at: chrono::Utc::now().to_rfc3339(),
            explicit_path: None,
            external: file.folder_id <= 0,
        }
    }

    fn sync_time(&self) -> Option<chrono::DateTime<chrono::FixedOffset>> {
        chrono::DateTime::parse_from_rfc3339(&self.synced_at).ok()
    }

    fn remote_changed(&self, file: &File) -> bool {
        self.uuid != file.uuid
            || self.remote_size != file.size
            || self.remote_modified_at != file.modified_at
            || self.remote_updated_at != file.updated_at
            || self.display_name != file_name(file)
    }
}

type Manifest = BTreeMap<String, ManifestFile>;

#[derive(Clone)]
struct SyncStore {
    config: PathBuf,
    account: String,
    scope: String,
    save_dir: PathBuf,
    token: String,
}

impl SyncStore {
    async fn read<T: DeserializeOwned + Send>(
        &self,
        collection: &str,
        key: &str,
    ) -> Result<Option<T>> {
        let config = self.config.clone();
        let account = self.account.clone();
        let request = DataRequest::Get {
            category: Category::State,
            collection: collection.into(),
            key: key.into(),
        };
        let value =
            tokio::task::spawn_blocking(move || data::execute_request(config, &account, request))
                .await??;
        if value.is_null() {
            return Ok(None);
        }
        Ok(Some(serde_json::from_value(value["value"].clone())?))
    }

    async fn write(&self, collection: &str, key: &str, value: &impl Serialize) -> Result<()> {
        let config = self.config.clone();
        let account = self.account.clone();
        let request = DataRequest::Put {
            category: Category::State,
            collection: collection.into(),
            key: key.into(),
            version: 1,
            value: serde_json::to_value(value)?,
            if_absent: false,
        };
        tokio::task::spawn_blocking(move || data::execute_request(config, &account, request))
            .await??;
        Ok(())
    }

    async fn settings(&self) -> Result<SyncTargetSettings> {
        Ok(self.read(TARGETS, &self.scope).await?.unwrap_or_default())
    }

    fn manifest_key(&self, target: SyncTarget, root: &str) -> String {
        let normalized = if target == SyncTarget::Local {
            let root = display_path(&Path::new(root).components().collect::<PathBuf>());
            if cfg!(windows) {
                root.to_lowercase()
            } else {
                root
            }
        } else {
            root.to_owned()
        };
        serde_json::json!([self.scope, target, normalized]).to_string()
    }

    async fn manifest(&self, target: SyncTarget, root: &str) -> Result<Manifest> {
        Ok(self
            .read(MANIFEST, &self.manifest_key(target, root))
            .await?
            .unwrap_or_default())
    }

    async fn record(&self, target: SyncTarget, root: &str, entry: ManifestFile) -> Result<()> {
        let _write = MANIFEST_WRITES.lock().await;
        let key = self.manifest_key(target, root);
        let mut manifest: Manifest = self.read(MANIFEST, &key).await?.unwrap_or_default();
        let timestamp = entry.synced_at.clone();
        let file = file_key(
            entry.file_id,
            &entry.uuid,
            entry.output_format,
            entry.external,
        );
        let file = entry
            .explicit_path
            .as_ref()
            .map_or(file.clone(), |path| format!("{file}:{path}"));
        manifest.insert(file, entry);
        self.write(MANIFEST, &key, &manifest).await?;
        let mut settings = self.settings().await?;
        match target {
            SyncTarget::Local => settings.last_local_sync_at = Some(timestamp),
            SyncTarget::Cloud => settings.last_cloud_sync_at = Some(timestamp),
        }
        self.write(TARGETS, &self.scope, &settings).await
    }

    fn targets(&self, course: Option<&Course>, settings: SyncTargetSettings) -> SyncTargets {
        let local_dir = display_path(&match course {
            Some(course) => course_directory(&self.save_dir, &course.into()).join("课件"),
            None => self.save_dir.join(MY_FILES),
        });
        let cloud_dir = match course {
            Some(course) => course_cloud_directory(&course.into(), "课件"),
            None => format!("Canvas/{MY_FILES}"),
        };
        SyncTargets {
            settings,
            local_dir,
            cloud_dir,
            account: self.account.clone(),
        }
    }
}

fn absolute(path: &str) -> Result<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err(invalid("请选择绝对路径，且路径不能包含上级目录"));
    }
    Ok(path.components().collect())
}

fn normalized_folder(folder: &str) -> Result<String> {
    Ok(relative_path(folder)?.to_string_lossy().replace('\\', "/"))
}

fn joined(root: &str, name: &str) -> String {
    match (root.is_empty(), name.is_empty()) {
        (true, _) => name.to_owned(),
        (_, true) => root.to_owned(),
        _ => format!("{root}/{name}"),
    }
}

fn in_scope(folder: &str, prefix: &str) -> bool {
    prefix.is_empty()
        || folder == prefix
        || folder
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn file_name(file: &File) -> &str {
    if file.display_name.is_empty() {
        &file.filename
    } else {
        &file.display_name
    }
}

fn file_key(id: i64, uuid: &str, format: OutputFormat, external: bool) -> String {
    if external {
        format!("external:{id}:{uuid}:{format:?}")
    } else {
        format!("{id}:{format:?}")
    }
}

fn output_name(file: &File, requested: OutputFormat) -> (String, OutputFormat) {
    let name = safe_name(file_name(file));
    let extension = Path::new(&name)
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default();
    if requested == OutputFormat::Pdf
        && matches!(
            extension.to_ascii_lowercase().as_str(),
            "doc" | "docx" | "ppt" | "pptx"
        )
    {
        (
            Path::new(&name)
                .with_extension("pdf")
                .to_string_lossy()
                .into_owned(),
            OutputFormat::Pdf,
        )
    } else {
        (name, OutputFormat::Original)
    }
}

fn folder_paths(folders: &[Folder]) -> HashMap<i64, String> {
    let by_id: HashMap<_, _> = folders.iter().map(|folder| (folder.id, folder)).collect();
    folders
        .iter()
        .map(|folder| {
            let mut parts = Vec::new();
            let mut visited = HashSet::new();
            let mut node = Some(folder);
            while let Some(current) = node.filter(|node| visited.insert(node.id)) {
                let Some(parent) = current.parent_folder_id else {
                    break;
                };
                parts.push(safe_name(&current.name));
                node = by_id.get(&parent).copied();
            }
            parts.reverse();
            (folder.id, parts.join("/"))
        })
        .collect()
}

fn millis(time: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(time)
        .ok()
        .map(|date| date.timestamp_millis())
}

fn local_fingerprint(path: &Path) -> Option<Fingerprint> {
    fingerprint_from_metadata(&fs::metadata(path).ok()?)
}

fn fingerprint_from_metadata(meta: &fs::Metadata) -> Option<Fingerprint> {
    if !meta.is_file() {
        return None;
    }
    let mtime_ms = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok();
    Some(Fingerprint {
        size: Some(meta.len()),
        mtime_ms,
        crc64: None,
    })
}

fn recorded_local_path(root: &Path, legacy: Option<(&Path, &Course)>, record: &ManifestFile) -> Result<PathBuf> {
    if let Some(path) = record.explicit_path.as_deref() {
        return absolute(path);
    }
    local_path(root, legacy, &record.relative_folder, &record.output_name)
}

fn clean_preview_fingerprint(saved: &Fingerprint, current: &Fingerprint) -> bool {
    use crate::client::basic::PREVIEW_FILE_LIMIT;
    saved.size.is_some_and(|size| size <= PREVIEW_FILE_LIMIT as u64)
        && saved.mtime_ms.is_some()
        && saved == current
}

fn read_clean_preview(path: &Path, saved: &Fingerprint) -> Result<Vec<u8>> {
    use crate::client::basic::PREVIEW_FILE_LIMIT;
    use std::io::Read;
    let mut file = fs::File::open(path)?;
    let is_clean = |file: &fs::File| -> Result<bool> {
        Ok(fingerprint_from_metadata(&file.metadata()?)
            .is_some_and(|current| clean_preview_fingerprint(saved, &current)))
    };
    if !is_clean(&file)? {
        return Err(invalid("本地文件已更改或超出预览大小限制"));
    }
    let mut bytes = Vec::with_capacity(saved.size.unwrap_or(0) as usize);
    (&mut file).take(PREVIEW_FILE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    if Some(bytes.len() as u64) != saved.size || !is_clean(&file)? {
        return Err(invalid("读取期间本地文件已更改"));
    }
    Ok(bytes)
}

fn target_changed(previous: &Fingerprint, current: &Fingerprint) -> bool {
    previous.size.zip(current.size).is_some_and(|(a, b)| a != b)
        || previous
            .mtime_ms
            .zip(current.mtime_ms)
            .is_some_and(|(a, b)| a != b)
        || previous
            .crc64
            .as_ref()
            .zip(current.crc64.as_ref())
            .is_some_and(|(a, b)| a != b)
}

fn remote_modified(file: &File) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    [file.modified_at.as_deref(), file.updated_at.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(|time| chrono::DateTime::parse_from_rfc3339(time).ok())
        .max()
}

fn size_label(size: Option<u64>) -> String {
    match size {
        Some(size) if size >= 1_048_576 => format!("{:.1} MB", size as f64 / 1_048_576.0),
        Some(size) if size >= 1_024 => format!("{:.1} KB", size as f64 / 1_024.0),
        Some(size) => format!("{size} B"),
        None => "未知".into(),
    }
}

fn time_label(time: i64) -> String {
    chrono::DateTime::from_timestamp_millis(time)
        .map(|date| date.format("%Y-%m-%d %H:%M:%S UTC").to_string())
        .unwrap_or_else(|| "未知".into())
}

fn describe_changes(label: &str, previous: &Fingerprint, current: &Fingerprint) -> Vec<String> {
    let mut details = Vec::new();
    if previous.size != current.size {
        details.push(format!(
            "{label}大小：{} → {}",
            size_label(previous.size),
            size_label(current.size)
        ));
    }
    if let Some((before, after)) = previous.mtime_ms.zip(current.mtime_ms).filter(|(a, b)| a != b) {
        details.push(format!("{label}修改时间：{} → {}", time_label(before), time_label(after)));
    }
    details
}

fn classify(
    file: &File,
    format: OutputFormat,
    baseline: Option<&ManifestFile>,
    current: Option<&Fingerprint>,
) -> (PlanStatus, String) {
    use PlanStatus::*;
    if file.url.is_empty() {
        return (Unavailable, "Canvas 未提供下载链接".into());
    }
    let Some(current) = current else {
        return (New, "目标目录中没有此文件".into());
    };
    let remote_time = remote_modified(file).map(|date| date.timestamp_millis());
    if let Some(baseline) = baseline {
        let remote_changed = baseline.remote_changed(file);
        let local_changed = target_changed(&baseline.fingerprint, current);
        let (status, reason) = match (remote_changed, local_changed) {
            (true, true) => (Conflict, "Canvas 和目标文件均已更改"),
            (true, false) => (RemoteUpdated, "Canvas 文件较上次同步有更新"),
            (false, true) => (Synced, "目标文件已修改，Canvas 文件无更新"),
            (false, false) => (Synced, "Canvas 和目标文件均无更新"),
        };
        let mut details = vec![reason.to_owned()];
        if remote_changed {
            let previous_time = [
                baseline.remote_modified_at.as_deref(),
                baseline.remote_updated_at.as_deref(),
            ].into_iter().flatten().filter_map(millis).max();
            details.extend(describe_changes(
                "Canvas ",
                &Fingerprint { size: Some(baseline.remote_size), mtime_ms: previous_time, crc64: None },
                &Fingerprint { size: Some(file.size), mtime_ms: remote_time, crc64: None },
            ));
        }
        if local_changed {
            details.extend(describe_changes("目标", &baseline.fingerprint, current));
        }
        return (status, details.join("；"));
    }
    let mut details = Vec::new();
    let times = remote_time.zip(current.mtime_ms);
    let remote_newer = times.is_some_and(|(remote, dest)| remote.saturating_sub(dest) > 2000);
    if remote_newer {
        let (remote, dest) = times.unwrap();
        details.push(format!("Canvas 修改时间较新：Canvas {} / 目标 {}", time_label(remote), time_label(dest)));
    }
    // A converted PDF has a different byte size from the Canvas Office file.
    if format == OutputFormat::Pdf && !remote_newer {
        return (Synced, "目标 PDF 已存在（首次匹配）".into());
    }
    let size_matches = format == OutputFormat::Pdf || current.size == Some(file.size);
    if !size_matches {
        details.push(format!("大小不同：Canvas {} / 目标 {}", size_label(Some(file.size)), size_label(current.size)));
    }
    let status = match (remote_newer, size_matches) {
        (true, _) => RemoteUpdated,
        (false, false) => Conflict,
        (false, true) => return (Synced, "目标文件大小一致（首次匹配）".into()),
    };
    details.push("缺少同步记录".into());
    (status, details.join("，"))
}

fn local_format_status(
    file: &File,
    format: OutputFormat,
    record: Option<&ManifestFile>,
    fingerprint: &Fingerprint,
) -> &'static str {
    if let Some(record) = record {
        return match (record.remote_changed(file), target_changed(&record.fingerprint, fingerprint)) {
            (true, true) => "conflict",
            (true, false) => "remote_updated",
            (false, true) => "local_modified",
            (false, false) => "synced",
        };
    }
    match classify(file, format, None, Some(fingerprint)).0 {
        PlanStatus::RemoteUpdated => "remote_updated",
        PlanStatus::Conflict => "conflict",
        _ => "synced",
    }
}

fn local_path(
    root: &Path,
    legacy: Option<(&Path, &Course)>,
    folder: &str,
    name: &str,
) -> Result<PathBuf> {
    let path = root.join(relative_path(folder)?).join(safe_name(name));
    if let Some((save_dir, course)) = legacy {
        if !path.exists() {
            return Ok(course_file_path(save_dir, course, folder, name)?);
        }
    }
    Ok(path)
}

fn copy_name(name: &str, suffix: &str) -> String {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|part| part.to_str())
        .unwrap_or(name);
    let ext = path.extension().and_then(|part| part.to_str());
    match ext {
        Some(ext) => format!("{stem} ({suffix}).{ext}"),
        None => format!("{stem} ({suffix})"),
    }
}

struct CopyReservation(Option<PathBuf>);

impl CopyReservation {
    fn reserve(parent: &Path, name: &str) -> io::Result<Self> {
        let _lock = COPY_NAMES.lock().unwrap_or_else(|error| error.into_inner());
        for number in 1.. {
            let suffix = if number == 1 { "Canvas更新".to_owned() } else { format!("Canvas更新 {number}") };
            let path = parent.join(copy_name(name, &suffix));
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(Self(Some(path))),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        unreachable!()
    }
}

impl Drop for CopyReservation {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

fn same_local_path(a: &Path, b: &Path) -> bool {
    let left = display_path(a);
    let right = display_path(b);
    if cfg!(windows) {
        left.eq_ignore_ascii_case(&right)
    } else {
        left == right
    }
}

pub(crate) fn write_atomic_bytes(path: &Path, content: &[u8]) -> io::Result<()> {
    let temporary = path.with_file_name(format!(".{}.part", uuid::Uuid::new_v4()));
    let result = fs::write(&temporary, content).and_then(|_| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

impl App {
    async fn sync_store(
        &self,
        course: Option<&Course>,
        expected: Option<&str>,
    ) -> Result<SyncStore> {
        let _account_change = crate::external_agent::ACCOUNT_CHANGE.read().await;
        let account = self.current_account.read().await;
        let name = serde_json::to_value(&*account)?
            .as_str()
            .unwrap_or_default()
            .to_owned();
        if expected.is_some_and(|expected| expected != name) {
            return Err(invalid("账号已切换，请重新创建文件任务"));
        }
        let config = self.config.read().await;
        Ok(SyncStore {
            config: PathBuf::from(Self::config_dir()?),
            account: name,
            scope: course.map_or_else(|| "my".into(), |course| format!("course:{}", course.id)),
            save_dir: PathBuf::from(&config.save_path),
            token: config.token.clone(),
        })
    }

    pub async fn get_file_sync_targets(&self, course: Option<&Course>) -> Result<SyncTargets> {
        let store = self.sync_store(course, None).await?;
        Ok(store.targets(course, store.settings().await?))
    }

    pub async fn set_file_sync_targets(
        &self,
        course: Option<&Course>,
        account: Option<&str>,
        settings: SyncTargetSettings,
    ) -> Result<SyncTargets> {
        let store = self.sync_store(course, account).await?;
        let _write = MANIFEST_WRITES.lock().await;
        let mut current = store.settings().await?;
        current.cloud_conflict_strategy = settings.cloud_conflict_strategy;
        store.write(TARGETS, &store.scope, &current).await?;
        Ok(store.targets(course, current))
    }

    async fn scoped_files(&self, course_id: Option<i64>, token: &str) -> Result<Vec<ScopedFile>> {
        let (folders, files) = if let Some(course_id) = course_id {
            tokio::try_join!(
                self.client.list_course_folders(course_id, token),
                self.client.list_course_files(course_id, token)
            )?
        } else {
            let folders = self.client.list_my_folders(token).await?;
            let pending: Vec<_> = folders
                .iter()
                .map(|folder| self.client.list_folder_files(folder.id, token))
                .collect();
            let files = stream::iter(pending)
                .buffer_unordered(6)
                .try_collect::<Vec<_>>()
                .await?
                .into_iter()
                .flatten()
                .collect();
            (folders, files)
        };
        let paths = folder_paths(&folders);
        let mut seen = HashSet::new();
        let mut result = Vec::new();
        for file in files {
            if !seen.insert((file.id, file.uuid.clone())) {
                continue;
            }
            let relative_folder = paths.get(&file.folder_id).cloned().unwrap_or_default();
            result.push(ScopedFile {
                file,
                relative_folder,
            });
        }
        result.sort_by(|a, b| {
            (&a.relative_folder, file_name(&a.file), a.file.id).cmp(&(
                &b.relative_folder,
                file_name(&b.file),
                b.file.id,
            ))
        });
        Ok(result)
    }

    pub async fn list_scope_files(
        &self,
        course_id: Option<i64>,
        folder_prefix: Option<&str>,
    ) -> Result<Vec<ScopedFile>> {
        let token = self.config.read().await.token.clone();
        let prefix = normalized_folder(folder_prefix.unwrap_or_default())?;
        Ok(self
            .scoped_files(course_id, &token)
            .await?
            .into_iter()
            .filter(|entry| in_scope(&entry.relative_folder, &prefix))
            .collect())
    }

    pub async fn sync_course_files(&self, course: &Course) -> Result<Vec<File>> {
        let plan = self
            .plan_files_sync(SyncPlanRequest {
                course: Some(course.clone()),
                target: SyncTarget::Local,
                folder_prefix: None,
                target_dir: None,
                selection: None,
                output_format: Some(OutputFormat::Original),
            })
            .await?;
        Ok(plan
            .items
            .into_iter()
            .filter(|item| item.status == PlanStatus::New)
            .map(|item| item.entry.file)
            .collect())
    }

    pub async fn plan_files_sync(&self, request: SyncPlanRequest) -> Result<SyncPlan> {
        let store = self.sync_store(request.course.as_ref(), None).await?;
        self.plan_with_store(request, &store).await
    }

    pub async fn plan_global_files_sync(&self, request: GlobalSyncPlanRequest) -> Result<GlobalSyncPlan> {
        let store = self.sync_store(None, None).await?;
        Ok(self.plan_global_with_store(request, &store).await)
    }

    async fn plan_global_with_store(&self, request: GlobalSyncPlanRequest, store: &SyncStore) -> GlobalSyncPlan {
        let GlobalSyncPlanRequest { courses, include_my_files, target, output_format } = request;
        let output_format = Some(output_format.unwrap_or(OutputFormat::Original));
        let mut seen = HashSet::new();
        let courses = courses.into_iter().filter(|course| seen.insert(course.id)).map(Some)
            .chain(include_my_files.then_some(None));
        let mut scopes: Vec<_> = stream::iter(courses.enumerate())
            .map(|(index, course)| async move {
                let scope_key = course.as_ref().map_or_else(|| "my".into(), |course| format!("course:{}", course.id));
                let label = course.as_ref().map_or_else(|| MY_FILES.into(), |course| course.name.clone());
                let store = SyncStore { scope: scope_key.clone(), ..store.clone() };
                let result = self.plan_with_store(SyncPlanRequest {
                    course: course.clone(), target, folder_prefix: None, target_dir: None, selection: None, output_format,
                }, &store).await;
                let (plan, error) = match result {
                    Ok(plan) => (Some(plan), None),
                    Err(error) => (None, Some(error.to_string())),
                };
                (index, GlobalSyncScopePlan { scope_key, label, course, plan, error })
            })
            .buffer_unordered(4)
            .collect()
            .await;
        scopes.sort_by_key(|(index, _)| *index);
        GlobalSyncPlan { account: store.account.clone(), scopes: scopes.into_iter().map(|(_, scope)| scope).collect() }
    }

    async fn plan_with_store(
        &self,
        request: SyncPlanRequest,
        store: &SyncStore,
    ) -> Result<SyncPlan> {
        let course = request.course.as_ref();
        let targets = store.targets(course, store.settings().await?);
        let prefix = normalized_folder(request.folder_prefix.as_deref().unwrap_or_default())?;
        let target = request.target;
        let format = request.output_format.unwrap_or(OutputFormat::Original);
        let root = match target {
            SyncTarget::Local => display_path(&absolute(
                request.target_dir.as_deref().unwrap_or(&targets.local_dir),
            )?),
            SyncTarget::Cloud => {
                normalize_jbox_path(request.target_dir.as_deref().unwrap_or(&targets.cloud_dir))?
            }
        };
        let legacy = course
            .filter(|_| {
                target == SyncTarget::Local
                    && same_local_path(Path::new(&root), Path::new(&targets.local_dir))
            })
            .map(|course| (store.save_dir.as_path(), course));
        let manifest = store.manifest(target, &root).await?;
        let files = self
            .scoped_files(course.map(|course| course.id), &store.token)
            .await?;
        let scoped = request.selection.is_some();
        let entries = if let Some(selection) = request.selection {
            let folders = selection.folders.iter().map(|folder| normalized_folder(folder))
                .collect::<Result<Vec<_>>>()?;
            let mut selected: HashMap<_, _> = selection.files.into_iter()
                .map(|entry| ((entry.file.id, entry.file.uuid.clone()), entry))
                .collect();
            let mut entries: Vec<_> = files.into_iter().filter(|entry| {
                in_scope(&entry.relative_folder, &prefix) &&
                    (selected.remove(&(entry.file.id, entry.file.uuid.clone())).is_some() ||
                        folders.iter().any(|folder| in_scope(&entry.relative_folder, folder)))
            }).collect();
            for (_, mut entry) in selected {
                entry.relative_folder = normalized_folder(&entry.relative_folder)?;
                if !in_scope(&entry.relative_folder, &prefix) {
                    continue;
                }
                // Keep explicitly selected external files. A missing Canvas file is shown as unavailable.
                if entry.file.folder_id > 0 {
                    entry.file.url.clear();
                }
                entries.push(entry);
            }
            entries.sort_by(|a, b| (&a.relative_folder, file_name(&a.file), a.file.id)
                .cmp(&(&b.relative_folder, file_name(&b.file), b.file.id)));
            entries
        } else {
            files.into_iter().filter(|entry| in_scope(&entry.relative_folder, &prefix)).collect()
        };
        let remote: HashSet<_> = entries.iter().map(|entry| entry.file.id).collect();
        let cloud = if target == SyncTarget::Cloud {
            let dirs: BTreeSet<_> = entries
                .iter()
                .filter(|entry| !entry.file.url.is_empty())
                .map(|entry| entry.relative_folder.clone())
                .collect();
            let pending: Vec<_> = dirs
                .into_iter()
                .map(|dir| {
                    let path = joined(&root, &dir);
                    async move {
                        Ok::<_, AppError>((
                            dir,
                            self.list_jbox_directory_for_sync(&path, &store.account)
                                .await?,
                        ))
                    }
                })
                .collect();
            stream::iter(pending)
                .buffer_unordered(4)
                .try_collect::<HashMap<_, _>>()
                .await?
        } else {
            HashMap::new()
        };
        let mut items = Vec::new();
        let mut destinations = HashSet::new();
        for entry in entries {
            let file = &entry.file;
            let (mut name, format) = output_name(file, format);
            let baseline = manifest
                .get(&file_key(file.id, &file.uuid, format, file.folder_id <= 0))
                .filter(|record| {
                    record.relative_folder == entry.relative_folder
                        && record.display_name == file_name(file)
                        && record.explicit_path.is_none()
                });
            if let Some(record) = baseline {
                name = record.output_name.clone();
            }
            let mut destination = joined(&entry.relative_folder, &name);
            if target == SyncTarget::Local && cfg!(windows) {
                destination = destination.to_lowercase();
            }
            if !destinations.insert(destination) {
                name = copy_name(&name, &format!("Canvas {}", file.id));
            }
            let mut legacy_path = None;
            let fingerprint = match target {
                SyncTarget::Local => {
                    let path = local_path(Path::new(&root), legacy, &entry.relative_folder, &name)?;
                    let fingerprint = local_fingerprint(&path);
                    if fingerprint.is_some() && !path.starts_with(Path::new(&root)) {
                        legacy_path = Some(display_path(&path));
                    }
                    fingerprint
                }
                SyncTarget::Cloud => cloud
                    .get(entry.relative_folder.as_str())
                    .into_iter()
                    .flatten()
                    .find(|item| item.name == name)
                    .map(|item| Fingerprint {
                        size: item.size,
                        mtime_ms: item.modification_time.as_deref().and_then(millis),
                        crc64: item.crc64.clone(),
                    }),
            };
            // Keep an untracked PDF protected from automatic replacement by a sync plan.
            let (status, reason) = if format == OutputFormat::Pdf
                && baseline.is_none()
                && fingerprint.is_some()
                && !file.url.is_empty()
            {
                (PlanStatus::Conflict, "目标 PDF 已存在，缺少同步记录".into())
            } else {
                classify(file, format, baseline, fingerprint.as_ref())
            };
            items.push(SyncPlanItem {
                entry,
                output_name: name,
                output_format: format,
                status,
                reason,
                legacy_path,
            });
        }
        let mut remote_removed = Vec::new();
        if target == SyncTarget::Local && !scoped {
            for (key, record) in manifest {
                if record.external
                    || remote.contains(&record.file_id)
                    || !in_scope(&record.relative_folder, &prefix)
                    || record.explicit_path.is_some()
                {
                    continue;
                }
                let path = local_path(
                    Path::new(&root),
                    legacy,
                    &record.relative_folder,
                    &record.output_name,
                )?;
                if let Some(Fingerprint {
                    size: Some(size),
                    mtime_ms: Some(mtime_ms),
                    ..
                }) = local_fingerprint(&path)
                {
                    remote_removed.push(RemovedFile {
                        key,
                        name: record.output_name,
                        relative_folder: record.relative_folder,
                        size,
                        mtime_ms,
                        can_delete: path.starts_with(Path::new(&root))
                            && root == targets.local_dir
                            && super::downloads::ordinary_path(&path).is_ok(),
                        path: display_path(&path),
                        folder_prefix: prefix.clone(),
                    });
                }
            }
        }
        Ok(SyncPlan {
            target_dir: root,
            items,
            remote_removed,
            cloud_conflict_strategy: targets.settings.cloud_conflict_strategy,
        })
    }
}

impl App {
    pub async fn download_scoped_file<F: Fn(ProgressPayload) + Send>(
        &self,
        file: &File,
        course: Option<&Course>,
        folder: &str,
        format: OutputFormat,
        destination: DownloadDestination,
        progress: F,
    ) -> Result<String> {
        let store = self
            .sync_store(course, destination.account.as_deref())
            .await?;
        self.download_with_store(&store, file, course, folder, format, destination, progress)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_with_store<F: Fn(ProgressPayload) + Send>(
        &self,
        store: &SyncStore,
        file: &File,
        course: Option<&Course>,
        folder: &str,
        format: OutputFormat,
        destination: DownloadDestination,
        progress: F,
    ) -> Result<String> {
        if file.url.is_empty() {
            return Err(invalid("Canvas 未提供下载链接"));
        }
        let _transfer = LOCAL_TRANSFERS.read().await;
        let output = self.download_output_for(&store.account, &store.config)?;
        let targets = store.targets(course, store.settings().await?);

        let explicit = destination.save_path.as_deref().map(absolute).transpose()?;
        let root = match absolute(
            destination
                .target_dir
                .as_deref()
                .unwrap_or(&targets.local_dir),
        ) {
            Ok(root) => root,
            Err(error) => explicit
                .as_deref()
                .and_then(Path::parent)
                .map(Path::to_path_buf)
                .ok_or(error)?,
        };
        let legacy = course
            .filter(|_| same_local_path(&root, Path::new(&targets.local_dir)))
            .map(|course| (store.save_dir.as_path(), course));
        let folder = normalized_folder(folder)?;
        let (default_name, actual_format) = output_name(file, format);
        if actual_format != format {
            return Err(AppError::UnsupportedFileExtensionError(
                file_name(file).to_owned(),
            ));
        }
        let name = safe_name(
            destination
                .override_name
                .as_deref()
                .unwrap_or(&default_name),
        );
        let expected_path = local_path(&root, legacy, &folder, &name)?;
        let path = explicit.unwrap_or_else(|| expected_path.clone());
        let parent = path
            .parent()
            .ok_or_else(|| invalid("选择的路径没有父目录"))?;
        fs::create_dir_all(parent)?;
        let mut reservation = if destination.keep_both {
            CopyReservation::reserve(parent, &name)?
        } else {
            CopyReservation(None)
        };
        let path = reservation.0.clone().unwrap_or(path);
        if format == OutputFormat::Pdf {
            let mut source = file.clone();
            source.display_name = file_name(file).to_owned();
            let (_, bytes) = self
                .convert_office_file_to_pdf_with_token(&source, &store.token)
                .await?;
            write_atomic_bytes(&path, &bytes)?;
        } else {
            self.client
                .download_file_to_path(file, &store.token, &path, progress)
                .await?;
        }
        reservation.0 = None;
        if let Some(modified) = remote_modified(file) {
            let _ = fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .and_then(|output| output.set_modified(SystemTime::from(modified)));
        }
        output.register(&path).await?;
        let fingerprint =
            local_fingerprint(&path).ok_or_else(|| invalid("无法读取下载文件的属性"))?;
        let name = path
            .file_name()
            .ok_or_else(|| invalid("请选择文件名"))?
            .to_string_lossy()
            .into_owned();
        let mut entry = ManifestFile::new(file, folder, name, format, fingerprint);
        if destination.save_path.is_some() && !same_local_path(&path, &expected_path) {
            entry.explicit_path = Some(display_path(&path));
        }
        store
            .record(SyncTarget::Local, &display_path(&root), entry)
            .await?;
        Ok(display_path(&path))
    }

    pub async fn prepare_sync_target_dir(
        &self,
        course: Option<&Course>,
        folder: &str,
        target_dir: Option<&str>,
    ) -> Result<String> {
        let targets = self.get_file_sync_targets(course).await?;
        let path = absolute(target_dir.unwrap_or(&targets.local_dir))?.join(relative_path(folder)?);
        fs::create_dir_all(&path)?;
        Ok(display_path(&path))
    }

    pub async fn open_sync_target_dir(
        &self,
        course: Option<&Course>,
        folder: &str,
        target_dir: Option<&str>,
    ) -> Result<()> {
        let path = self
            .prepare_sync_target_dir(course, folder, target_dir)
            .await?;
        self.open_local_path(&path)
    }

    pub async fn open_scoped_file(
        &self,
        course: Option<&Course>,
        folder: &str,
        name: &str,
        target_dir: Option<&str>,
        reveal: bool,
    ) -> Result<()> {
        let store = self.sync_store(course, None).await?;
        let targets = store.targets(course, store.settings().await?);
        let root = absolute(target_dir.unwrap_or(&targets.local_dir))?;
        let legacy = course
            .filter(|_| same_local_path(&root, Path::new(&targets.local_dir)))
            .map(|course| (store.save_dir.as_path(), course));
        let path = local_path(&root, legacy, folder, name)?;
        let path = display_path(&path);
        if reveal {
            self.reveal_local_path(&path).await
        } else {
            self.open_local_path(&path)
        }
    }

    pub async fn read_synced_file_preview(
        &self,
        course: Option<&Course>,
        file: &File,
        format: OutputFormat,
        convert: bool,
    ) -> Result<Vec<u8>> {
        let store = self.sync_store(course, None).await?;
        let targets = store.targets(course, store.settings().await?);
        let root = absolute(&targets.local_dir)?;
        let manifest = store.manifest(SyncTarget::Local, &targets.local_dir).await?;
        let record = manifest.get(&file_key(file.id, &file.uuid, format, file.folder_id <= 0))
            .filter(|record| !record.remote_changed(file))
            .ok_or_else(|| invalid("文件没有可用的本地缓存"))?;
        let legacy = course.map(|course| (store.save_dir.as_path(), course));
        let path = recorded_local_path(&root, legacy, record)?;
        let fingerprint = record.fingerprint.clone();
        let bytes = tokio::task::spawn_blocking(move || read_clean_preview(&path, &fingerprint)).await??;
        if convert && format == OutputFormat::Original {
            return Self::convert_preview_bytes(&file.display_name, bytes).await;
        }
        Ok(bytes)
    }

    pub async fn inspect_files_local_status(
        &self,
        course: Option<&Course>,
        files: Vec<ScopedFile>,
        target_dir: Option<&str>,
    ) -> Result<Vec<LocalStatus>> {
        let store = self.sync_store(course, None).await?;
        Self::inspect_status_with_store(&store, course, files, target_dir).await
    }

    async fn inspect_status_with_store(
        store: &SyncStore,
        course: Option<&Course>,
        files: Vec<ScopedFile>,
        target_dir: Option<&str>,
    ) -> Result<Vec<LocalStatus>> {
        let targets = store.targets(course, store.settings().await?);
        let root = absolute(target_dir.unwrap_or(&targets.local_dir))?;
        let legacy = course
            .filter(|_| same_local_path(&root, Path::new(&targets.local_dir)))
            .map(|course| (store.save_dir.as_path(), course));
        let local = store
            .manifest(SyncTarget::Local, &display_path(&root))
            .await?;
        let cloud = store
            .manifest(SyncTarget::Cloud, &targets.cloud_dir)
            .await?;
        files
            .into_iter()
            .map(|entry| {
                let file = entry.file;
                let mut local_formats = Vec::new();
                let mut cloud_formats = Vec::new();
                let mut primary_local = None;
                let mut primary_cloud = None;
                for format in [OutputFormat::Original, OutputFormat::Pdf] {
                    let key = file_key(file.id, &file.uuid, format, file.folder_id <= 0);
                    if let Some(record) = cloud.get(&key) {
                        let directory = joined(&targets.cloud_dir, &record.relative_folder);
                        let path = normalize_jbox_path(&joined(&directory, &record.output_name))?;
                        let synced_at = record.sync_time();
                        if primary_cloud.is_none_or(|(time, _)| synced_at >= time) {
                            primary_cloud = Some((synced_at, cloud_formats.len()));
                        }
                        cloud_formats.push(CloudFormatStatus {
                            format,
                            outdated: record.remote_changed(&file),
                            path,
                        });
                    }

                    let record = local.get(&key);
                    let (folder, name) = if let Some(record) = record {
                        (record.relative_folder.as_str(), record.output_name.clone())
                    } else {
                        let (name, actual_format) = output_name(&file, format);
                        if actual_format != format {
                            continue;
                        }
                        (entry.relative_folder.as_str(), name)
                    };
                    let path = if let Some(record) = record {
                        recorded_local_path(&root, legacy, record)?
                    } else {
                        local_path(&root, legacy, folder, &name)?
                    };
                    let Some(fingerprint) = local_fingerprint(&path) else {
                        continue;
                    };
                    let synced_at = match record {
                        Some(record) => record.sync_time(),
                        None => fingerprint.mtime_ms
                            .and_then(chrono::DateTime::from_timestamp_millis)
                            .map(|time| time.fixed_offset()),
                    };
                    // Original is inspected first and wins when the timestamps tie.
                    if primary_local.is_none_or(|(time, _)| synced_at > time) {
                        primary_local = Some((synced_at, local_formats.len()));
                    }
                    local_formats.push(LocalFormatStatus {
                        format,
                        status: local_format_status(&file, format, record, &fingerprint),
                        preview_cached: record.is_some_and(|record| {
                            !record.remote_changed(&file) && clean_preview_fingerprint(&record.fingerprint, &fingerprint)
                        }),
                        path: display_path(&path),
                        legacy: !path.starts_with(&root),
                    });
                }

                let local = primary_local.map(|(_, index)| &local_formats[index]);
                let cloud = primary_cloud.map(|(_, index)| &cloud_formats[index]);
                let status = ["conflict", "remote_updated", "local_modified", "synced"]
                    .into_iter()
                    .find(|status| local_formats.iter().any(|variant| variant.status == *status))
                    .unwrap_or("not_synced");
                Ok(LocalStatus {
                    id: file.id,
                    uuid: file.uuid,
                    status,
                    path: local.map(|variant| variant.path.clone()),
                    cloud_synced: !cloud_formats.is_empty(),
                    cloud_outdated: cloud_formats.iter().any(|variant| variant.outdated),
                    cloud_path: cloud.map(|variant| variant.path.clone()),
                    legacy: local.is_some_and(|variant| variant.legacy),
                    primary_local_format: local.map(|variant| variant.format),
                    primary_cloud_format: cloud.map(|variant| variant.format),
                    local_formats,
                    cloud_formats,
                })
            })
            .collect()
    }

    pub async fn delete_sync_local_files(
        &self,
        course: Option<&Course>,
        account: Option<&str>,
        files: Vec<RemovedFile>,
    ) -> Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        let store = self.sync_store(course, account).await?;
        let targets = store.targets(course, store.settings().await?);
        let scope = self
            .scoped_files(course.map(|course| course.id), &store.token)
            .await?;
        let remote: HashMap<_, _> = scope
            .iter()
            .map(|entry| (entry.file.id, &entry.relative_folder))
            .collect();
        let _transfer = LOCAL_TRANSFERS.write().await;
        let _write = MANIFEST_WRITES.lock().await;
        if store.settings().await?.local_dir != targets.settings.local_dir {
            return Err(invalid("同步目录已变更，请重新检查差异"));
        }
        let key = store.manifest_key(SyncTarget::Local, &targets.local_dir);
        let mut manifest: Manifest = store.read(MANIFEST, &key).await?.unwrap_or_default();
        let root = absolute(&targets.local_dir)?;
        let mut keys_by_path: BTreeMap<String, Vec<&str>> = BTreeMap::new();
        let mut candidates = Vec::new();
        let mut removed_keys = Vec::new();
        for file in &files {
            let record = manifest
                .get(&file.key)
                .ok_or_else(|| invalid("同步记录已变更，请重新检查差异"))?;

            let prefix = normalized_folder(&file.folder_prefix)?;
            if record.external
                || record.explicit_path.is_some()
                || !in_scope(&record.relative_folder, &prefix)
                || remote
                    .get(&record.file_id)
                    .is_some_and(|folder| in_scope(folder, &prefix))
            {
                return Err(invalid("只能删除 Canvas 已移除的同步文件"));
            }
            let path = local_path(&root, None, &record.relative_folder, &record.output_name)?;
            if manifest.values().any(|other| {
                remote.contains_key(&other.file_id)
                    && other.relative_folder == record.relative_folder
                    && other.output_name.eq_ignore_ascii_case(&record.output_name)
            }) {
                return Err(invalid("另一个 Canvas 文件仍在使用该本地路径"));
            }

            match self.sync_delete_candidate(&path, &root, &file.path, file.size, file.mtime_ms)? {
                Some(stamp) => {
                    let keys = keys_by_path.entry(stamp.path.clone()).or_default();
                    if keys.is_empty() {
                        candidates.push(stamp);
                    }
                    keys.push(file.key.as_str());
                }
                None => removed_keys.push(file.key.as_str()),
            }
        }
        let result = if candidates.is_empty() {
            serde_json::Value::Null
        } else {
            self.delete_sync_candidates(&store.account, &store.config, &root, candidates)?
        };
        if let Some(paths) = result["deleted"].as_array() {
            for path in paths.iter().filter_map(serde_json::Value::as_str) {
                if let Some(keys) = keys_by_path.remove(path) {
                    removed_keys.extend(keys);
                }
            }
        }
        for item in removed_keys {
            manifest.remove(item);
        }
        store.write(MANIFEST, &key, &manifest).await?;
        if let Some(error) = result["errors"]
            .as_array()
            .and_then(|errors| errors.first())
            .and_then(serde_json::Value::as_str)
        {
            return Err(io::Error::other(error).into());
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upload_scoped_file<F: Fn(ProgressPayload) + Send + Sync>(
        &self,
        file: &File,
        save_dir: &str,
        format: OutputFormat,
        strategy: JBoxConflictStrategy,
        record: Option<CloudSyncRecord>,
        override_name: Option<&str>,
        progress: F,
    ) -> Result<ConfirmChunkUploadResult> {
        let store = self
            .sync_store(
                record.as_ref().and_then(|record| record.course.as_ref()),
                record.as_ref().and_then(|record| record.account.as_deref()),
            )
            .await?;
        let save_dir = normalize_jbox_path(save_dir)?;
        let tracking = if let Some(record) = record {
            let root = normalize_jbox_path(&record.root_dir)?;
            let folder = normalized_folder(&record.relative_folder)?;
            if joined(&root, &folder) != save_dir {
                return Err(invalid("云盘路径与同步目标不一致"));
            }
            Some((root, folder))
        } else {
            None
        };
        let mut source = file.clone();
        source.display_name = file_name(file).to_owned();

        let result = if format == OutputFormat::Original && override_name.is_none() {
            let (source, save_dir, progress, token) = (&source, &save_dir, &progress, &store.token);
            self.with_jbox_retry(Some(&store.account), |info| async move {
                self.client
                    .upload_file(source, token, save_dir, &info, strategy, progress)
                    .await
            })
            .await?
        } else {
            let (default_name, bytes) = if format == OutputFormat::Pdf {
                self.convert_office_file_to_pdf_with_token(&source, &store.token)
                    .await?
            } else {
                (
                    source.display_name.clone(),
                    self.client
                        .download_file_bytes(&source, &store.token)
                        .await?,
                )
            };
            let name = safe_name(override_name.unwrap_or(&default_name));
            let (bytes, name, save_dir, progress) = (&bytes, &name, &save_dir, &progress);
            self.with_jbox_retry(Some(&store.account), |info| async move {
                self.client
                    .upload_content(bytes, name, &file.uuid, save_dir, &info, strategy, progress)
                    .await
            })
            .await?
        };
        if let Some((root, folder)) = tracking {
            let name = result
                .path
                .last()
                .filter(|name| !name.is_empty())
                .cloned()
                .unwrap_or_else(|| result.name.clone());
            if name.is_empty() {
                return Err(AppError::JBoxError("上传完成响应缺少文件名".into()));
            }
            let fingerprint = Fingerprint {
                size: result.size.parse().ok(),
                mtime_ms: millis(&result.modification_time),
                crc64: (!result.crc64.is_empty()).then(|| result.crc64.clone()),
            };
            store
                .record(
                    SyncTarget::Cloud,
                    &root,
                    ManifestFile::new(file, folder, name, format, fingerprint),
                )
                .await?;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{client::Client, model::Account};
    use httpmock::{Method::GET, MockServer};
    use serde_json::json;
    use std::sync::Arc;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("canvas-sync-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn file(id: i64, folder_id: i64, name: &str, url: String, size: u64) -> File {
        File {
            id,
            uuid: format!("uuid-{id}"),
            folder_id,
            display_name: name.into(),
            size,
            url,
            modified_at: Some("2025-01-01T00:00:00Z".into()),
            ..Default::default()
        }
    }

    fn folder(id: i64, name: &str, parent_folder_id: Option<i64>) -> Folder {
        Folder {
            id,
            name: name.into(),
            parent_folder_id,
            ..Default::default()
        }
    }

    #[test]
    fn preview_rechecks_the_sync_fingerprint_before_reading() {
        let temp = Fixture::new();
        let path = temp.0.join("课件.pdf");
        fs::write(&path, b"original").unwrap();
        let saved = local_fingerprint(&path).unwrap();
        assert_eq!(read_clean_preview(&path, &saved).unwrap(), b"original");

        let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000)).unwrap();
        assert!(read_clean_preview(&path, &saved).is_err());

        file.set_len(crate::client::basic::PREVIEW_FILE_LIMIT as u64 + 1).unwrap();
        let too_large = local_fingerprint(&path).unwrap();
        assert!(read_clean_preview(&path, &too_large).is_err());
    }

    #[test]
    fn cold_start_matches_older_canvas_files_by_size() {
        let remote = file(1, 3, "讲义.pptx", "https://example.test".into(), 4_096);
        let mtime = remote_modified(&remote).unwrap().timestamp_millis();
        for (size, delta, status) in [
            (4_096, 3_000, PlanStatus::Synced),
            (4_096, 0, PlanStatus::Synced),
            (4_096, -3_000, PlanStatus::RemoteUpdated),
            (2_048, 3_000, PlanStatus::Conflict),
            (2_048, -3_000, PlanStatus::RemoteUpdated),
        ] {
            let current = Fingerprint { size: Some(size), mtime_ms: Some(mtime + delta), crc64: None };
            let (actual, reason) = classify(&remote, OutputFormat::Original, None, Some(&current));
            assert_eq!(actual, status);
            if size != remote.size {
                assert!(reason.contains("Canvas 4.0 KB / 目标 2.0 KB"));
            }
            if status == PlanStatus::RemoteUpdated {
                assert!(reason.contains("2025-01-01 00:00:00 UTC"));
            }
            let pdf_status = if delta < -2000 { PlanStatus::RemoteUpdated } else { PlanStatus::Synced };
            assert_eq!(classify(&remote, OutputFormat::Pdf, None, Some(&current)).0, pdf_status);
        }
    }

    #[tokio::test]
    async fn office_status_includes_a_pdf_only_sync() {
        let temp = Fixture::new();
        let store = SyncStore {
            config: temp.0.clone(),
            account: "Default".into(),
            scope: "my".into(),
            save_dir: temp.0.clone(),
            token: String::new(),
        };
        let root = store.targets(None, SyncTargetSettings::default()).local_dir;
        fs::create_dir_all(&root).unwrap();
        let file = file(1, 3, "讲义.pptx", "https://example.test".into(), 4096);
        let pdf = Path::new(&root).join("讲义.pdf");
        fs::write(&pdf, b"%PDF-1.7").unwrap();
        let record = ManifestFile::new(
            &file,
            String::new(),
            "讲义.pdf".into(),
            OutputFormat::Pdf,
            local_fingerprint(&pdf).unwrap(),
        );
        store.record(SyncTarget::Local, &root, record).await.unwrap();

        let statuses = App::inspect_status_with_store(
            &store,
            None,
            vec![ScopedFile { file, relative_folder: String::new() }],
            None,
        )
        .await
        .unwrap();
        let status = &statuses[0];
        assert_eq!(status.status, "synced");
        assert_eq!(status.primary_local_format, Some(OutputFormat::Pdf));
        assert_eq!(status.path, Some(display_path(&pdf)));
        assert_eq!(status.local_formats.len(), 1);
        assert_eq!(status.local_formats[0].format, OutputFormat::Pdf);
        assert_eq!(status.local_formats[0].status, "synced");
    }

    #[tokio::test]
    async fn office_status_finds_an_unrecorded_sibling_pdf_without_comparing_sizes() {
        let temp = Fixture::new();
        let store = SyncStore {
            config: temp.0.clone(),
            account: "Default".into(),
            scope: "my".into(),
            save_dir: temp.0.clone(),
            token: String::new(),
        };
        let root = store.targets(None, SyncTargetSettings::default()).local_dir;
        fs::create_dir_all(&root).unwrap();
        let file = file(1, 3, "讲义.pptx", "https://example.test".into(), 4096);
        let pdf = Path::new(&root).join("讲义.pdf");
        fs::write(&pdf, b"%PDF-1.7").unwrap();

        let statuses = App::inspect_status_with_store(
            &store,
            None,
            vec![ScopedFile { file, relative_folder: String::new() }],
            None,
        )
        .await
        .unwrap();
        let status = &statuses[0];
        assert_eq!(status.status, "synced");
        assert_eq!(status.primary_local_format, Some(OutputFormat::Pdf));
        assert_eq!(status.path, Some(display_path(&pdf)));
        assert_eq!(status.local_formats.len(), 1);
        assert_eq!(status.local_formats[0].format, OutputFormat::Pdf);
        assert_eq!(status.local_formats[0].status, "synced");
    }

    #[tokio::test]
    async fn office_status_combines_format_health_and_opens_the_latest_existing_variant() {
        let temp = Fixture::new();
        let store = SyncStore {
            config: temp.0.clone(),
            account: "Default".into(),
            scope: "my".into(),
            save_dir: temp.0.clone(),
            token: String::new(),
        };
        let targets = store.targets(None, SyncTargetSettings::default());
        let local_dir = Path::new(&targets.local_dir).join("资料");
        fs::create_dir_all(&local_dir).unwrap();
        let file = file(1, 3, "讲义.pptx", "https://example.test".into(), 4096);
        let mut older_revision = file.clone();
        older_revision.size = 1024;
        for (file, name, format, synced_at) in [
            (
                &older_revision,
                "讲义.pptx",
                OutputFormat::Original,
                "2025-01-01T00:00:00Z",
            ),
            (
                &file,
                "讲义 (1).pdf",
                OutputFormat::Pdf,
                "2025-01-02T00:00:00Z",
            ),
        ] {
            let path = local_dir.join(name);
            fs::write(&path, b"synced bytes").unwrap();
            let mut record = ManifestFile::new(
                file,
                "资料".into(),
                name.into(),
                format,
                local_fingerprint(&path).unwrap(),
            );
            record.synced_at = synced_at.into();
            store
                .record(SyncTarget::Local, &targets.local_dir, record.clone())
                .await
                .unwrap();
            store
                .record(SyncTarget::Cloud, &targets.cloud_dir, record)
                .await
                .unwrap();
        }
        let original = local_dir.join("讲义.pptx");
        let pdf = local_dir.join("讲义 (1).pdf");
        fs::write(&original, b"original edited after sync").unwrap();
        let entry = ScopedFile { file, relative_folder: "资料".into() };

        let status = App::inspect_status_with_store(&store, None, vec![entry.clone()], None)
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(status.status, "conflict");
        assert_eq!(status.primary_local_format, Some(OutputFormat::Pdf));
        assert_eq!(status.path, Some(display_path(&pdf)));
        assert_eq!(
            status.local_formats.iter()
                .map(|variant| (variant.format, variant.status, variant.path.clone()))
                .collect::<Vec<_>>(),
            [
                (OutputFormat::Original, "conflict", display_path(&original)),
                (OutputFormat::Pdf, "synced", display_path(&pdf)),
            ],
        );
        assert!(status.cloud_synced);
        assert!(status.cloud_outdated);
        assert_eq!(status.primary_cloud_format, Some(OutputFormat::Pdf));
        let cloud_pdf = format!("{}/资料/讲义 (1).pdf", targets.cloud_dir);
        assert_eq!(status.cloud_path, Some(cloud_pdf.clone()));
        assert_eq!(
            status.cloud_formats.iter()
                .map(|variant| (variant.format, variant.outdated, variant.path.clone()))
                .collect::<Vec<_>>(),
            [
                (OutputFormat::Original, true, format!("{}/资料/讲义.pptx", targets.cloud_dir)),
                (OutputFormat::Pdf, false, cloud_pdf),
            ],
        );

        fs::remove_file(&pdf).unwrap();
        let status = App::inspect_status_with_store(&store, None, vec![entry], None)
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(status.primary_local_format, Some(OutputFormat::Original));
        assert_eq!(status.path, Some(display_path(&original)));
        assert_eq!(status.local_formats.len(), 1);
    }

    #[tokio::test]
    async fn local_plan_respects_binding_and_scope_and_records_downloads() {
        let temp = Fixture::new();
        let server = MockServer::start_async().await;
        let app = App {
            client: Arc::new(Client::new_without_proxy(
                server.base_url(),
                "".to_owned(),
                "".to_owned(),
                "".to_owned(),
                None,
            )),
            current_account: tokio::sync::RwLock::new(Account::Default),
            config: Default::default(),
            handle: Default::default(),
            mcp_handle: Default::default(),
            cache: Default::default(),
            agent_transcriptions: Default::default(),
        };
        let store = SyncStore {
            config: temp.0.clone(),
            account: "Default".into(),
            scope: "course:1".into(),
            save_dir: temp.0.join("default"),
            token: "canvas-token".into(),
        };
        let course = Course {
            id: 1,
            name: "材料/设计".into(),
            term: crate::model::Term {
                name: "秋季".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let root = store.save_dir.join("秋季").join("材料_设计 [1]").join("课件");
        let root_text = display_path(&root);
        let old_local_dir = display_path(&temp.0.join("我的课件"));
        let legacy_settings = json!({
            "localDir": old_local_dir,
            "cloudDir": "旧版课件",
            "cloudConflictStrategy": "rename",
            "localAutoConvertPdf": true,
            "cloudAutoConvertPdf": true,
        });
        store.write(TARGETS, &store.scope, &legacy_settings).await.unwrap();
        let stored = serde_json::to_value(store.settings().await.unwrap()).unwrap();
        assert_eq!(stored["localDir"], old_local_dir);
        assert_eq!(stored["cloudDir"], "旧版课件");
        assert!(stored.get("localAutoConvertPdf").is_none());
        assert!(stored.get("cloudAutoConvertPdf").is_none());
        let resolved = store.targets(Some(&course), store.settings().await.unwrap());
        assert_eq!(resolved.local_dir, root_text);
        assert_eq!(resolved.cloud_dir, "Canvas/秋季/材料_设计/课件");
        let video_dir = course_cloud_directory(&(&course).into(), "视频");
        assert_eq!(video_dir, "Canvas/秋季/材料_设计/视频");
        assert_ne!(format!("{}/视频", resolved.cloud_dir), video_dir);
        assert!(matches!(
            resolved.settings.cloud_conflict_strategy,
            JBoxConflictStrategy::Rename
        ));
        let personal = store.targets(None, store.settings().await.unwrap());
        assert_eq!(
            personal.local_dir,
            display_path(&store.save_dir.join(MY_FILES))
        );
        assert_eq!(personal.cloud_dir, "Canvas/我的Canvas文件");
        let source = server.url("/sample");
        let original = file(1, 3, "第一份.pdf", source.clone(), 3);
        let mut updated = original.clone();
        updated.uuid = "updated-uuid".into();
        updated.modified_at = Some("2025-02-01T00:00:00Z".into());
        let mut conflict = file(2, 3, "第二份.pdf", source.clone(), 3);
        let current = file(3, 3, "第三份.pdf", source.clone(), 3);
        let removed = file(4, 3, "旧课件.pdf", source.clone(), 3);
        let sibling = file(5, 4, "另一个目录.pdf", source.clone(), 3);
        let missing = file(6, 3, "新增.pdf", source.clone(), 3);
        let locked = file(7, 3, "未发布.pdf", "".into(), 3);
        let office = file(8, 4, "幻灯片.pptx", source.clone(), 3);
        let sample = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/sample")
                    .header("Authorization", "Bearer canvas-token");
                then.status(200).body("PDF");
            })
            .await;
        for baseline in [&original, &conflict, &current, &removed, &sibling] {
            let subfolder = if baseline.folder_id == 4 {
                "讲义旧版"
            } else {
                "讲义/实验"
            };
            let path = app
                .download_with_store(
                    &store,
                    baseline,
                    Some(&course),
                    subfolder,
                    OutputFormat::Original,
                    DownloadDestination::default(),
                    |_| {},
                )
                .await
                .unwrap();
            assert!(Path::new(&path).starts_with(&root));
        }
        sample.assert_hits_async(5).await;
        assert!(store.settings().await.unwrap().last_local_sync_at.is_some());
        let recorded = store.manifest(SyncTarget::Local, &root_text).await.unwrap();
        assert_eq!(recorded.len(), 5);
        assert_eq!(
            recorded[&file_key(original.id, &original.uuid, OutputFormat::Original, false)].fingerprint.mtime_ms,
            Some(remote_modified(&original).unwrap().timestamp_millis())
        );
        assert_eq!(
            recorded[&file_key(original.id, &original.uuid, OutputFormat::Original, false)]
                .fingerprint
                .size,
            Some(3)
        );
        assert_eq!(
            store
                .manifest(SyncTarget::Local, &display_path(&store.save_dir))
                .await
                .unwrap()
                .len(),
            0
        );
        let legacy_course = crate::utils::download::legacy_course_identifier(&course);
        let legacy_parent = store
            .save_dir
            .join("课程文件")
            .join(safe_name(&legacy_course))
            .join("讲义")
            .join("实验");
        fs::create_dir_all(&legacy_parent).unwrap();
        let legacy_file = legacy_parent.join(&current.display_name);
        fs::rename(root.join("讲义/实验").join(&current.display_name), &legacy_file).unwrap();

        let status = App::inspect_status_with_store(
            &store,
            Some(&course),
            vec![ScopedFile {
                file: current.clone(),
                relative_folder: "讲义/实验".into(),
            }],
            None,
        )
        .await
        .unwrap();
        assert!(status[0].legacy);
        let legacy_path = display_path(&legacy_file);
        assert_eq!(status[0].path.as_deref(), Some(legacy_path.as_str()));

        fs::write(root.join("讲义/实验/第二份.pdf"), b"local changes").unwrap();
        conflict.modified_at = Some("2025-03-01T00:00:00Z".into());

        let folders = vec![
            folder(1, "course files", None),
            folder(2, "讲义", Some(1)),
            folder(3, "实验", Some(2)),
            folder(4, "讲义旧版", Some(1)),
        ];
        for (endpoint, body) in [
            ("/api/v1/courses/1/folders", json!(folders)),
            (
                "/api/v1/courses/1/files",
                json!([updated, conflict, current.clone(), sibling, missing.clone(), locked, office.clone()]),
            ),
        ] {
            server
                .mock_async(|when, then| {
                    when.method(GET).path(endpoint).query_param("page", "1");
                    then.status(200).json_body(body.clone());
                })
                .await;
            server
                .mock_async(|when, then| {
                    when.method(GET).path(endpoint).query_param("page", "2");
                    then.status(200).json_body(json!([]));
                })
                .await;
        }
        let plan = app
            .plan_with_store(
                SyncPlanRequest {
                    course: Some(course.clone()),
                    target: SyncTarget::Local,
                    folder_prefix: Some("讲义".into()),
                    target_dir: None,
                    selection: None,
                    output_format: Some(OutputFormat::Original),
                },
                &store,
            )
            .await
            .unwrap();
        assert_eq!(plan.target_dir, root_text);
        let legacy_item = plan.items.iter().find(|item| item.entry.file.id == 3).unwrap();
        assert_eq!(legacy_item.legacy_path.as_deref(), Some(legacy_path.as_str()));
        let statuses: HashMap<_, _> = plan
            .items
            .into_iter()
            .map(|item| {
                assert_eq!(item.entry.relative_folder, "讲义/实验");
                (item.entry.file.id, item.status)
            })
            .collect();
        assert_eq!(
            statuses,
            HashMap::from([
                (1, PlanStatus::RemoteUpdated),
                (2, PlanStatus::Conflict),
                (3, PlanStatus::Synced),
                (6, PlanStatus::New),
                (7, PlanStatus::Unavailable)
            ])
        );
        assert_eq!(plan.remote_removed.len(), 1);
        assert_eq!(plan.remote_removed[0].name, "旧课件.pdf");
        assert!(Path::new(&plan.remote_removed[0].path).is_file());

        let selected = app.plan_with_store(SyncPlanRequest {
            course: Some(course.clone()),
            target: SyncTarget::Local,
            folder_prefix: None,
            target_dir: None,
            selection: Some(SyncPlanSelection {
                files: vec![
                    ScopedFile { file: missing, relative_folder: "讲义/实验".into() },
                    ScopedFile { file: office, relative_folder: "讲义旧版".into() },
                ],
                folders: vec!["讲义".into()],
            }),
            output_format: Some(OutputFormat::Pdf),
        }, &store).await.unwrap();
        assert_eq!(
            selected.items.iter().map(|item| item.entry.file.id).collect::<BTreeSet<_>>(),
            BTreeSet::from([1, 2, 3, 6, 7, 8]),
        );
        assert!(selected.remote_removed.is_empty());
        assert!(Path::new(&plan.remote_removed[0].path).is_file());
        for item in &selected.items {
            if item.entry.file.id == 8 {
                assert_eq!(item.output_format, OutputFormat::Pdf);
                assert_eq!(item.output_name, "幻灯片.pdf");
            } else {
                assert_eq!(item.output_format, OutputFormat::Original);
            }
        }

        for endpoint in ["/api/v1/courses/2/folders", "/api/v1/courses/2/files"] {
            server.mock_async(|when, then| {
                when.method(GET).path(endpoint);
                then.status(403).json_body(json!({"message": "Forbidden"}));
            }).await;
        }
        let inaccessible = Course { id: 2, name: "无访问权限".into(), ..Default::default() };
        let global = app.plan_global_with_store(GlobalSyncPlanRequest {
            courses: vec![course.clone(), inaccessible, course.clone()],
            include_my_files: false,
            target: SyncTarget::Local,
            output_format: None,
        }, &store).await;
        let local = app.plan_with_store(SyncPlanRequest {
            course: Some(course.clone()),
            target: SyncTarget::Local,
            folder_prefix: None,
            target_dir: None,
            selection: None,
            output_format: None,
        }, &store).await.unwrap();
        let office_item = local.items.iter().find(|item| item.entry.file.id == 8).unwrap();
        assert_eq!(office_item.output_format, OutputFormat::Original);
        assert_eq!(office_item.output_name, "幻灯片.pptx");

        assert_eq!(global.scopes.len(), 2);
        let first = &global.scopes[0];
        assert_eq!(first.scope_key, "course:1");
        assert!(first.error.is_none());
        let office_item = first.plan.as_ref().unwrap().items.iter()
            .find(|item| item.entry.file.id == 8).unwrap();
        assert_eq!(office_item.output_format, OutputFormat::Original);
        assert_eq!(office_item.output_name, "幻灯片.pptx");
        assert_eq!(global.scopes[1].scope_key, "course:2");
        assert!(global.scopes[1].plan.is_none());
        assert!(global.scopes[1].error.is_some());

        let legacy_download = app
            .download_with_store(
                &store,
                &current,
                Some(&course),
                "讲义/实验",
                OutputFormat::Original,
                DownloadDestination::default(),
                |_| {},
            )
            .await
            .unwrap();
        assert_eq!(legacy_download, legacy_path);

        let download = || app.download_with_store(
            &store, &original, Some(&course), "讲义/实验", OutputFormat::Original,
            DownloadDestination { keep_both: true, ..Default::default() }, |_| {},
        );
        let (first_copy, second_copy) = tokio::try_join!(download(), download()).unwrap();
        let names = [first_copy, second_copy].map(|path| {
            assert_eq!(fs::read(&path).unwrap(), b"PDF");
            Path::new(&path).file_name().unwrap().to_string_lossy().into_owned()
        });
        assert!(names.contains(&"第一份 (Canvas更新).pdf".to_owned()));
        assert!(names.contains(&"第一份 (Canvas更新 2).pdf".to_owned()));
    }
}
