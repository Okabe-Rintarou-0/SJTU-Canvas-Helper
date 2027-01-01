use super::{constants::BASE_URL, file_parser, llm, Client};
use futures::{StreamExt, TryStreamExt};
use reqwest::{cookie, multipart};
use serde::de::DeserializeOwned;
use std::{cmp::min, collections::{HashMap, HashSet}, fs, io::Write, ops::Deref, path::Path, sync::Arc};
use tokio::{sync::RwLock, task::JoinSet};

use crate::{
    client::constants::CHUNK_SIZE,
    error::{AppError, Result},
    model::{
        Assignment, CalendarEvent, Colors, Course, DiscussionTopic, File, Folder,
        FullDiscussion, Module, ModuleItem, ProgressPayload, RelationshipEdge,
        RelationshipNode, RelationshipNodeType, RelationshipTopo, Submission, SubmissionUploadResult,
        SubmissionUploadSuccessResponse, User, UserSubmissions,
    },
    utils::{self, file::get_file_name},
};

pub(crate) struct SubmissionTarget {
    url: String,
    assignment_id: i64,
    token: String,
}

pub(crate) const PREVIEW_FILE_LIMIT_MB: usize = 64;
pub(crate) const PREVIEW_FILE_LIMIT: usize = PREVIEW_FILE_LIMIT_MB * 1024 * 1024;

fn check_download_size(file: &File, received: u64) -> Result<()> {
    // External module links use zero when the size is unknown.
    if file.size != 0 && received != file.size {
        return Err(AppError::FileDownload(format!(
            "收到的文件大小与 Canvas 记录不符（应为 {} 字节，收到 {received} 字节），请刷新文件列表后重试",
            file.size
        )));
    }
    Ok(())
}

// Apis here are for canvas
impl Client {
    #[allow(dead_code)]
    pub fn default() -> Self {
        Self::new(BASE_URL, "", "", "", None)
    }

    #[allow(dead_code)]
    pub fn new_without_proxy<S: Into<String>>(
        base_url: S,
        llm_api_key: S,
        llm_base_url: S,
        llm_model: S,
        llm_temperature: Option<f32>,
    ) -> Self {
        let jar = Arc::new(cookie::Jar::default());
        let cli = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")
            .no_proxy()
            .cookie_provider(jar.clone())
            .build()
            .unwrap();
        let base_url = RwLock::new(base_url.into());
        let token = RwLock::new("".to_owned());
        let llm_cli = llm::chat::LlmRuntime::new(llm::chat::EffectiveLlmConfig::from_parts(
            llm_api_key.into(),
            llm_base_url.into(),
            llm_model.into(),
            llm_temperature,
        ))
        .unwrap();
        let file_parser = file_parser::new_generic_file_reader();
        Self {
            cli,
            jar,
            base_url,
            token,
            video_auth: Default::default(),
            #[cfg(test)]
            legacy_video_origin: None,
            transcription: Default::default(),
            subtitle_proofread: Default::default(),
            llm_cli,
            file_parser,
            debug_store: super::debug::NetworkDebugStore::new(false),
        }
    }

    pub fn new<S: Into<String>>(
        base_url: S,
        llm_api_key: S,
        llm_base_url: S,
        llm_model: S,
        llm_temperature: Option<f32>,
    ) -> Self {
        Self::new_with_llm_config(
            base_url,
            llm::chat::EffectiveLlmConfig::from_parts(
                llm_api_key.into(),
                llm_base_url.into(),
                llm_model.into(),
                llm_temperature,
            ),
        )
    }

    pub fn new_with_llm_config<S: Into<String>>(
        base_url: S,
        llm_config: llm::chat::EffectiveLlmConfig,
    ) -> Self {
        let jar = Arc::new(cookie::Jar::default());
        let cli = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")
            .cookie_provider(jar.clone())
            .build()
            .unwrap();
        let base_url = RwLock::new(base_url.into());
        let token = RwLock::new("".to_owned());
        let llm_cli = llm::chat::LlmRuntime::new(llm_config).unwrap();
        let file_parser = file_parser::new_generic_file_reader();
        Self {
            cli,
            jar,
            base_url,
            token,
            video_auth: Default::default(),
            #[cfg(test)]
            legacy_video_origin: None,
            transcription: Default::default(),
            subtitle_proofread: Default::default(),
            llm_cli,
            file_parser,
            debug_store: super::debug::NetworkDebugStore::new(false),
        }
    }

    pub async fn reconfigure_llm(&self, config: llm::chat::EffectiveLlmConfig) -> Result<()> {
        self.llm_cli.reconfigure(config).await
    }

    pub async fn llm_snapshot(&self) -> Result<llm::chat::LlmSnapshot> {
        self.llm_cli.snapshot().await
    }

    pub fn set_debug_mode(&self, enabled: bool) {
        self.debug_store.set_enabled(enabled);
    }

    pub async fn list_network_logs(&self) -> Vec<crate::model::NetworkRequestLog> {
        self.debug_store.list_logs().await
    }

    pub async fn clear_network_logs(&self) {
        self.debug_store.clear_logs().await;
    }

    pub async fn set_base_url<S: Into<String>>(&self, base_url: S) -> bool {
        let base_url = base_url.into();
        tracing::info!("set_base_url: {:?}", &base_url);
        if *self.base_url.read().await != base_url {
            *self.base_url.write().await = base_url;
            return true;
        }
        false
    }

    pub async fn delete_submission_comment(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: &str,
        comment_id: i64,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/submissions/{}/comments/{}",
            self.base_url.read().await,
            course_id,
            assignment_id,
            student_id,
            comment_id
        );
        self.cli
            .delete(url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    pub async fn update_grade(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
        grade: Option<&str>,
        comment: Option<&str>,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/submissions/{}",
            self.base_url.read().await,
            course_id,
            assignment_id,
            student_id,
        );
        let mut form: Vec<(String, String)> = Vec::new();
        if let Some(grade) = grade {
            form.push(("submission[posted_grade]".to_owned(), grade.to_owned()));
        }
        if let Some(comment) = comment {
            form.push(("comment[text_comment]".to_owned(), comment.to_owned()));
        }
        self.put_form_with_token(&url, None::<&str>, &form, token)
            .await?
            .error_for_status()?;
        Ok(())
    }

    pub async fn modify_assignment_ddl(
        &self,
        course_id: i64,
        assignment_id: i64,
        due_at: Option<&str>,
        lock_at: Option<&str>,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}",
            self.base_url.read().await,
            course_id,
            assignment_id
        );
        self.put_form_with_token(
            &url,
            None::<&str>,
            &[
                ("assignment[due_at]", due_at.unwrap_or_default()),
                ("assignment[lock_at]", lock_at.unwrap_or_default()),
            ],
            token,
        )
        .await?
        .error_for_status()?;
        Ok(())
    }

    pub async fn list_modules(&self, course_id: i64, token: &str) -> Result<Vec<Module>> {
        let url = format!(
            "{}/api/v1/courses/{course_id}/modules",
            self.base_url.read().await
        );
        self.list_items(&url, token).await
    }

    pub async fn list_module_items(
        &self,
        course_id: i64,
        module_id: i64,
        token: &str,
    ) -> Result<Vec<ModuleItem>> {
        let url = format!(
            "{}/api/v1/courses/{course_id}/modules/{module_id}/items",
            self.base_url.read().await
        );
        self.list_items(&url, token).await
    }

    pub async fn modify_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        override_id: i64,
        due_at: Option<&str>,
        lock_at: Option<&str>,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/overrides/{}",
            self.base_url.read().await,
            course_id,
            assignment_id,
            override_id
        );
        self.put_form_with_token(
            &url,
            None::<&str>,
            &[
                ("assignment_override[due_at]", due_at.unwrap_or_default()),
                ("assignment_override[lock_at]", lock_at.unwrap_or_default()),
            ],
            token,
        )
        .await?
        .error_for_status()?;
        Ok(())
    }

    pub async fn delete_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        override_id: i64,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/overrides/{}",
            self.base_url.read().await,
            course_id,
            assignment_id,
            override_id
        );
        self.cli
            .delete(url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn add_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
        title: &str,
        due_at: Option<&str>,
        lock_at: Option<&str>,
        token: &str,
    ) -> Result<()> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/overrides",
            self.base_url.read().await,
            course_id,
            assignment_id
        );
        self.post_form_with_token(
            &url,
            None::<&str>,
            &[
                (
                    "assignment_override[student_ids][]",
                    student_id.to_string().deref(),
                ),
                ("assignment_override[title]", title),
                ("assignment_override[due_at]", due_at.unwrap_or_default()),
                ("assignment_override[lock_at]", lock_at.unwrap_or_default()),
            ],
            token,
        )
        .await?
        .error_for_status()?;
        Ok(())
    }

    async fn fetch_file_response(&self, file_url: &str, token: &str) -> Result<reqwest::Response> {
        if file_url.trim().is_empty() {
            return Err(AppError::FileDownload("Canvas 未提供下载链接".into()));
        }
        let base_url = self.base_url.read().await.trim_end_matches('/').to_owned();
        let base = reqwest::Url::parse(&base_url).ok();
        let resolved = match &base {
            Some(base) => base.join(file_url).ok(),
            None => reqwest::Url::parse(file_url).ok(),
        };
        let same_origin = match (&base, &resolved) {
            (Some(base), Some(url)) => url.origin() == base.origin(),
            _ => false,
        };
        let target_url = resolved
            .as_ref()
            .map(reqwest::Url::as_str)
            .unwrap_or(file_url);
        let response = if same_origin && !token.is_empty() {
            self.get_request_with_token(target_url, None::<&str>, token).await?
        } else {
            self.get_request(target_url, None::<&str>).await?
        };
        let response = response.error_for_status()?;
        // A full-file GET must not publish a partial or no-content response.
        if response.status() != reqwest::StatusCode::OK {
            return Err(AppError::FileDownload(format!(
                "未收到完整文件（HTTP {}），请刷新后重试", response.status().as_u16()
            )));
        }
        Ok(response)
    }

    pub async fn download_file_bytes(&self, file: &File, token: &str) -> Result<Vec<u8>> {
        let response = self.fetch_file_response(&file.url, token).await?;
        let bytes = response.bytes().await?;
        check_download_size(file, bytes.len() as u64)?;
        Ok(bytes.to_vec())
    }

    pub async fn download_file_to_path<F: Fn(ProgressPayload) + Send>(
        &self,
        file: &File,
        token: &str,
        target_path: &Path,
        progress_handler: F,
    ) -> Result<()> {
        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut response = self.fetch_file_response(&file.url, token).await?;
        let total = response.content_length().unwrap_or(file.size).max(file.size);
        let mut payload = ProgressPayload {
            uuid: file.uuid.clone(),
            processed: 0,
            total,
        };

        let file_name = target_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("download");

        let id = uuid::Uuid::new_v4();
        let temp_name = if file_name.len() <= 200 {
            format!(".{file_name}.{id}.part")
        } else {
            format!(".{id}.part")
        };
        let temp_path = target_path.with_file_name(temp_name);

        let write_result: Result<()> = async {
            let mut output = fs::OpenOptions::new().create_new(true).write(true).open(&temp_path)?;
            let mut last_chunk_no = 0;
            while let Some(chunk) = response.chunk().await? {
                payload.processed += chunk.len() as u64;
                let chunk_no = payload.processed / CHUNK_SIZE;
                if chunk_no != last_chunk_no || (total > 0 && payload.processed >= total) {
                    last_chunk_no = chunk_no;
                    progress_handler(payload.clone());
                }
                output.write_all(&chunk)?;
            }
            check_download_size(file, payload.processed)?;
            output.flush()?;
            drop(output);
            fs::rename(&temp_path, target_path)?;
            Ok(())
        }
        .await;

        if write_result.is_err() {
            let _ = fs::remove_file(&temp_path);
        }
        write_result?;

        tracing::info!("File download completed");
        Ok(())
    }

    pub async fn download_file<F: Fn(ProgressPayload) + Send>(
        &self,
        file: &File,
        token: &str,
        save_path: &str,
        progress_handler: F,
    ) -> Result<()> {
        let path = Path::new(save_path).join(crate::utils::download::safe_name(&file.display_name));
        self.download_file_to_path(file, token, &path, progress_handler)
            .await
    }

    pub async fn list_items<T: DeserializeOwned>(&self, url: &str, token: &str) -> Result<Vec<T>> {
        let mut all_items = Vec::new();
        for page in 1_u64.. {
            let query = [("page", page.to_string()), ("per_page", "100".to_owned())];
            let response = self.get_request_with_token(url, Some(&query), token).await?;
            let links = response.headers().get_all(reqwest::header::LINK);
            let has_link_header = links.iter().next().is_some();
            let has_next_page = links.iter().filter_map(|value| value.to_str().ok()).any(|value| {
                value.split('<').filter_map(|link| link.split_once('>')).any(|(_, params)| {
                    params.split(';').filter_map(|param| param.trim().split_once('=')).any(|(name, value)| {
                        name.eq_ignore_ascii_case("rel") && value.trim().trim_end_matches(',').trim().trim_matches('"')
                            .split_ascii_whitespace().any(|rel| rel.eq_ignore_ascii_case("next"))
                    })
                })
            });
            let items: Vec<T> = self.parse_response_json(response).await?;
            let empty = items.is_empty();
            all_items.extend(items);
            if (has_link_header && !has_next_page) || (!has_link_header && empty) {
                break;
            }
        }
        Ok(all_items)
    }

    pub async fn list_discussion_topics(
        &self,
        course_id: i64,
        token: &str,
    ) -> Result<Vec<DiscussionTopic>> {
        let url = format!(
            "{}/api/v1/courses/{}/discussion_topics",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn get_full_discussion(
        &self,
        course_id: i64,
        topic_id: i64,
        token: &str,
    ) -> Result<FullDiscussion> {
        let url = format!(
            "{}/api/v1/courses/{}/discussion_topics/{}/view",
            self.base_url.read().await,
            course_id,
            topic_id
        );
        self.get_json_with_token(&url, None::<&str>, token).await
    }

    pub async fn list_course_files(&self, course_id: i64, token: &str) -> Result<Vec<File>> {
        let url = format!(
            "{}/api/v1/courses/{}/files",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn read_canvas_preview_file(
        &self,
        file_id: i64,
        token: &str,
        sample_only: bool,
    ) -> Result<Vec<u8>> {
        let base_url = self.base_url.read().await.trim_end_matches('/').to_owned();
        let api_url = format!("{base_url}/api/v1/files/{file_id}");
        let file: File = self.get_json_with_token(&api_url, None::<&str>, token).await?;
        if !sample_only && file.size > PREVIEW_FILE_LIMIT as u64 {
            return Err(AppError::PreviewFileTooLarge(PREVIEW_FILE_LIMIT_MB));
        }
        let base = reqwest::Url::parse(&base_url)
            .map_err(|error| AppError::FilePreview(error.to_string()))?;
        let url = base
            .join(&file.url)
            .map_err(|error| AppError::FilePreview(error.to_string()))?;

        let mut request = self.cli.get(url.clone());
        if url.origin() == base.origin() {
            request = request.bearer_auth(token);
        }
        let mut response = self.execute_request(request.build()?).await?.error_for_status()?;
        if sample_only {
            // Stop reading after the prefix, even when the server cannot serve ranges.
            const SAMPLE_BYTES: usize = 8192;
            let mut sample = Vec::with_capacity(SAMPLE_BYTES);
            while sample.len() < SAMPLE_BYTES {
                let Some(chunk) = response.chunk().await? else { break };
                let count = min(SAMPLE_BYTES - sample.len(), chunk.len());
                sample.extend_from_slice(&chunk[..count]);
            }
            return Ok(sample);
        }

        let content_length = response.content_length().unwrap_or_default();
        if content_length > PREVIEW_FILE_LIMIT as u64 {
            return Err(AppError::PreviewFileTooLarge(PREVIEW_FILE_LIMIT_MB));
        }
        let mut bytes = Vec::with_capacity(content_length as usize);
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > PREVIEW_FILE_LIMIT - bytes.len() {
                return Err(AppError::PreviewFileTooLarge(PREVIEW_FILE_LIMIT_MB));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    pub async fn get_reference_file(&self, file_id: i64, course_id: Option<i64>, token: &str) -> Result<File> {
        let base = self.base_url.read().await.trim_end_matches('/').to_owned();
        let url = match course_id {
            Some(id) => format!("{base}/api/v1/courses/{id}/files/{file_id}"),
            None => format!("{base}/api/v1/files/{file_id}"),
        };
        self.get_json_with_token(&url, None::<&str>, token).await
    }

    pub async fn get_file_preview_session_url(&self, file_id: i64, token: &str) -> Result<String> {
        #[derive(serde::Deserialize)]
        struct WebSessionResponse {
            session_url: String,
        }

        let base_url = self.base_url.read().await.trim_end_matches('/').to_owned();
        let file_url = format!("{base_url}/api/v1/files/{file_id}");
        let file: File = self
            .get_json_with_token(
                &file_url,
                Some(&[("include[]", "enhanced_preview_url")]),
                token,
            )
            .await?;
        let preview_url = file.preview_url.ok_or_else(|| {
            AppError::FilePreview("Canvas did not provide an enhanced preview URL".to_owned())
        })?;
        let absolute_preview_url = reqwest::Url::parse(&base_url)
            .and_then(|base| base.join(&preview_url))
            .map_err(|error| AppError::FilePreview(error.to_string()))?;

        let session_url = format!("{base_url}/login/session_token");
        let session: WebSessionResponse = self
            .get_json_with_token(
                &session_url,
                Some(&[("return_to", absolute_preview_url.as_str())]),
                token,
            )
            .await?;
        Ok(session.session_url)
    }

    pub async fn list_course_images(&self, course_id: i64, token: &str) -> Result<Vec<File>> {
        let url = format!(
            "{}/api/v1/courses/{}/files?content_types[]=image",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_folder_files(&self, folder_id: i64, token: &str) -> Result<Vec<File>> {
        let url = format!(
            "{}/api/v1/folders/{}/files",
            self.base_url.read().await,
            folder_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_course_folders(&self, course_id: i64, token: &str) -> Result<Vec<Folder>> {
        let url = format!(
            "{}/api/v1/courses/{}/folders",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_my_folders(&self, token: &str) -> Result<Vec<Folder>> {
        let url = format!("{}/api/v1/users/self/folders", self.base_url.read().await);
        self.list_items(&url, token).await
    }

    pub async fn list_folder_folders(&self, folder_id: i64, token: &str) -> Result<Vec<Folder>> {
        let url = format!(
            "{}/api/v1/folders/{}/folders",
            self.base_url.read().await,
            folder_id
        );
        self.list_items(&url, token).await
    }

    pub async fn get_folder_by_id(&self, folder_id: i64, token: &str) -> Result<Folder> {
        let url = format!(
            "{}/api/v1/folders/{}",
            self.base_url.read().await,
            folder_id
        );
        let folder = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok(folder)
    }

    pub async fn get_colors(&self, token: &str) -> Result<Colors> {
        let url = format!("{}/api/v1/users/self/colors", self.base_url.read().await);
        let colors = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok(colors)
    }

    async fn list_assignment_calendar_events(
        &self,
        token: &str,
        context_codes: &[String],
        date_range: Option<(&str, &str)>,
    ) -> Result<Vec<CalendarEvent>> {
        let base_url = self.base_url.read().await.clone();
        let urls: Vec<_> = context_codes.chunks(10).map(|context_batch| {
            let context_query = context_batch
                .iter()
                .map(|code| format!("context_codes[]={}", urlencoding::encode(code)))
                .collect::<Vec<_>>()
                .join("&");
            let date_query = match date_range {
                Some((start, end)) => format!(
                    "start_date={}&end_date={}",
                    urlencoding::encode(start),
                    urlencoding::encode(end)
                ),
                None => "undated=true".to_owned(),
            };
            format!(
                "{base_url}/api/v1/calendar_events?type=assignment&{context_query}&{date_query}"
            )
        }).collect();
        let batches: Vec<Vec<CalendarEvent>> = futures::stream::iter(urls)
            .map(|url| async move { self.list_items::<CalendarEvent>(&url, token).await })
            .buffered(3).try_collect().await?;
        Ok(batches.into_iter().flatten().collect())
    }

    pub async fn list_calendar_events(
        &self,
        token: &str,
        context_codes: &[String],
        start_date: &str,
        end_date: &str,
    ) -> Result<Vec<CalendarEvent>> {
        self.list_assignment_calendar_events(token, context_codes, Some((start_date, end_date))).await
    }

    pub async fn refresh_calendar_submissions(
        &self,
        token: &str,
        events: &mut [CalendarEvent],
        student_course_ids: &[i64],
    ) -> bool {
        let student_course_id = |event: &CalendarEvent| {
            // Canvas rejects a batch containing unpublished assignment IDs.
            if !event.assignment.published {
                return None;
            }
            let course_id = event
                .context_code
                .strip_prefix("course_")?
                .parse::<i64>()
                .ok()?;
            student_course_ids.contains(&course_id).then_some(course_id)
        };
        let mut assignments_by_course: HashMap<i64, HashSet<i64>> = HashMap::new();
        for event in events.iter_mut() {
            if let Some(course_id) = student_course_id(event) {
                // Calendar Events doesn't guarantee current-user submission data.
                // Until verified, a missing or stale status must remain unknown.
                event.assignment.submission = None;
                event.assignment.user_submitted = None;
                assignments_by_course
                    .entry(course_id)
                    .or_default()
                    .insert(event.assignment.id);
            }
        }
        let batches = assignments_by_course
            .into_iter()
            .flat_map(|(course_id, ids)| {
                let mut ids: Vec<_> = ids.into_iter().collect();
                ids.sort_unstable();
                ids.chunks(50)
                    .map(|chunk| (course_id, chunk.to_vec()))
                    .collect::<Vec<_>>()
            });
        let mut requests = futures::stream::iter(batches)
            .map(|(course_id, ids)| async move {
                let base_url = self.base_url.read().await.clone();
                // Omitting student_ids restricts the endpoint to the calling user.
                let query = ids
                    .iter()
                    .map(|id| format!("assignment_ids[]={id}"))
                    .collect::<Vec<_>>()
                    .join("&");
                let url =
                    format!("{base_url}/api/v1/courses/{course_id}/students/submissions?{query}");
                (
                    course_id,
                    ids,
                    self.list_items::<Submission>(&url, token).await,
                )
            })
            .buffer_unordered(6);
        let mut submissions = HashMap::new();
        let mut missing = Vec::new();
        while let Some((course_id, ids, result)) = requests.next().await {
            if let Ok(items) = result {
                submissions.extend(
                    items
                        .into_iter()
                        .filter(|item| ids.contains(&item.assignment_id))
                        .map(|item| ((course_id, item.assignment_id), item)),
                );
            }
            missing.extend(
                ids.into_iter()
                    .filter(|id| !submissions.contains_key(&(course_id, *id)))
                    .map(|id| (course_id, id)),
            );
        }

        // A batch can omit records (for example if a submission has not been
        // created), or a Canvas deployment may deny the batch endpoint.
        // Use the same individual endpoint as assignment details in those cases.
        let mut fallback = futures::stream::iter(missing)
            .map(|(course_id, assignment_id)| async move {
                let result = self
                    .get_my_single_submission(course_id, assignment_id, token)
                    .await;
                (course_id, assignment_id, result)
            })
            .buffer_unordered(6);
        while let Some((course_id, assignment_id, result)) = fallback.next().await {
            if let Ok(submission) = result {
                if submission.assignment_id == assignment_id {
                    submissions.insert((course_id, assignment_id), submission);
                }
            }
        }
        let mut complete = true;
        for event in events.iter_mut() {
            if let Some(course_id) = student_course_id(event) {
                event.assignment.submission =
                    submissions.get(&(course_id, event.assignment.id)).cloned();
                complete &= event.assignment.submission.is_some();
            }
        }
        complete
    }

    pub async fn list_calendar_assignments_with_only_lock_dates(
        &self,
        token: &str,
        context_codes: &[String],
    ) -> Result<Vec<CalendarEvent>> {
        let mut events = self.list_assignment_calendar_events(token, context_codes, None).await?;
        events.retain(|event| event.assignment.due_at.is_none() && event.assignment.lock_at.is_some());
        Ok(events)
    }

    pub async fn list_student_calendar_lock_dates(
        &self,
        token: &str,
        course_id: i64,
    ) -> Result<Vec<Assignment>> {
        // The undated bucket uses the student's effective due date. The calendar
        // endpoint's undated filter checks the default due date before overrides.
        let url = format!(
            "{}/api/v1/courses/{course_id}/assignments?bucket=undated&override_assignment_dates=true",
            self.base_url.read().await
        );
        let mut assignments: Vec<Assignment> = self.list_items(&url, token).await?;
        assignments.retain(|a| a.published && a.due_at.is_none() && a.lock_at.is_some());
        Ok(assignments)
    }

    pub async fn list_course_members(
        &self,
        course_id: i64,
        token: &str,
    ) -> Result<Vec<crate::model::CourseMember>> {
        let url = format!(
            "{}/api/v1/courses/{}/users?include[]=enrollments",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_course_users(&self, course_id: i64, token: &str) -> Result<Vec<User>> {
        let url = format!(
            "{}/api/v1/courses/{}/users",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn get_single_course_assignment_submission(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
        token: &str,
    ) -> Result<Submission> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/submissions/{}?include[]=submission_comments",
            self.base_url.read().await,
            course_id,
            assignment_id,
            student_id,
        );
        let submission = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok(submission)
    }

    pub async fn list_course_assignment_submissions(
        &self,
        course_id: i64,
        assignment_id: i64,
        token: &str,
    ) -> Result<Vec<Submission>> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments/{}/submissions?include[]=submission_comments",
            self.base_url.read().await,
            course_id,
            assignment_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_course_students(&self, course_id: i64, token: &str) -> Result<Vec<User>> {
        let url = format!(
            "{}/api/v1/courses/{}/users?enrollment_type[]=student",
            self.base_url.read().await,
            course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_courses(&self, token: &str) -> Result<Vec<Course>> {
        let url = format!(
            "{}/api/v1/courses?include[]=teachers&include[]=term",
            self.base_url.read().await,
        );
        let all_courses = self.list_items(&url, token).await?;
        let filtered_courses: Vec<Course> = all_courses
            .into_iter()
            .filter(|course: &Course| !course.is_access_restricted())
            .collect();
        Ok(filtered_courses)
    }

    pub async fn get_course_syllabus(&self, course_id: i64, token: &str) -> Result<Course> {
        let url = format!(
            "{}/api/v1/courses/{}?include[]=syllabus_body",
            self.base_url.read().await,
            course_id,
        );
        self.get_json_with_token(&url, None::<&str>, token).await
    }

    async fn get_user_submissions_url(&self, course_id: i64, student_ids: &[i64]) -> String {
        let mut url = format!(
            "{}/api/v1/courses/{}/students/submissions?grouped=true&per_page=50",
            self.base_url.read().await,
            course_id
        );
        for student_id in student_ids {
            url += &format!("&student_ids[]={student_id}");
        }
        url
    }

    async fn list_user_submissions_inner(
        &self,
        course_id: i64,
        partition_id: usize,
        student_ids: &[i64],
        token: &str,
    ) -> Result<(usize, Vec<UserSubmissions>)> {
        let url = self.get_user_submissions_url(course_id, student_ids).await;
        let user_submissions = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok((partition_id, user_submissions))
    }

    pub async fn list_user_submissions(
        self: Arc<Self>,
        course_id: i64,
        student_ids: &[i64],
        token: &str,
    ) -> Result<Vec<UserSubmissions>> {
        const STUDENT_PER_PARITION: usize = 50;
        let num_students = student_ids.len();
        let num_partitions = if num_students.is_multiple_of(STUDENT_PER_PARITION) {
            num_students / STUDENT_PER_PARITION
        } else {
            num_students / STUDENT_PER_PARITION + 1
        };

        let mut tasks = JoinSet::new();
        let mut results = Vec::with_capacity(num_partitions);
        for i in 0..num_partitions {
            results.push(vec![]);
            let start = i * STUDENT_PER_PARITION;
            let end = if i == num_partitions - 1 {
                num_students
            } else {
                (i + 1) * STUDENT_PER_PARITION
            };

            let sub_student_ids = student_ids[start..end].to_vec();
            let cloned_token = token.to_owned();
            let cloned_self = self.clone();
            tasks.spawn(async move {
                cloned_self
                    .list_user_submissions_inner(course_id, i, &sub_student_ids, &cloned_token)
                    .await
            });
        }

        while let Some(res) = tasks.join_next().await {
            let res = res??;
            let partition_id = res.0;
            let partitioned_user_submissions = res.1;
            results[partition_id] = partitioned_user_submissions;
        }

        let mut user_submissions = vec![];
        for partitioned_user_submissions in results {
            user_submissions.extend(partitioned_user_submissions);
        }

        Ok(user_submissions)
    }

    pub async fn get_me(&self, token: &str) -> Result<User> {
        let url = format!("{}/api/v1/users/self", self.base_url.read().await);
        let me = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok(me)
    }

    // The feed grants access without a login. Keep it out of the cached User
    // and never request the feed itself with the Canvas bearer token.
    pub async fn get_calendar_feed(&self, base_url: &str, token: &str) -> Option<String> {
        #[derive(serde::Deserialize)]
        struct Profile {
            calendar: Option<CalendarLink>,
        }
        #[derive(serde::Deserialize)]
        struct CalendarLink {
            ics: Option<String>,
        }

        let url = format!("{base_url}/api/v1/users/self/profile");
        let profile: Profile = self.get_json_with_token(&url, None::<&str>, token).await.ok()?;
        let feed = profile.calendar?.ics?;
        let code = feed.strip_prefix(&format!("{base_url}/feeds/calendars/user_"))?.strip_suffix(".ics")?;
        if code.is_empty() || !code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
            return None;
        }
        Some(feed)
    }

    pub async fn test_credential(&self, token: &str) -> Result<User> {
        let base_url = self.base_url.read().await.clone();
        self.test_credential_at(token, &base_url).await
    }

    pub async fn test_credential_at(&self, token: &str, base_url: &str) -> Result<User> {
        // Use the same URL for dispatch and diagnostics if settings change during the request.
        let url = format!("{base_url}/api/v1/users/self");
        let result = self.get_json_with_token(&url, None::<&str>, token).await;
        tracing::info!(
            operation = "credential_test",
            endpoint = %crate::diagnostics::sanitize_url(&url),
            success = result.is_ok(),
            "Credential test completed"
        );
        result
    }

    async fn upload_submission_file_with(
        &self,
        params: &SubmissionUploadSuccessResponse,
        file_path: &str,
    ) -> Result<File> {
        let upload_params = &params.upload_params;
        let file_fs = fs::read(file_path)?;
        let file = multipart::Part::bytes(file_fs).file_name("filename.filetype");
        let form = reqwest::multipart::Form::new()
            .text("x-amz-credential", upload_params.x_amz_credential.clone())
            .text("x-amz-algorithm", upload_params.x_amz_algorithm.clone())
            .text("x-amz-date", upload_params.x_amz_date.clone())
            .text("x-amz-signature", upload_params.x_amz_signature.clone())
            .text("Filename", upload_params.filename.clone())
            .text("key", upload_params.key.clone())
            .text("acl", upload_params.acl.clone())
            .text("Policy", upload_params.policy.clone())
            .text(
                "success_action_redirect",
                upload_params.success_action_redirect.clone(),
            )
            .text("content-type", upload_params.content_type.clone())
            .part("file", file);

        let resp = self
            .cli
            .post(&params.upload_url)
            .multipart(form)
            .send()
            .await?
            .error_for_status()?;

        let bytes = resp.bytes().await?;
        let file = utils::json::parse_json(&bytes)?;
        Ok(file)
    }

    pub(crate) async fn submission_target(&self, course_id: i64, assignment_id: i64, token: String) -> SubmissionTarget {
        let base = self.base_url.read().await;
        SubmissionTarget {
            url: format!("{base}/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions"),
            assignment_id,
            token,
        }
    }

    async fn prepare_upload_submission_file(
        &self,
        target: &SubmissionTarget,
        file_path: &str,
        file_name: &str,
    ) -> Result<SubmissionUploadSuccessResponse> {
        let url = format!("{}/self/files", target.url);
        let metadata = fs::metadata(file_path)?;
        if !metadata.is_file() {
            let error_message = format!("{file_path} is not a valid file!");
            return Err(AppError::SubmissionUpload(error_message));
        }

        let form = [("name", file_name), ("size", &metadata.len().to_string())];
        let resp = self
            .post_form_with_token(&url, None::<&str>, &form, &target.token)
            .await?
            .error_for_status()?;
        let bytes = resp.bytes().await?;
        let result = match utils::json::parse_json::<SubmissionUploadResult>(&bytes)? {
            SubmissionUploadResult::Success(success_response) => success_response,
            SubmissionUploadResult::Error(error_response) => {
                return Err(AppError::SubmissionUpload(error_response.message))
            }
        };
        Ok(result)
    }

    pub async fn submit_assignment(
        &self,
        target: &SubmissionTarget,
        file_paths: &[String],
        comment: Option<&str>,
    ) -> Result<()> {
        let mut file_ids = vec![];
        for file_path in file_paths {
            let file_name = &get_file_name(file_path);
            let file = self
                .upload_submission_file(target, file_path, file_name)
                .await?;
            file_ids.push(file.id);
        }

        let mut form = vec![("submission[submission_type]", "online_upload".to_owned())];
        for file_id in file_ids {
            form.push(("submission[file_ids][]", file_id.to_string()));
        }
        if let Some(comment) = comment {
            form.push(("comment[text_comment]", comment.to_owned()));
        }
        // A successful upload only stages the files. A locked assignment can
        // even redirect this final POST to an HTML page with HTTP 200.
        #[derive(serde::Deserialize)]
        struct Receipt {
            assignment_id: i64,
            workflow_state: crate::model::WorkflowState,
            submitted_at: Option<String>,
        }
        use crate::model::WorkflowState::{Graded, PendingReview, Submitted};

        let unconfirmed = || AppError::SubmissionUpload(
            "未能确认提交结果，请先在 Canvas 中核对提交记录。".into(),
        );
        let response = self.post_form_with_token(&target.url, None::<&str>, &form, &target.token)
            .await.map_err(|_| unconfirmed())?;
        if !response.status().is_success() {
            return Err(AppError::SubmissionUpload(format!(
                "Canvas 返回 HTTP {}，请先核对提交记录。", response.status().as_u16()
            )));
        }
        let receipt: Receipt = self.parse_response_json(response).await.map_err(|_| unconfirmed())?;
        let submitted = matches!(receipt.workflow_state, Submitted | PendingReview)
            || (receipt.workflow_state == Graded && receipt.submitted_at.is_some_and(|date| !date.is_empty()));
        if receipt.assignment_id != target.assignment_id || !submitted {
            return Err(unconfirmed());
        }
        Ok(())
    }

    // Reference: https://canvas.instructure.com/doc/api/file.file_uploads.html
    pub async fn upload_submission_file(
        &self,
        target: &SubmissionTarget,
        file_path: &str,
        file_name: &str,
    ) -> Result<File> {
        // Step 1: Telling Canvas about the file upload and getting a token
        let params = self
            .prepare_upload_submission_file(target, file_path, file_name)
            .await?;
        // Step 2: Upload the file data to the URL given in the previous response
        let file = self.upload_submission_file_with(&params, file_path).await?;
        Ok(file)
    }

    #[allow(dead_code)]
    pub async fn list_ta_courses(&self, token: &str) -> Result<Vec<Course>> {
        let url = format!(
            "{}/api/v1/courses?include[]=teachers&include[]=term&enrollment_type=ta",
            self.base_url.read().await,
        );
        self.list_items(&url, token).await
    }

    #[allow(dead_code)]
    pub async fn list_teacher_courses(&self, token: &str) -> Result<Vec<Course>> {
        let url = format!(
            "{}/api/v1/courses?include[]=teachers&include[]=term&enrollment_type=teacher",
            self.base_url.read().await,
        );
        self.list_items(&url, token).await
    }

    pub async fn get_my_single_submission(
        &self,
        course_id: i64,
        assignment_id: i64,
        token: &str,
    ) -> Result<Submission> {
        let url =
            format!(
            "{}/api/v1/courses/{}/assignments/{}/submissions/self?include[]=submission_comments",
            self.base_url.read().await, course_id, assignment_id,
        );
        let submission = self.get_json_with_token(&url, None::<&str>, token).await?;
        Ok(submission)
    }

    pub async fn list_course_assignments(
        &self,
        course_id: i64,
        token: &str,
    ) -> Result<Vec<Assignment>> {
        let url = format!(
            "{}/api/v1/courses/{}/assignments?include[]=submission&include[]=overrides&include[]=all_dates&include[]=score_statistics",
            self.base_url.read().await, course_id
        );
        self.list_items(&url, token).await
    }

    pub async fn list_current_term_courses(&self, token: &str) -> Result<Vec<Course>> {
        let url = format!(
            "{}/api/v1/courses?include[]=teachers&include[]=term&enrollment_state=active",
            self.base_url.read().await
        );
        self.list_items(&url, token).await
    }

    pub async fn collect_relationship(self: Arc<Self>, token: &str) -> Result<RelationshipTopo> {
        let courses = self.list_current_term_courses(token).await?;
        let mut user_set = HashSet::new();
        let mut nodes = vec![];
        let mut edges = vec![];
        let me = self.get_me(token).await?;
        let mut tasks = JoinSet::new();
        for course in courses.into_iter() {
            let self_cloned = self.clone();
            let token_cloned = token.to_string();
            tasks.spawn(async move {
                let course_users = self_cloned
                    .list_course_users(course.id, &token_cloned)
                    .await
                    .unwrap_or_default();
                (course, course_users)
            });
        }
        while let Some(res) = tasks.join_next().await {
            let res = res?;
            let course = res.0;
            let course_users = res.1;
            nodes.push(RelationshipNode {
                id: course.id.to_string(),
                label: course.name,
                node_type: RelationshipNodeType::Course,
            });
            for user in course_users {
                let node_type = if user.id == me.id {
                    RelationshipNodeType::Me
                } else {
                    RelationshipNodeType::Default
                };
                if !user_set.contains(&user.id) {
                    user_set.insert(user.id);
                    nodes.push(RelationshipNode {
                        id: user.id.to_string(),
                        label: user.name,
                        node_type,
                    });
                }
                edges.push(RelationshipEdge {
                    source: course.id.to_string(),
                    target: user.id.to_string(),
                });
            }
        }
        let topo = RelationshipTopo { nodes, edges };
        Ok(topo)
    }
}

#[cfg(test)]
mod mock_tests {
    use super::{Client, PREVIEW_FILE_LIMIT};
    use crate::model::File;
    use httpmock::prelude::*;
    use serde_json::json;

    fn create_test_client(mock_server_url: &str) -> Client {
        Client::new_without_proxy(mock_server_url, "", "", "", None)
    }

    #[tokio::test]
    async fn calendar_feed_only_returns_the_personal_link_on_the_selected_canvas_origin() {
        let server = MockServer::start();
        let client = create_test_client("https://other.example.invalid");
        client.set_debug_mode(true);
        let feed = server.url("/feeds/calendars/user_private-code.ics");
        for (body, expected) in [
            (json!({"calendar": {"ics": feed}, "name": "private-name"}), Some(feed.clone())),
            (json!({"calendar": null}), None),
            (json!({"calendar": {"ics": "https://other.example.invalid/feeds/calendars/user_test.ics"}}), None),
            (json!({"calendar": {"ics": server.url("/feeds/calendars/course_not_personal.ics")}}), None),
            (json!({"calendar": {"ics": format!("{feed}?token=private-query")}}), None),
        ] {
            let mut profile = server.mock(|when, then| {
                when.method(GET).path("/api/v1/users/self/profile").header("authorization", "Bearer private-token");
                then.json_body(body);
            });
            assert_eq!(client.get_calendar_feed(&server.base_url(), "private-token").await, expected);
            profile.assert_hits(1);
            profile.delete();
        }
        let logs = client.list_network_logs().await;
        assert_eq!(logs.len(), 5);
        assert!(!format!("{logs:?}").contains("private-"));
    }


    #[tokio::test]
    async fn downloads_absent_and_existing_targets_atomically_without_leaking_canvas_credentials() {
        use std::fs;
        let canvas = MockServer::start_async().await;
        let other = MockServer::start_async().await;
        let same_origin = canvas.mock_async(|when, then| {
            when.method(GET).path("/course").header("Authorization", "Bearer canvas-token");
            then.status(200).body("updated");
        }).await;
        let leaked_token = other.mock_async(|when, then| {
            when.method(GET).path("/external").header("Authorization", "Bearer canvas-token");
            then.status(403);
        }).await;
        let external = other.mock_async(|when, then| {
            when.method(GET).path("/external");
            then.status(200).body("external");
        }).await;
        let client = create_test_client(&canvas.base_url());
        let folder = std::env::temp_dir().join(format!("canvas-download-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("讲义.pdf");
        fs::write(&path, "original").unwrap();
        let same = File { url: "/course".into(), ..Default::default() };
        client.download_file_to_path(&same, "canvas-token", &path, |_| {}).await.unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"updated");
        let other_file = File { url: other.url("/external"), ..Default::default() };
        assert_eq!(client.download_file_bytes(&other_file, "canvas-token").await.unwrap(), b"external");
        let directory = folder.join("directory");
        fs::create_dir(&directory).unwrap();
        assert!(client.download_file_to_path(&other_file, "canvas-token", &directory, |_| {}).await.is_err());
        assert!(!fs::read_dir(&folder).unwrap().any(|entry| entry.unwrap().path().extension().is_some_and(|ext| ext == "part")));
        same_origin.assert_async().await;
        leaked_token.assert_hits_async(0).await;
        external.assert_hits_async(2).await;
        fs::remove_dir_all(folder).unwrap();
    }



    #[tokio::test]
    async fn absent_download_links_do_not_resolve_to_the_canvas_homepage() {
        let server = MockServer::start();
        let home = server.mock(|when, then| {
            when.method(GET).path("/");
            then.status(200).body("homepage");
        });
        let client = create_test_client(&server.base_url());
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("answer.pdf");
        std::fs::write(&path, "original").unwrap();
        for url in ["", "  "] {
            let file = File { url: url.into(), ..Default::default() };
            assert!(client.download_file_bytes(&file, "token").await.is_err());
            assert!(client.download_file_to_path(&file, "token", &path, |_| {}).await.is_err());
        }
        home.assert_hits(0);
        assert_eq!(std::fs::read(path).unwrap(), b"original");
    }

    #[tokio::test]
    async fn incomplete_downloads_never_replace_a_file_or_provide_bytes_for_upload() {
        let server = MockServer::start();
        let client = create_test_client(&server.base_url());
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("讲义.pdf");
        std::fs::write(&path, b"original").unwrap();
        let file = File { url: "/slides".into(), size: 6, ..Default::default() };
        for (status, body) in [(204, ""), (206, "abcdef"), (200, "ab"), (200, "too long")] {
            let mut response = server.mock(|when, then| {
                when.method(GET).path("/slides");
                then.status(status).body(body);
            });
            let result = client.download_file_to_path(&file, "token", &path, |_| {}).await;
            assert_eq!(std::fs::read(&path).unwrap(), b"original", "HTTP {status}");
            assert!(result.is_err());
            assert!(client.download_file_bytes(&file, "token").await.is_err());
            assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
            response.delete();
        }
        server.mock(|when, then| {
            when.method(GET).path("/slides");
            then.status(200).body("abcdef");
        });
        client.download_file_to_path(&file, "token", &path, |_| {}).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abcdef");
        assert_eq!(client.download_file_bytes(&file, "token").await.unwrap(), b"abcdef");
    }

    #[tokio::test]
    async fn canvas_pagination_stops_when_link_has_no_next_relation() {
        let server = MockServer::start();
        let first_page = server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "1");
            then.status(200).header("Link", "</items?page=2>; rel=\"next\", </items?page=2>; rel=\"last\"")
                .json_body(json!([1, 2]));
        });
        let last_page = server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "2");
            then.status(200).header("Link", "</items?page=1>; rel=\"prev\"").json_body(json!([3]));
        });
        let extra_page = server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "3");
            then.status(200).json_body(json!([]));
        });
        let client = create_test_client(&server.base_url());
        assert_eq!(client.list_items::<u64>(&server.url("/items"), "token").await.unwrap(), vec![1, 2, 3]);
        first_page.assert_hits(1);
        last_page.assert_hits(1);
        extra_page.assert_hits(0);
    }

    #[tokio::test]
    async fn canvas_pagination_without_link_stops_on_an_empty_page() {
        let server = MockServer::start();
        let first_page = server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "1");
            then.status(200).json_body(json!([1]));
        });
        let empty_page = server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let client = create_test_client(&server.base_url());
        assert_eq!(client.list_items::<u64>(&server.url("/items"), "token").await.unwrap(), vec![1]);
        first_page.assert_hits(1);
        empty_page.assert_hits(1);
    }

    #[tokio::test]
    async fn onboarding_credential_test_uses_selected_endpoint_without_changing_active_account() {
        let active = MockServer::start();
        let selected = MockServer::start();
        let active_mock = active.mock(|when, then| {
            when.method(GET).path("/api/v1/users/self");
            then.status(401);
        });
        let selected_mock = selected.mock(|when, then| {
            when.method(GET).path("/api/v1/users/self")
                .header("Authorization", "Bearer selected-token");
            then.status(200).json_body(serde_json::to_value(crate::model::User {
                id: 9, ..Default::default()
            }).unwrap());
        });
        let client = create_test_client(&active.base_url());
        assert_eq!(client.test_credential_at("selected-token", &selected.base_url()).await.unwrap().id, 9);
        active_mock.assert_hits(0);
        selected_mock.assert();
        assert!(client.test_credential("active-token").await.is_err());
        active_mock.assert();
    }

    #[tokio::test]
    async fn test_credential_uses_current_endpoint_and_preserves_http_errors() {
        let first = MockServer::start();
        let second = MockServer::start();
        let user = crate::model::User {
            id: 7,
            ..Default::default()
        };
        let accepted = first.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/users/self")
                .header("Authorization", "Bearer supplied-credential");
            then.status(200)
                .json_body(serde_json::to_value(&user).unwrap());
        });
        let rejected = second.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/users/self")
                .header("Authorization", "Bearer supplied-credential");
            then.status(401);
        });
        let client = create_test_client(&first.base_url());
        assert_eq!(
            client.test_credential("supplied-credential").await.unwrap().id,
            7
        );
        client.set_base_url(second.base_url()).await;
        let error = client
            .test_credential("supplied-credential")
            .await
            .unwrap_err();
        assert!(matches!(error, crate::error::AppError::Network(error)
            if error.status() == Some(reqwest::StatusCode::UNAUTHORIZED)));
        accepted.assert();
        rejected.assert();
    }

    #[tokio::test]
    async fn course_roster_preserves_enrollment_roles_and_dates() {
        let server = MockServer::start();
        let user = |id| {
            serde_json::to_value(crate::model::User { id, ..Default::default() }).unwrap()
        };
        let mut student = user(9);
        student["enrollments"] = json!([{
            "type": "StudentEnrollment",
            "role": "StudentEnrollment",
            "created_at": "2026-09-01T08:00:00Z"
        }]);
        let first = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/5/users")
                .header("Authorization", "Bearer test-token")
                .query_param("include[]", "enrollments")
                .query_param("page", "1");
            then.status(200).json_body(json!([user(8), student]));
        });
        let last = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/5/users")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });

        let client = create_test_client(&server.base_url());
        let members = client.list_course_members(5, "test-token").await.unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].user.id, 8);
        assert!(members[0].enrollments.is_none());
        assert_eq!(members[1].user.id, 9);
        let enrollment = &members[1].enrollments.as_ref().unwrap()[0];
        assert_eq!(enrollment.role.as_deref(), Some("StudentEnrollment"));
        assert_eq!(enrollment.enrollment_type.as_deref(), Some("StudentEnrollment"));
        assert_eq!(enrollment.created_at.as_deref(), Some("2026-09-01T08:00:00Z"));
        first.assert();
        last.assert();
    }

    #[tokio::test]
    async fn test_list_calendar_assignments_with_only_lock_dates_returns_closed_assignments() {
        let server = MockServer::start();
        let assignment = |id, due_at: Option<&str>, lock_at: Option<&str>| {
            crate::model::CalendarEvent {
                assignment: crate::model::Assignment {
                    id,
                    due_at: due_at.map(str::to_owned),
                    lock_at: lock_at.map(str::to_owned),
                    ..Default::default()
                },
                ..Default::default()
            }
        };
        let past = "2024-04-01T10:00:00Z";
        let first = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .header("Authorization", "Bearer test-token")
                .query_param("type", "assignment")
                .query_param("undated", "true")
                .query_param("context_codes[]", "course_37")
                .query_param("page", "1");
            then.status(200).json_body_obj(&[
                assignment(1, None, Some(past)),
                assignment(2, None, None),
                assignment(3, Some(past), Some(past)),
            ]);
        });
        let last = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("undated", "true")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let client = create_test_client(&server.base_url());
        let events = client
            .list_calendar_assignments_with_only_lock_dates("test-token", &["course_37".to_owned()])
            .await
            .unwrap();

        assert_eq!(events, vec![assignment(1, None, Some(past))]);
        first.assert();
        last.assert();
    }

    #[tokio::test]
    async fn calendar_submission_lookup_preserves_other_courses_and_unknown_status() {
        use crate::model::{Assignment, CalendarEvent, Submission, WorkflowState};

        let server = MockServer::start();
        let successful = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/37/students/submissions")
                .query_param("assignment_ids[]", "1")
                .query_param("assignment_ids[]", "2")
                .query_param("page", "1");
            then.status(200)
                .header("Link", "<https://example.test/>; rel=\"current\"")
                .json_body_obj(&[Submission {
                    assignment_id: 1,
                    workflow_state: WorkflowState::Unsubmitted,
                    ..Default::default()
                }]);
        });
        let failed = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/38/students/submissions");
            then.status(403);
        });
        let individual = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/37/assignments/2/submissions/self");
            then.status(200).json_body_obj(&Submission {
                assignment_id: 2,
                workflow_state: WorkflowState::Submitted,
                submitted_at: Some("2026-10-01T10:00:00Z".into()),
                ..Default::default()
            });
        });
        let unavailable = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/38/assignments/3/submissions/self");
            then.status(403);
        });
        let event = |course_id, id, user_submitted| CalendarEvent {
            context_code: format!("course_{course_id}"),
            assignment: Assignment {
                id,
                course_id,
                published: true,
                user_submitted: Some(user_submitted),
                ..Default::default()
            },
            ..Default::default()
        };
        let staff = event(41, 4, true);
        let mut unpublished = event(37, 5, false);
        unpublished.assignment.published = false;
        let mut events = vec![
            event(37, 1, true),
            event(37, 2, false),
            event(38, 3, false),
            staff.clone(),
            unpublished.clone(),
        ];
        let client = create_test_client(&server.base_url());
        assert!(
            !client
                .refresh_calendar_submissions("test-token", &mut events, &[37, 38])
                .await
        );
        assert_eq!(
            events[0]
                .assignment
                .submission
                .as_ref()
                .unwrap()
                .workflow_state,
            WorkflowState::Unsubmitted
        );
        assert_eq!(events[0].assignment.user_submitted, None);
        assert_eq!(
            events[1]
                .assignment
                .submission
                .as_ref()
                .unwrap()
                .workflow_state,
            WorkflowState::Submitted
        );
        assert!(
            events[2].assignment.submission.is_none()
                && events[2].assignment.user_submitted.is_none()
        );
        assert_eq!(events[3], staff);
        assert_eq!(events[4], unpublished);
        successful.assert_hits(1);
        failed.assert_hits(1);
        individual.assert_hits(1);
        unavailable.assert_hits(1);
    }

    #[tokio::test]
    async fn test_student_calendar_lock_dates_requests_only_undated_assignments() {
        let server = MockServer::start();
        let date = "2026-11-29T10:00:00Z";
        let assignment = |id, due_at, lock_at, published| crate::model::Assignment {
            id,
            course_id: 37,
            due_at,
            lock_at,
            published,
            ..Default::default()
        };
        let closed = assignment(1, None, Some(date.to_owned()), true);
        let first = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/37/assignments")
                .query_param("bucket", "undated")
                .query_param("override_assignment_dates", "true")
                .query_param("page", "1");
            then.status(200).json_body_obj(&[
                closed.clone(),
                assignment(2, None, None, true),
                assignment(3, Some(date.to_owned()), Some(date.to_owned()), true),
                assignment(4, None, Some(date.to_owned()), false),
            ]);
        });
        let last = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/37/assignments")
                .query_param("bucket", "undated")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let client = create_test_client(&server.base_url());
        let assignments = client
            .list_student_calendar_lock_dates("test-token", 37)
            .await
            .unwrap();

        assert_eq!(assignments, vec![closed]);
        first.assert();
        last.assert();
    }

    #[tokio::test]
    async fn test_read_canvas_preview_file_reads_prefix_or_full_text_with_canvas_auth() {
        let server = MockServer::start();
        let body = "word ".repeat(2000);
        let metadata = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/files/42")
                .header("Authorization", "Bearer test-token");
            then.status(200).json_body_obj(&crate::model::File {
                id: 42,
                url: "/files/42/download".to_owned(),
                ..Default::default()
            });
        });
        let download = server.mock(|when, then| {
            when.method(GET)
                .path("/files/42/download")
                .header("Authorization", "Bearer test-token");
            then.status(200).body(&body);
        });
        let client = create_test_client(&server.base_url());
        let sample = client.read_canvas_preview_file(42, "test-token", true).await.unwrap();
        let text = client.read_canvas_preview_file(42, "test-token", false).await.unwrap();

        assert_eq!(sample, body.as_bytes()[..8192]);
        assert_eq!(text, body.as_bytes());
        metadata.assert_hits(2);
        download.assert_hits(2);
    }

    #[tokio::test]
    async fn test_read_canvas_preview_file_follows_archive_download_redirect() {
        let server = MockServer::start();
        let storage = MockServer::start();
        let zip = b"PK\x05\x06\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0";
        let redirect_url = format!("{}/archive.zip", storage.base_url());
        let metadata = server.mock(|when, then| {
            when.method(GET).path("/api/v1/files/43");
            then.status(200).json_body_obj(&File {
                id: 43,
                display_name: "archive.zip".into(),
                url: "/files/43/download".into(),
                size: zip.len() as u64,
                ..Default::default()
            });
        });
        let redirect = server.mock(|when, then| {
            when.method(GET)
                .path("/files/43/download")
                .header("Authorization", "Bearer test-token");
            then.status(302).header("Location", &redirect_url);
        });
        let unauthorized = storage.mock(|when, then| {
            when.method(GET).path("/archive.zip").header_exists("Authorization");
            then.status(403);
        });
        let archive = storage.mock(|when, then| {
            when.method(GET).path("/archive.zip");
            then.status(200).header("Content-Type", "application/zip").body(zip);
        });

        let client = create_test_client(&server.base_url());
        let content = client.read_canvas_preview_file(43, "test-token", false).await.unwrap();
        assert_eq!(content, zip);
        metadata.assert();
        redirect.assert();
        archive.assert();
        unauthorized.assert_hits(0);
    }

    #[tokio::test]
    async fn test_read_canvas_preview_file_rejects_oversized_archive_before_downloading() {
        let server = MockServer::start();
        let metadata = server.mock(|when, then| {
            when.method(GET).path("/api/v1/files/44");
            then.status(200).json_body_obj(&File {
                id: 44,
                display_name: "large.zip".into(),
                url: "/files/44/download".into(),
                size: PREVIEW_FILE_LIMIT as u64 + 1,
                ..Default::default()
            });
        });
        let download = server.mock(|when, then| {
            when.method(GET).path("/files/44/download");
            then.status(200);
        });

        let client = create_test_client(&server.base_url());
        let error = client.read_canvas_preview_file(44, "test-token", false).await.unwrap_err();
        assert_eq!(error.to_string(), "文件过大（超过 64 MB），请下载到本地查看");
        metadata.assert();
        download.assert_hits(0);
    }

    #[tokio::test]
    async fn test_read_canvas_preview_file_keeps_token_off_cross_origin_requests() {
        let server = MockServer::start();
        let storage = MockServer::start();
        let metadata = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/files/42")
                .header("Authorization", "Bearer test-token");
            then.status(200).json_body_obj(&crate::model::File {
                id: 42,
                url: format!("{}/document?signature=test", storage.base_url()),
                ..Default::default()
            });
        });
        let unauthorized = storage.mock(|when, then| {
            when.method(GET).path("/document").header_exists("Authorization");
            then.status(403);
        });
        let download = storage.mock(|when, then| {
            when.method(GET).path("/document").query_param("signature", "test");
            then.status(200).body("preview");
        });
        let client = create_test_client(&server.base_url());
        let text = client.read_canvas_preview_file(42, "test-token", false).await.unwrap();

        assert_eq!(text, b"preview");
        metadata.assert();
        download.assert();
        unauthorized.assert_hits(0);
    }

    #[tokio::test]
    async fn test_get_file_preview_session_url_returns_the_browser_session() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let file_id = 42i64;
        let preview_path = "/courses/7/files/42/file_preview?annotate&verifier=test-verifier";
        let return_to = format!("{}{}", server.base_url(), preview_path);
        let expected_session_url = format!("{}/opaque-preview-session", server.base_url());

        let file_mock = server.mock(|when, then| {
            when.method(GET)
                .path(format!("/api/v1/files/{file_id}"))
                .query_param("include[]", "enhanced_preview_url")
                .header("Authorization", format!("Bearer {token}"));
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!({
                    "id": file_id,
                    "uuid": "file-uuid",
                    "folder_id": 9,
                    "display_name": "slides.pptx",
                    "filename": "slides.pptx",
                    "url": format!("{}/files/{file_id}/download", server.base_url()),
                    "size": 1234,
                    "locked": false,
                    "mime_class": "ppt",
                    "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    "preview_url": preview_path
                }));
        });
        let session_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/login/session_token")
                .query_param("return_to", return_to.as_str())
                .header("Authorization", format!("Bearer {token}"));
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!({ "session_url": expected_session_url }));
        });
        let web_session_mock = server.mock(|when, then| {
            when.method(GET).path("/opaque-preview-session");
            then.status(200);
        });
        let client = create_test_client(&server.base_url());
        let preview_url = client
            .get_file_preview_session_url(file_id, token)
            .await
            .unwrap();

        assert_eq!(preview_url, expected_session_url);
        file_mock.assert();
        session_mock.assert();
        web_session_mock.assert_hits(0);
    }

    #[tokio::test]
    async fn test_get_file_preview_session_url_requires_enhanced_preview() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let file_id = 42i64;

        let file_mock = server.mock(|when, then| {
            when.method(GET)
                .path(format!("/api/v1/files/{file_id}"))
                .query_param("include[]", "enhanced_preview_url");
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!({
                    "id": file_id,
                    "uuid": "file-uuid",
                    "folder_id": 9,
                    "display_name": "slides.pptx",
                    "filename": "slides.pptx",
                    "url": format!("{}/files/{file_id}/download", server.base_url()),
                    "size": 1234,
                    "locked": false,
                    "mime_class": "ppt",
                    "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                }));
        });

        let client = create_test_client(&server.base_url());
        let error = client
            .get_file_preview_session_url(file_id, token)
            .await
            .unwrap_err();

        assert!(error.to_string().contains("enhanced preview URL"));
        file_mock.assert();
    }

    #[tokio::test]
    async fn test_list_courses() {
        let server = MockServer::start();
        let token = "test_token_12345";

        let page1_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses")
                .query_param("include[]", "teachers")
                .query_param("include[]", "term")
                .query_param("page", "1")
                .query_param("per_page", "100");
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!([
                    {
                        "id": 1,
                        "uuid": "course-uuid-1",
                        "name": "Mathematics 101",
                        "course_code": "MATH101",
                        "enrollments": [],
                        "teachers": [
                            {
                                "id": 10,
                                "anonymous_id": "anon-teacher-1",
                                "display_name": "Prof. Smith",
                                "avatar_image_url": "",
                                "html_url": ""
                            }
                        ],
                        "term": {
                            "id": 2024,
                            "name": "Fall 2024",
                            "start_at": "2024-09-01T00:00:00Z",
                            "end_at": null,
                            "created_at": "2024-06-01T00:00:00Z",
                            "workflow_state": "active"
                        },
                        "syllabus_body": ""
                    },
                    {
                        "id": 2,
                        "uuid": "course-uuid-2",
                        "name": "Restricted Course",
                        "course_code": "RESTRCT",
                        "enrollments": [],
                        "teachers": [
                            {
                                "id": 20,
                                "anonymous_id": "anon-teacher-2",
                                "display_name": "Prof. Jones",
                                "avatar_image_url": "",
                                "html_url": ""
                            }
                        ],
                        "term": {
                            "id": 2024,
                            "name": "Fall 2024",
                            "start_at": "2024-09-01T00:00:00Z",
                            "end_at": null,
                            "created_at": "2024-06-01T00:00:00Z",
                            "workflow_state": "active"
                        },
                        "syllabus_body": "",
                        "access_restricted_by_date": true
                    }
                ]));
        });

        let page2_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses")
                .query_param("include[]", "teachers")
                .query_param("include[]", "term")
                .query_param("page", "2")
                .query_param("per_page", "100");
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!([]));
        });

        let client = create_test_client(&server.base_url());
        let courses = client.list_courses(token).await.unwrap();

        assert_eq!(courses.len(), 1);
        assert_eq!(courses[0].id, 1);
        assert_eq!(courses[0].name, "Mathematics 101");
        assert_eq!(courses[0].teachers[0].display_name, "Prof. Smith");

        page1_mock.assert();
        page2_mock.assert();
    }

    #[tokio::test]
    async fn test_get_course_syllabus() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 42i64;

        let mock = server.mock(|when, then| {
            when.method(GET)
                .path(format!("/api/v1/courses/{course_id}"))
                .query_param("include[]", "syllabus_body");
            then.status(200)
                .header("Content-Type", "application/json")
                .json_body(json!({
                    "id": course_id,
                    "uuid": "course-uuid-syllabus",
                    "name": "Physics 201",
                    "course_code": "PHYS201",
                    "enrollments": [],
                    "teachers": [
                        {
                            "id": 30,
                            "anonymous_id": "anon-physics",
                            "display_name": "Dr. Einstein",
                            "avatar_image_url": "",
                            "html_url": ""
                        }
                    ],
                    "term": {
                        "id": 2024,
                        "name": "Fall 2024",
                        "start_at": "2024-09-01T00:00:00Z",
                        "end_at": null,
                        "created_at": "2024-06-01T00:00:00Z",
                        "workflow_state": "active"
                    },
                    "syllabus_body": "<p>Welcome to Physics 201! This course covers...</p>"
                }));
        });

        let client = create_test_client(&server.base_url());
        let course = client.get_course_syllabus(course_id, token).await.unwrap();

        assert_eq!(course.id, course_id);
        assert_eq!(course.name, "Physics 201");
        assert_eq!(course.syllabus_body, "<p>Welcome to Physics 201! This course covers...</p>");
        assert_eq!(course.teachers[0].display_name, "Dr. Einstein");

        mock.assert();
    }

    #[tokio::test]
    async fn test_get_course_syllabus_without_published_body() {
        for body in [
            json!({"id": 42, "syllabus_body": null}),
            json!({"id": 42}),
            json!({"id": 42, "syllabus_body": ""}),
        ] {
            let server = MockServer::start();
            let mock = server.mock(|when, then| {
                when.method(GET)
                    .path("/api/v1/courses/42")
                    .query_param("include[]", "syllabus_body");
                then.status(200).json_body(body.clone());
            });
            let course = create_test_client(&server.base_url())
                .get_course_syllabus(42, "test-token")
                .await
                .unwrap();
            assert_eq!(course.id, 42);
            assert!(course.syllabus_body.is_empty());
            mock.assert();
        }
    }

    #[tokio::test]
    async fn submit_assignment_requires_confirmation_after_file_upload() {
        let server = MockServer::start();
        let client = create_test_client(&server.base_url());
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("answer.txt");
        std::fs::write(&path, "answer").unwrap();
        let paths = [path.to_string_lossy().into_owned()];
        let endpoint = "/api/v1/courses/7/assignments/8/submissions";
        let target = client.submission_target(7, 8, "token".into()).await;
        let other = MockServer::start();
        let unexpected = other.mock(|_, then| { then.status(401); });
        client.set_base_url(other.base_url()).await;
        server.mock(|when, then| {
            when.method(POST).path(format!("{endpoint}/self/files")).header("authorization", "Bearer token");
            then.json_body(json!({ "upload_url": server.url("/upload") }));
        });
        let upload = server.mock(|when, then| {
            when.method(POST).path("/upload");
            then.status(201).json_body_obj(&File { id: 42, ..Default::default() });
        });
        server.mock(|when, then| {
            when.method(GET).path("/locked");
            then.status(200).body("<html>Assignment locked</html>");
        });

        let date = Some("2026-12-01T01:00:00Z");
        let cases = [
            (201, 8, "submitted", date, true),
            (201, 8, "pending_review", date, true),
            (200, 8, "graded", date, true),
            (200, 8, "graded", None, false),
            (422, 8, "submitted", date, false),
            (302, 8, "submitted", date, false),
            (200, 9, "submitted", date, false),
            (200, 8, "unsubmitted", None, false),
        ];
        for (status, assignment, state, submitted_at, accepted) in cases {
            let mut submit = server.mock(|when, then| {
                when.method(POST).path(endpoint).header("authorization", "Bearer token")
                    .body_contains("submission%5Bfile_ids%5D%5B%5D=42");
                if status == 302 {
                    then.status(status).header("Location", server.url("/locked"));
                } else {
                    then.status(status).json_body(json!({
                        "assignment_id": assignment, "workflow_state": state, "submitted_at": submitted_at
                    }));
                }
            });
            let result = client.submit_assignment(&target, &paths, None).await;
            submit.assert_hits(1);
            assert_eq!(result.is_ok(), accepted, "HTTP {status}, assignment {assignment}, {state}");
            submit.delete();
        }
        upload.assert_hits(cases.len());
        unexpected.assert_hits(0);
    }

    #[tokio::test]
    async fn test_list_submissions_paginates_without_live_canvas() {
        let server = MockServer::start();
        let mut pages = Vec::new();
        for page in 1..=3 {
            pages.push(server.mock(|when, then| {
                when.method(GET)
                    .path("/api/v1/courses/7/assignments/8/submissions")
                    .header("Authorization", "Bearer test-token")
                    .query_param("include[]", "submission_comments")
                    .query_param("per_page", "100")
                    .query_param("page", page.to_string());
                let body = if page < 3 {
                    json!([{"id": page, "assignment_id": 8, "user_id": 10,
                        "late": false, "workflow_state": "submitted"}])
                } else { json!([]) };
                then.status(200).json_body(body);
            }));
        }
        let submissions = create_test_client(&server.base_url())
            .list_course_assignment_submissions(7, 8, "test-token").await.unwrap();
        assert_eq!(submissions.iter().map(|item| item.id).collect::<Vec<_>>(), vec![1, 2]);
        assert!(submissions.iter().all(|item| item.assignment_id == 8));
        for page in pages { page.assert_hits(1); }
    }

    #[tokio::test]
    async fn test_list_submissions_propagates_http_failure_without_live_canvas() {
        let server = MockServer::start();
        let denied = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/7/assignments/8/submissions");
            then.status(401);
        });
        assert!(create_test_client(&server.base_url())
            .list_course_assignment_submissions(7, 8, "test-token").await.is_err());
        denied.assert_hits(1);
    }


    #[tokio::test]
    async fn test_update_grade_with_grade_and_comment() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 1i64;
        let assignment_id = 10i64;
        let student_id = 100i64;

        let mock = server.mock(|when, then| {
            when.method(PUT)
                .path(format!(
                    "/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions/{student_id}"
                ))
                .body_contains("submission%5Bposted_grade%5D=95")
                .body_contains("comment%5Btext_comment%5D=Good+job");
            then.status(200);
        });

        let client = create_test_client(&server.base_url());
        client
            .update_grade(course_id, assignment_id, student_id, Some("95"), Some("Good job"), token)
            .await
            .unwrap();

        mock.assert();
    }

    #[tokio::test]
    async fn test_update_grade_with_grade_only() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 1i64;
        let assignment_id = 10i64;
        let student_id = 100i64;

        let mock = server.mock(|when, then| {
            when.method(PUT)
                .path(format!(
                    "/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions/{student_id}"
                ))
                .body("submission%5Bposted_grade%5D=88.5");
            then.status(200);
        });

        let client = create_test_client(&server.base_url());
        client
            .update_grade(course_id, assignment_id, student_id, Some("88.5"), None, token)
            .await
            .unwrap();

        mock.assert();
    }

    #[tokio::test]
    async fn test_update_grade_with_comment_only() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 1i64;
        let assignment_id = 10i64;
        let student_id = 100i64;

        let mock = server.mock(|when, then| {
            when.method(PUT)
                .path(format!(
                    "/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions/{student_id}"
                ))
                .body("comment%5Btext_comment%5D=Great+work");
            then.status(200);
        });

        let client = create_test_client(&server.base_url());
        client
            .update_grade(course_id, assignment_id, student_id, None, Some("Great work"), token)
            .await
            .unwrap();

        mock.assert();
    }

    #[tokio::test]
    async fn test_update_grade_api_error() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 1i64;
        let assignment_id = 10i64;
        let student_id = 100i64;

        let mock = server.mock(|when, then| {
            when.method(PUT)
                .path(format!(
                    "/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions/{student_id}"
                ))
                .body_contains("submission%5Bposted_grade%5D=90");
            then.status(400)
                .json_body(json!({"errors": [{"message": "invalid args"}]}));
        });

        let client = create_test_client(&server.base_url());
        let result = client
            .update_grade(course_id, assignment_id, student_id, Some("90"), None, token)
            .await;

        assert!(result.is_err());
        mock.assert();
    }

    #[tokio::test]
    async fn test_update_grade_empty_body() {
        let server = MockServer::start();
        let token = "test_token_12345";
        let course_id = 1i64;
        let assignment_id = 10i64;
        let student_id = 100i64;

        let mock = server.mock(|when, then| {
            when.method(PUT)
                .path(format!(
                    "/api/v1/courses/{course_id}/assignments/{assignment_id}/submissions/{student_id}"
                ))
                .body("")
                .header("Authorization", format!("Bearer {token}"));
            then.status(200);
        });

        let client = create_test_client(&server.base_url());
        client
            .update_grade(course_id, assignment_id, student_id, None, None, token)
            .await
            .unwrap();

        mock.assert();
    }
}

#[cfg(test)]
mod test {
    use crate::{
        client::Client,
        error::Result,
        model::{Course, EnrollmentRole},
    };
    use std::collections::HashMap;

    fn os_env_hashmap() -> HashMap<String, String> {
        let mut map = HashMap::new();
        use std::env;
        for (key, val) in env::vars_os() {
            // Use pattern bindings instead of testing .is_some() followed by .unwrap()
            if let (Ok(k), Ok(v)) = (key.into_string(), val.into_string()) {
                map.insert(k, v);
            }
        }
        map
    }

    fn get_token_from_env() -> String {
        let env_vars = os_env_hashmap();
        env_vars.get("CANVAS_TOKEN").cloned().unwrap_or_default()
    }

    fn check_rfc3339_time_format(time: &Option<String>) -> bool {
        if let Some(time) = time {
            chrono::DateTime::parse_from_rfc3339(time).is_ok()
        } else {
            true
        }
    }

    fn is_ta(course: &Course) -> bool {
        let filtered: Vec<_> = course
            .enrollments
            .iter()
            .filter(|enrollment| enrollment.role == EnrollmentRole::TaEnrollment)
            .collect();
        !filtered.is_empty()
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_get_me() -> Result<()> {
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();
        let me = cli.get_me(&token).await?;
        assert!(me.id > 0);
        assert!(!me.name.is_empty());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_list_courses() -> Result<()> {
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();

        let courses = cli.list_courses(&token).await?;
        assert!(!courses.is_empty());
        for course in courses {
            assert!(course.id > 0);
            assert!(course.term.id > 0);
            assert!(!course.teachers.is_empty());
            assert!(!course.uuid.is_empty());
            assert!(!course.enrollments.is_empty());
            assert!(check_rfc3339_time_format(&course.term.created_at));
            assert!(check_rfc3339_time_format(&course.term.start_at));
            assert!(check_rfc3339_time_format(&course.term.end_at));
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_list_assignments() -> Result<()> {
        tracing_subscriber::fmt::init();
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();
        let courses = cli.list_courses(&token).await?;
        for course in courses {
            let assignments = cli.list_course_assignments(course.id, &token).await?;
            for assignment in assignments {
                assert_eq!(assignment.course_id, course.id);
                assert!(assignment.id > 0);
                assert!(check_rfc3339_time_format(&assignment.due_at));
                assert!(check_rfc3339_time_format(&assignment.lock_at));
                for assignment_override in assignment.overrides {
                    assert!(check_rfc3339_time_format(&assignment_override.unlock_at));
                    assert!(check_rfc3339_time_format(&assignment_override.lock_at));
                    assert!(check_rfc3339_time_format(&assignment_override.due_at));
                    assert!(!assignment_override.student_ids.is_empty());
                }
            }
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_list_users() -> Result<()> {
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();
        let courses = cli.list_courses(&token).await?;
        for course in courses {
            let term = &course.term;
            let Some(end_at) = &term.end_at else {
                continue;
            };
            let is_ta = is_ta(&course);
            let end_at = chrono::DateTime::parse_from_rfc3339(end_at);
            assert!(end_at.is_ok());
            let end_at = end_at.unwrap().naive_local();
            let now = chrono::offset::Local::now().naive_local();

            if now > end_at && !is_ta {
                assert!(cli.list_course_users(course.id, &token).await.is_err());
                continue;
            }
            let users = cli.list_course_users(course.id, &token).await?;

            assert!(!users.is_empty());

            for user in users {
                assert!(user.id > 0);
                assert!(!user.name.is_empty());
            }
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_list_submissions() -> Result<()> {
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();
        let courses = cli.list_courses(&token).await?;
        for course in courses {
            let is_ta = is_ta(&course);
            if !is_ta {
                continue;
            }

            let assignments = cli.list_course_assignments(course.id, &token).await?;
            for assignment in assignments {
                let submissions = cli
                    .list_course_assignment_submissions(course.id, assignment.id, &token)
                    .await?;
                for submission in submissions {
                    assert_eq!(submission.assignment_id, assignment.id);
                    assert!(submission.id > 0);
                    assert!(check_rfc3339_time_format(&submission.submitted_at));
                }
            }
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires a live Canvas token and network access"]
    async fn test_list_colors() -> Result<()> {
        let token = get_token_from_env();
        assert!(!token.is_empty());
        let cli = Client::default();
        cli.get_colors(&token).await?;
        Ok(())
    }
}
