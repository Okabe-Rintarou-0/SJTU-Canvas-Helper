use super::{
    constants::{
        AUTH_URL, JBOX_BASE_URL, JBOX_LOGIN_URL, JBOX_LOGIN_URL2, JBOX_UPLOAD_CHUNK_SIZE,
        JBOX_USER_SPACE_URL,
    },
    Client,
};
use regex::Regex;
use reqwest::header::{ACCEPT, ACCEPT_ENCODING, ACCEPT_LANGUAGE};
use reqwest::StatusCode;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use std::{
    cmp::min,
    collections::{HashMap, HashSet},
};
use tauri::Url;
use tokio_util::sync::CancellationToken;

use crate::{
    error::{unless_cancelled, AppError, Result},
    model::{
        ConfirmChunkUploadResult, File, JBoxConflictStrategy, JBoxDirectoryListing, JBoxEntry,
        JBoxErrorMessage, JBoxLoginInfo, JboxLoginResult, PersonalSpaceInfo, ProgressPayload,
        StartChunkUploadContext,
    },
};

pub(crate) struct MediaUploadProgress<'a> {
    pub cancel: &'a CancellationToken,
    pub report: std::sync::Arc<dyn Fn(u64, u64) + Send + Sync>,
}

pub fn normalize_jbox_path(path: &str) -> Result<String> {
    let parts: Vec<_> = path
        .split(['/', '\\'])
        .filter(|part| !part.is_empty())
        .collect();
    if parts
        .iter()
        .any(|part| matches!(*part, "." | "..") || part.chars().any(char::is_control))
    {
        return Err(AppError::JBoxError("目录包含无效路径段".into()));
    }
    Ok(parts.join("/"))
}

fn media_chunk_size(size: u64) -> Result<u64> {
    let chunk = size.div_ceil(100).max(16 << 20);
    if chunk > (5_u64 << 30).min(usize::MAX as u64) {
        return Err(AppError::JBoxError("文件超出云盘分片上传大小限制".into()));
    }
    Ok(chunk)
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|part| urlencoding::encode(part).into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn endpoint(base: &str, kind: &str, path: &str, info: &JBoxLoginInfo) -> String {
    let root = format!(
        "{base}/api/v1/{kind}/{}/{}",
        urlencoding::encode(&info.library_id),
        urlencoding::encode(&info.space_id)
    );
    if path.is_empty() {
        root
    } else {
        format!("{root}/{}", encode_path(path))
    }
}

#[derive(Clone, Copy)]
enum SmhOperation {
    Standard,
    FilePreview,
}

fn smh_auth_expired(code: &str) -> bool {
    matches!(
        code,
        "InvalidAccessToken"
            | "AccessTokenNotMatchSpace"
            | "AccessTokenExpired"
            | "InvalidToken"
            | "ExpiredToken"
    )
}

async fn smh_body(response: reqwest::Response, operation: SmhOperation) -> Result<Vec<u8>> {
    let status = response.status();
    if status == StatusCode::UNAUTHORIZED {
        return Err(AppError::JBoxAuthExpired);
    }
    let body = response
        .bytes()
        .await
        .map_err(reqwest::Error::without_url)?;
    let error = serde_json::from_slice::<JBoxErrorMessage>(&body).unwrap_or_default();
    match (status.as_u16(), error.code.as_str()) {
        (_, code) if smh_auth_expired(code) => Err(AppError::JBoxAuthExpired),
        (404, _) | (_, "DirectoryNotFound" | "FileNotFound" | "NoSuchKey")
            if matches!(operation, SmhOperation::FilePreview) =>
        {
            Err(AppError::JBoxError(
                "交大云盘中未找到该文件，可能已被移动或删除".into(),
            ))
        }
        (404, "") | (_, "DirectoryNotFound") => Err(AppError::JBoxDirectoryNotFound),
        (_, "SameNameDirectoryOrFileExists") => Err(AppError::JBoxNameConflict),
        _ if status.is_success() && error.status == 0 && error.code.is_empty() => Ok(body.to_vec()),
        _ => Err(AppError::JBoxError(if error.message.is_empty() {
            format!("HTTP {status} {}", error.code)
        } else {
            error.message
        })),
    }
}

async fn smh_json<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
    operation: SmhOperation,
) -> Result<T> {
    let response = request.send().await.map_err(reqwest::Error::without_url)?;
    Ok(serde_json::from_slice(&smh_body(response, operation).await?)?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilePreviewInfo {
    preview_by_doc: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SimpleUpload {
    domain: String,
    path: String,
    confirm_key: String,
    headers: HashMap<String, serde_json::Value>,
}

// Apis here are for jbox
// Check https://pan.sjtu.edu.cn/
impl Client {
    pub async fn login_jbox(&self, cookie: &str) -> Result<String> {
        self.jar
            .add_cookie_str(cookie, &Url::parse(AUTH_URL).unwrap());
        let resp = self
            .get_request(JBOX_LOGIN_URL, None::<&str>)
            .await?
            .error_for_status()?;
        let re = Regex::new(r"code=(.+?)&state=").unwrap();
        let url = resp.url().to_string();
        let Some(captures) = re.captures(&url) else {
            return Err(AppError::LoginError);
        };

        let Some(m) = captures.get(1) else {
            return Err(AppError::LoginError);
        };

        let code = m.as_str().to_owned();
        let next_url = format!("{JBOX_LOGIN_URL2}{code}");
        let login_result = self
            .post_request::<JboxLoginResult, _>(&next_url, "")
            .await?;

        if login_result.status != 0 || login_result.user_token.len() != 128 {
            return Err(AppError::LoginError);
        }
        Ok(login_result.user_token)
    }

    pub async fn get_user_space_info(&self, user_token: &str) -> Result<PersonalSpaceInfo> {
        crate::diagnostics::protect_secret(user_token);
        let url = format!("{JBOX_USER_SPACE_URL}?user_token={user_token}");
        let info = self.post_request::<PersonalSpaceInfo, _>(&url, "").await?;
        if info.status != 0 {
            tracing::error!(status = info.status, "JBox user space request failed");
            return Err(AppError::JBoxError(info.message));
        }
        Ok(info)
    }

    async fn start_chunk_upload(
        &self,
        base: &str,
        path: &str,
        chunk_count: usize,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
    ) -> Result<StartChunkUploadContext> {
        let chunks: Vec<_> = (1..=chunk_count).collect();
        smh_json(
            self.cli
                .post(endpoint(base, "file", path, info))
                .query(&[
                    ("multipart", "null"),
                    ("conflict_resolution_strategy", strategy.as_query_value()),
                    ("access_token", &info.access_token),
                ])
                .json(&json!({"partNumberRange": chunks})),
            SmhOperation::Standard,
        )
        .await
    }

    pub async fn create_jbox_directory(&self, dir_path: &str, info: &JBoxLoginInfo) -> Result<()> {
        let path = normalize_jbox_path(dir_path)?;
        if path.is_empty() {
            return Ok(());
        }
        let response = self
            .cli
            .put(endpoint(JBOX_BASE_URL, "directory", &path, info))
            .query(&[
                ("conflict_resolution_strategy", "ask"),
                ("access_token", &info.access_token),
            ])
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        match smh_body(response, SmhOperation::Standard).await {
            Ok(_) | Err(AppError::JBoxNameConflict) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn list_jbox_directory(
        &self,
        dir_path: &str,
        info: &JBoxLoginInfo,
    ) -> Result<Vec<JBoxEntry>> {
        self.list_jbox_directory_at(JBOX_BASE_URL, dir_path, info)
            .await
    }

    async fn list_jbox_directory_at(
        &self,
        base: &str,
        dir_path: &str,
        info: &JBoxLoginInfo,
    ) -> Result<Vec<JBoxEntry>> {
        let path = normalize_jbox_path(dir_path)?;
        let url = endpoint(base, "directory", &path, info);
        let mut entries = Vec::new();
        let mut marker = None;
        let mut seen = HashSet::new();
        loop {
            let mut request = self.cli.get(&url).query(&[
                ("access_token", info.access_token.as_str()),
                ("limit", "100"),
            ]);
            if let Some(marker) = &marker {
                request = request.query(&[("marker", marker)]);
            }
            let page: JBoxDirectoryListing = smh_json(request, SmhOperation::Standard).await?;
            for mut entry in page.contents {
                entry.path = if path.is_empty() {
                    entry.name.clone()
                } else {
                    format!("{path}/{}", entry.name)
                };
                entries.push(entry);
            }
            let Some(next) = page.next_marker.filter(|marker| !marker.is_empty()) else {
                return Ok(entries);
            };
            if !seen.insert(next.clone()) {
                return Err(AppError::JBoxError("云盘返回了重复的分页标识".into()));
            }
            marker = Some(next);
        }
    }

    pub async fn get_jbox_file_open_url(
        &self,
        file_path: &str,
        info: &JBoxLoginInfo,
    ) -> Result<String> {
        self.get_jbox_file_open_url_at(JBOX_BASE_URL, file_path, info)
            .await
    }

    async fn get_jbox_file_open_url_at(
        &self,
        base: &str,
        file_path: &str,
        info: &JBoxLoginInfo,
    ) -> Result<String> {
        let path = normalize_jbox_path(file_path)?;
        if path.is_empty() {
            return Err(AppError::JBoxError("云盘文件路径不能为空".into()));
        }

        let url = endpoint(base, "file", &path, info);
        let preview: FilePreviewInfo = smh_json(
            self.cli
                .get(format!("{url}?info"))
                .query(&[("access_token", &info.access_token)]),
            SmhOperation::FilePreview,
        )
        .await?;
        let (parent, name) = path.rsplit_once('/').unwrap_or(("", &path));
        let document = preview.preview_by_doc == Some(true)
            || name.rsplit_once('.').is_some_and(|(_, extension)| {
                matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "doc" | "docx" | "ppt" | "pptx" | "xls" | "xlsx" | "pdf" | "txt" | "md"
                        | "csv" | "wps" | "et" | "dps" | "rtf" | "odt" | "ods" | "odp"
                )
            });
        let page = if document { "doc" } else { "media" };
        let mut browser_url = Url::parse(&format!("{JBOX_BASE_URL}/web/preview/{page}"))
            .expect("valid jBox preview URL");
        browser_url.query_pairs_mut().extend_pairs([
            ("name", name),
            ("path", parent),
            ("previewPage", "1"),
            ("spaceId", info.space_id.as_str()),
            ("from", "personalSpace"),
            ("spaceOrgId", "1"),
            ("spaceTag", "personal"),
        ]);
        Ok(browser_url.into())
    }

    fn compute_chunk_size(file_size: usize) -> usize {
        file_size.div_ceil(JBOX_UPLOAD_CHUNK_SIZE).max(1)
    }

    fn chunk_request(
        &self,
        ctx: &StartChunkUploadContext,
        part_number: usize,
        scheme: &str,
    ) -> Result<reqwest::RequestBuilder> {
        let url = format!(
            "{scheme}://{}{}?uploadId={}&partNumber={}",
            ctx.domain, ctx.path, ctx.upload_id, part_number
        );
        let headers = &ctx
            .parts
            .get(&part_number.to_string())
            .ok_or_else(|| AppError::JBoxError("云盘未返回分片签名".into()))?
            .headers;
        Ok(self.cli
            .put(url)
            .header(ACCEPT, "*/*")
            .header(ACCEPT_ENCODING, "gzip, deflate, br")
            .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .header("x-amz-date", &headers.x_amz_date)
            .header("authorization", &headers.authorization)
            .header("x-amz-content-sha256", &headers.x_amz_content_sha256))
    }

    async fn send_chunk(request: reqwest::RequestBuilder) -> Result<()> {
        request.send().await
            .and_then(reqwest::Response::error_for_status)
            .map_err(reqwest::Error::without_url)?;
        Ok(())
    }

    async fn upload_chunk(
        &self,
        ctx: &StartChunkUploadContext,
        data: Vec<u8>,
        part_number: usize,
    ) -> Result<()> {
        Self::send_chunk(self.chunk_request(ctx, part_number, "https")?.body(data)).await
    }

    pub(crate) async fn upload_local_file(
        &self,
        file: &std::path::Path,
        path: &str,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
        progress: MediaUploadProgress<'_>,
    ) -> Result<ConfirmChunkUploadResult> {
        self.upload_local_file_at(JBOX_BASE_URL, file, path, info, strategy, progress).await
    }

    async fn upload_local_file_at(
        &self,
        base: &str,
        file: &std::path::Path,
        path: &str,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
        progress: MediaUploadProgress<'_>,
    ) -> Result<ConfirmChunkUploadResult> {
        use futures::TryStreamExt;
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        let MediaUploadProgress { cancel, report: progress } = progress;
        let path = normalize_jbox_path(path)?;
        let size = tokio::fs::metadata(file).await?.len();
        if path.is_empty() || size == 0 {
            return Err(AppError::JBoxError("上传文件为空或缺少目标文件名".into()));
        }
        // Bound the number of signatures requested at once. Each PUT reads a
        // bounded stream, so larger parts do not increase RAM usage.
        let chunk_size = media_chunk_size(size)?;
        let ctx = unless_cancelled(cancel,
            self.start_chunk_upload(base, &path, size.div_ceil(chunk_size) as usize, info, strategy),
        ).await?;
        let scheme = if cfg!(test) && base.starts_with("http://") { "http" } else { "https" };
        let result = async {
            for (index, start) in (0..size).step_by(chunk_size as usize).enumerate() {
                let length = chunk_size.min(size - start);
                for attempt in 0..=3 {
                    let mut input = unless_cancelled(cancel, async { Ok(tokio::fs::File::open(file).await?) }).await?;
                    input.seek(std::io::SeekFrom::Start(start)).await?;
                    let report = progress.clone();
                    let mut sent = start;
                    let mut last_update = std::time::Instant::now();
                    let stream = tokio_util::io::ReaderStream::with_capacity(input.take(length), 64 * 1024)
                        .inspect_ok(move |chunk| {
                            sent += chunk.len() as u64;
                            if sent < start + length && last_update.elapsed() >= std::time::Duration::from_millis(175) {
                                report(sent, size);
                                last_update = std::time::Instant::now();
                            }
                        });
                    let request = self.chunk_request(&ctx, index + 1, scheme)?
                        .header(reqwest::header::CONTENT_LENGTH, length)
                        .body(reqwest::Body::wrap_stream(stream));
                    match unless_cancelled(cancel, Self::send_chunk(request)).await {
                        Ok(()) => break,
                        Err(error @ AppError::VideoSyncCancelled) => return Err(error),
                        Err(error) if attempt == 3 => return Err(error),
                        Err(_) => unless_cancelled(cancel, async {
                            tokio::time::sleep(std::time::Duration::from_millis(250 << attempt)).await;
                            Ok(())
                        }).await?,
                    }
                }
                progress(start + length, size);
            }
            unless_cancelled(cancel, self.confirm_chunk_upload(base, &ctx.confirm_key, info, strategy)).await
        }.await;
        if result.is_err() {
            let abort = self.cli.delete(endpoint(base, "file", &ctx.confirm_key, info))
                .query(&[("upload", "null"), ("access_token", info.access_token.as_str())])
                .send();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(3), abort).await;
        }
        result
    }

    pub(crate) async fn stream_jbox_media(
        &self,
        path: &str,
        info: &JBoxLoginInfo,
        headers: &axum::http::HeaderMap,
    ) -> Result<reqwest::Response> {
        self.stream_jbox_media_at(JBOX_BASE_URL, path, info, headers).await
    }

    async fn stream_jbox_media_at(
        &self,
        base: &str,
        path: &str,
        info: &JBoxLoginInfo,
        headers: &axum::http::HeaderMap,
    ) -> Result<reqwest::Response> {
        let path = normalize_jbox_path(path)?;
        let mut request = self.cli.get(endpoint(base, "file", &path, info))
            .query(&[("content_disposition", "inline"), ("access_token", info.access_token.as_str())])
            .header(ACCEPT_ENCODING, "identity");
        for field in ["range", "if-range"] {
            if let Some(value) = headers.get(field) {
                request = request.header(field, value.as_bytes());
            }
        }
        let response = request.send().await.map_err(reqwest::Error::without_url)?;
        if response.status().is_success() || response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
            return Ok(response);
        }
        smh_body(response, SmhOperation::FilePreview).await?;
        Err(AppError::JBoxError("云盘未返回媒体流".into()))
    }

    async fn upload_chunk_with_retry(
        &self,
        ctx: &StartChunkUploadContext,
        data: &[u8],
        part_number: usize,
        max_retries: i64,
    ) -> Result<()> {
        let mut retries = 0;
        let mut result;
        loop {
            result = self.upload_chunk(ctx, data.to_owned(), part_number).await;
            if result.is_ok() || retries == max_retries {
                break;
            }
            retries += 1;
        }
        result
    }

    async fn confirm_chunk_upload(
        &self,
        base: &str,
        key: &str,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
    ) -> Result<ConfirmChunkUploadResult> {
        smh_json(
            self.cli.post(endpoint(base, "file", key, info)).query(&[
                ("confirm", "null"),
                ("conflict_resolution_strategy", strategy.as_query_value()),
                ("access_token", &info.access_token),
            ]),
            SmhOperation::Standard,
        )
        .await
    }

    pub async fn upload_file<F: Fn(ProgressPayload) + Send>(
        &self,
        file: &File,
        token: &str,
        save_dir: &str,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
        progress_handler: F,
    ) -> Result<ConfirmChunkUploadResult> {
        let data = self.download_file_bytes(file, token).await?;
        let name = crate::utils::download::safe_name(if file.display_name.is_empty() {
            &file.filename
        } else {
            &file.display_name
        });
        self.upload_content(
            &data,
            &name,
            &file.uuid,
            save_dir,
            info,
            strategy,
            progress_handler,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upload_content<F: Fn(ProgressPayload) + Send>(
        &self,
        data: &[u8],
        file_name: &str,
        uuid: &str,
        save_dir: &str,
        info: &JBoxLoginInfo,
        strategy: JBoxConflictStrategy,
        progress_handler: F,
    ) -> Result<ConfirmChunkUploadResult> {
        let dir = normalize_jbox_path(save_dir)?;
        self.create_jbox_directory(&dir, info).await?;
        let path = if dir.is_empty() {
            file_name.to_owned()
        } else {
            format!("{dir}/{file_name}")
        };
        let file_size = data.len();
        let confirm_key = if data.is_empty() {
            // A zero-byte object uses COS simple upload without multipart parts.
            let ctx: SimpleUpload = smh_json(
                self.cli
                    .put(endpoint(JBOX_BASE_URL, "file", &path, info))
                    .query(&[
                        ("filesize", "0"),
                        ("conflict_resolution_strategy", strategy.as_query_value()),
                        ("access_token", &info.access_token),
                    ]),
                SmhOperation::Standard,
            )
            .await?;
            let mut request = self.cli.put(format!("https://{}{}", ctx.domain, ctx.path));
            for (name, value) in ctx.headers {
                let value = value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                request = request.header(name, value);
            }
            request
                .body(Vec::new())
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
                .map_err(reqwest::Error::without_url)?;
            ctx.confirm_key
        } else {
            let chunk_count = Self::compute_chunk_size(file_size);
            let ctx = self
                .start_chunk_upload(JBOX_BASE_URL, &path, chunk_count, info, strategy)
                .await?;
            for part_number in 1..=chunk_count {
                let start = (part_number - 1) * JBOX_UPLOAD_CHUNK_SIZE;
                let end = min(start + JBOX_UPLOAD_CHUNK_SIZE, file_size);
                self.upload_chunk_with_retry(&ctx, &data[start..end], part_number, 3)
                    .await?;
                progress_handler(ProgressPayload {
                    uuid: uuid.to_owned(),
                    processed: end as u64,
                    total: file_size as u64,
                });
            }
            ctx.confirm_key
        };
        self.confirm_chunk_upload(JBOX_BASE_URL, &confirm_key, info, strategy)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::{
        Method::{GET, POST},
        MockServer,
    };

    fn info() -> JBoxLoginInfo {
        JBoxLoginInfo {
            library_id: "library".into(),
            space_id: "space".into(),
            access_token: "test-token".into(),
        }
    }

    fn client() -> Client {
        Client::new_without_proxy("http://127.0.0.1", "", "", "", None)
    }

    #[tokio::test]
    async fn uploads_local_video_in_numbered_parts_and_reports_completed_bytes() {
        use httpmock::Method::PUT;
        use tokio::io::{AsyncSeekExt, AsyncWriteExt};
        let server = MockServer::start_async().await;
        let local = crate::utils::file::TempFile::with_extension(std::env::temp_dir().to_string_lossy(), "mp4").unwrap();
        let mut input = tokio::fs::OpenOptions::new().write(true).open(local.path()).await.unwrap();
        let part_size = 16_u64 << 20;
        input.seek(std::io::SeekFrom::Start(part_size)).await.unwrap();
        input.write_all(b"end").await.unwrap();
        drop(input);
        let domain = server.address().to_string();
        let signed = json!({"headers": { "authorization": "signature", "x-amz-date":"date", "x-amz-content-sha256": "UNSIGNED-PAYLOAD" }});
        let start = server.mock_async(|when, then| {
            when.method(POST).path("/api/v1/file/library/space/videos/class.mp4").json_body(json!({"partNumberRange":[1, 2]}));
            then.status(201).json_body(json!({"confirmKey":"confirm","domain":domain,"path":"/cos.mp4","uploadId":"upload","expiration":"","parts":{"1":signed,"2":signed}}));
        }).await;
        let first = server.mock_async(|when, then| {
            when.method(PUT).path("/cos.mp4").query_param("partNumber", "1").header("content-length", part_size.to_string());
            then.status(200);
        }).await;
        let second = server.mock_async(|when, then| {
            when.method(PUT).path("/cos.mp4").query_param("partNumber", "2").header("authorization", "signature").body("end");
            then.status(200);
        }).await;
        let confirm = server.mock_async(|when, then| {
            when.method(POST).path("/api/v1/file/library/space/confirm");
            then.status(200).json_body(json!({"path":["videos","class.mp4"]}));
        }).await;
        let progress = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let events = progress.clone();
        let result = client().upload_local_file_at(&server.base_url(), std::path::Path::new(local.path()), "videos/class.mp4",
            &info(), JBoxConflictStrategy::Rename, MediaUploadProgress {
                cancel: &CancellationToken::new(),
                report: std::sync::Arc::new(move |done, total| events.lock().unwrap().push((done, total))),
            }).await.unwrap();
        assert_eq!(result.path, ["videos", "class.mp4"]);
        {
            let progress = progress.lock().unwrap();
            assert!(progress.contains(&(part_size, part_size + 3)));
            assert_eq!(progress.last(), Some(&(part_size + 3, part_size + 3)));
        }
        start.assert_async().await; first.assert_async().await; second.assert_async().await; confirm.assert_async().await;
        let abort = server.mock_async(|when, then| {
            when.method(httpmock::Method::DELETE).path("/api/v1/file/library/space/confirm").query_param("upload", "null");
            then.status(204);
        }).await;
        let cancel = CancellationToken::new();
        let cancel_upload = cancel.clone();
        let result = client().upload_local_file_at(&server.base_url(), std::path::Path::new(local.path()), "videos/class.mp4",
            &info(), JBoxConflictStrategy::Rename, MediaUploadProgress {
                cancel: &cancel,
                report: std::sync::Arc::new(move |done, _| { if done == part_size { cancel_upload.cancel(); } }),
            }).await;
        assert!(matches!(result, Err(AppError::VideoSyncCancelled)));
        abort.assert_async().await;
        second.assert_async().await;
        confirm.assert_async().await;
        let huge_file = 7_000_000_000_u64;
        assert!(huge_file.div_ceil(media_chunk_size(huge_file).unwrap()) <= 100);
    }

    #[tokio::test]
    async fn follows_the_signed_cloud_redirect_and_preserves_range() {
        let api = MockServer::start_async().await;
        let cos = MockServer::start_async().await;
        let media = api.mock_async(|when, then| {
            when.method(GET).path("/api/v1/file/library/space/movie.mp4")
                .query_param("access_token", "test-token").query_param("content_disposition", "inline").header("range", "bytes=2-4");
            then.status(302).header("location", cos.url("/movie.mp4?signed=1"));
        }).await;
        let storage = cos.mock_async(|when, then| {
            when.method(GET).path("/movie.mp4").query_param("signed", "1").header("range", "bytes=2-4");
            then.status(206).header("content-range", "bytes 2-4/10").body("234");
        }).await;
        let expired = api.mock_async(|when, then| {
            when.method(GET).path("/api/v1/file/library/space/expired.mp4");
            then.status(403).json_body(json!({"code":"AccessTokenExpired"}));
        }).await;
        let client = client();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("range", "bytes=2-4".parse().unwrap());
        let response = client.stream_jbox_media_at(&api.base_url(), "movie.mp4", &info(), &headers).await.unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()["content-range"], "bytes 2-4/10");
        assert_eq!(response.bytes().await.unwrap(), "234");
        assert!(matches!(client.stream_jbox_media_at(&api.base_url(), "expired.mp4", &info(), &headers).await, Err(AppError::JBoxAuthExpired)));
        media.assert_async().await; storage.assert_async().await; expired.assert_async().await;
    }

    #[test]
    fn encodes_cloud_segments_and_normalizes_windows_separators() {
        let path = normalize_jbox_path(r"\学期\课件 #1/讲义%20.pdf").unwrap();
        assert_eq!(path, "学期/课件 #1/讲义%20.pdf");
        assert_eq!(
            encode_path(&path),
            "%E5%AD%A6%E6%9C%9F/%E8%AF%BE%E4%BB%B6%20%231/%E8%AE%B2%E4%B9%89%2520.pdf"
        );
        assert!(normalize_jbox_path("课件/../外部目录").is_err());
        assert_eq!(Client::compute_chunk_size(0), 1);
        assert_eq!(Client::compute_chunk_size(JBOX_UPLOAD_CHUNK_SIZE + 1), 2);
    }

    #[tokio::test]
    async fn lists_all_cloud_pages_and_handles_missing_directories() {
        let server = MockServer::start_async().await;
        let first = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v1/directory/library/space/docs")
                    .query_param("access_token", "test-token")
                    .query_param("limit", "100")
                    .matches(|request| {
                        !request
                            .query_params
                            .as_ref()
                            .is_some_and(|params| params.iter().any(|(key, _)| key == "marker"))
                    });
                then.status(200).json_body(
                    json!({"contents":[{"name":"Slides","type":"dir"}],"nextMarker":"a+/="}),
                );
            })
            .await;
        let next = server.mock_async(|when, then| {
            when.method(GET).path("/api/v1/directory/library/space/docs").query_param("marker", "a+/=");
            then.status(200).json_body(json!({"contents":[{"name":"A.pdf","type":"file","size":"0","crc64":"0"},{"name":"B.pdf","type":"file","size":17}]}));
        }).await;
        let missing = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v1/directory/library/space/missing");
                then.status(404)
                    .json_body(json!({"code":"DirectoryNotFound"}));
            })
            .await;
        let client = client();
        let entries = client
            .list_jbox_directory_at(&server.base_url(), "docs", &info())
            .await
            .unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| (entry.path.as_str(), entry.size))
                .collect::<Vec<_>>(),
            vec![
                ("docs/Slides", None),
                ("docs/A.pdf", Some(0)),
                ("docs/B.pdf", Some(17))
            ]
        );
        assert!(matches!(
            client
                .list_jbox_directory_at(&server.base_url(), "missing", &info())
                .await,
            Err(AppError::JBoxDirectoryNotFound)
        ));
        first.assert_async().await;
        next.assert_async().await;
        missing.assert_async().await;
    }

    #[tokio::test]
    async fn opens_files_in_personal_space_without_smh_credentials() {
        let server = MockServer::start_async().await;
        let client = client();
        for (path, expected_parent, expected_name, page, metadata) in [
            (r"\课程\讲义 #1.dat", "课程", "讲义 #1.dat", "doc", json!({ "previewByDoc": true })),
            ("slides.PPTX", "", "slides.PPTX", "doc", json!({})),
            ("docs/movie.mp4", "docs", "movie.mp4", "media", json!({ "previewByDoc": false })),
            ("image.png", "", "image.png", "media", json!({})),
        ] {
            let api_path = format!("/api/v1/file/library/space/{}", encode_path(&normalize_jbox_path(path).unwrap()));
            let metadata = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path(api_path)
                        .query_param("info", "")
                        .query_param("access_token", "test-token");
                    then.status(200).json_body(metadata);
                })
                .await;
            let url = client
                .get_jbox_file_open_url_at(&server.base_url(), path, &info())
                .await
                .unwrap();
            assert!(!url.contains("test-token"));
            let url = Url::parse(&url).unwrap();
            assert_eq!(url.scheme(), "https");
            assert_eq!(url.host_str(), Some("pan.sjtu.edu.cn"));
            assert_eq!(url.path(), format!("/web/preview/{page}"));
            assert_eq!(
                url.query_pairs().collect::<Vec<_>>().iter()
                    .map(|(key, value)| (key.as_ref(), value.as_ref()))
                    .collect::<HashMap<_, _>>(),
                HashMap::from([
                    ("name", expected_name),
                    ("path", expected_parent),
                    ("previewPage", "1"),
                    ("spaceId", "space"),
                    ("from", "personalSpace"),
                    ("spaceOrgId", "1"),
                    ("spaceTag", "personal"),
                ])
            );
            metadata.assert_async().await;
        }
    }

    #[tokio::test]
    async fn signals_expired_auth_from_http_status_or_smh_error_codes() {
        let server = MockServer::start_async().await;
        for (index, (status, code)) in [
            (401, ""),
            (403, "InvalidAccessToken"),
            (403, "AccessTokenNotMatchSpace"),
            (200, "AccessTokenExpired"),
            (403, "InvalidToken"),
            (403, "ExpiredToken"),
        ]
        .into_iter()
        .enumerate()
        {
            let file = format!("docs/{index}.pdf");
            let path = format!("/api/v1/file/library/space/{file}");
            let metadata = server
                .mock_async(|when, then| {
                    when.method(GET).path(&path).query_param("info", "");
                    then.status(status).json_body(json!({ "code": code }));
                })
                .await;
            assert!(matches!(
                client()
                    .get_jbox_file_open_url_at(&server.base_url(), &file, &info())
                    .await,
                Err(AppError::JBoxAuthExpired)
            ));
            metadata.assert_async().await;
        }
    }

    #[tokio::test]
    async fn reports_missing_files_from_file_info() {
        let server = MockServer::start_async().await;
        for (index, (status, code)) in [
            (404, ""),
            (404, "UnknownCode"),
            (400, "DirectoryNotFound"),
            (400, "FileNotFound"),
            (400, "NoSuchKey"),
        ]
        .into_iter()
        .enumerate()
        {
            let file = format!("docs/{index}.pdf");
            let metadata = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path(format!("/api/v1/file/library/space/{file}"))
                        .query_param("info", "")
                        .query_param("access_token", "test-token");
                    then.status(status).json_body(json!({ "code": code }));
                })
                .await;
            assert!(matches!(
                client().get_jbox_file_open_url_at(&server.base_url(), &file, &info()).await,
                Err(AppError::JBoxError(message)) if message == "交大云盘中未找到该文件，可能已被移动或删除"
            ));
            metadata.assert_async().await;
        }
    }

    #[tokio::test]
    async fn rejects_empty_file_paths() {
        assert!(matches!(
            client().get_jbox_file_open_url_at(JBOX_BASE_URL, "/", &info()).await,
            Err(AppError::JBoxError(message)) if message == "云盘文件路径不能为空"
        ));
    }

    #[tokio::test]
    async fn sends_conflict_strategy_at_start_and_confirm() {
        let server = MockServer::start_async().await;
        let client = client();
        for strategy in [
            JBoxConflictStrategy::Overwrite,
            JBoxConflictStrategy::Rename,
        ] {
            let start = server.mock_async(|when, then| {
                when.method(POST).path("/api/v1/file/library/space/docs/a.pdf")
                    .query_param("multipart", "null")
                    .query_param("conflict_resolution_strategy", strategy.as_query_value())
                    .json_body(json!({"partNumberRange":[1]}));
                then.status(201).json_body(json!({
                    "confirmKey":"key", "domain":"example.test", "path":"/a", "uploadId":"id", "parts":{}, "expiration":""
                }));
            }).await;
            let confirm = server.mock_async(|when, then| {
                when.method(POST).path("/api/v1/file/library/space/key").query_param("confirm", "null")
                    .query_param("conflict_resolution_strategy", strategy.as_query_value());
                then.status(200).json_body(json!({
                    "name":"a.pdf", "type":"file", "size":"42", "crc64":"123", "modificationTime":"2026-01-01T00:00:00Z",
                    "isOverwritten":strategy == JBoxConflictStrategy::Overwrite,
                }));
            }).await;
            let ctx = client
                .start_chunk_upload(&server.base_url(), "docs/a.pdf", 1, &info(), strategy)
                .await
                .unwrap();
            let output = client
                .confirm_chunk_upload(&server.base_url(), &ctx.confirm_key, &info(), strategy)
                .await
                .unwrap();
            assert_eq!(output.crc64, "123");
            assert_eq!(output.size, "42");
            assert_eq!(output.modification_time, "2026-01-01T00:00:00Z");
            assert_eq!(
                output.is_overwrittened,
                strategy == JBoxConflictStrategy::Overwrite
            );
            start.assert_async().await;
            confirm.assert_async().await;
        }
    }
}
