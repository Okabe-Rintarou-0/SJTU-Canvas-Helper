use super::{
    constants::{
        AUTH_URL, JBOX_BASE_URL, JBOX_LOGIN_URL, JBOX_LOGIN_URL2, JBOX_UPLOAD_CHUNK_SIZE,
        JBOX_USER_SPACE_URL,
    },
    Client,
};
use regex::Regex;
use reqwest::header::{ACCEPT, ACCEPT_ENCODING, ACCEPT_LANGUAGE, LOCATION};
use reqwest::StatusCode;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use std::{
    cmp::min,
    collections::{HashMap, HashSet},
};
use tauri::Url;

use crate::{
    error::{AppError, Result},
    model::{
        ConfirmChunkUploadResult, File, JBoxConflictStrategy, JBoxDirectoryListing, JBoxEntry,
        JBoxErrorMessage, JBoxLoginInfo, JboxLoginResult, PersonalSpaceInfo, ProgressPayload,
        StartChunkUploadContext,
    },
};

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
    cos_url: Option<String>,
    available_cos_urls: Option<Vec<String>>,
}

fn browser_safe_jbox_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && !url
            .query_pairs()
            .any(|(key, _)| key.eq_ignore_ascii_case("access_token"))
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
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let response = client
            .get(format!("{url}?preview"))
            .query(&[
                ("type", "html"),
                ("access_token", info.access_token.as_str()),
            ])
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Err(AppError::JBoxAuthExpired);
        }
        let redirect = response
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
            .filter(|location| !location.is_empty())
            .and_then(|location| Url::parse(base).ok()?.join(location).ok());
        let body = response
            .bytes()
            .await
            .map_err(reqwest::Error::without_url)?;
        if serde_json::from_slice::<JBoxErrorMessage>(&body)
            .is_ok_and(|error| smh_auth_expired(&error.code))
        {
            return Err(AppError::JBoxAuthExpired);
        }
        if status.is_redirection() {
            if let Some(url) = redirect.filter(browser_safe_jbox_url) {
                return Ok(url.into());
            }
        }

        let preview: FilePreviewInfo = smh_json(
            client.get(format!("{url}?info")).query(&[
                ("purpose", "preview"),
                ("access_token", info.access_token.as_str()),
            ]),
            SmhOperation::FilePreview,
        )
        .await?;
        preview
            .cos_url
            .into_iter()
            .chain(preview.available_cos_urls.into_iter().flatten())
            .filter_map(|url| Url::parse(&url).ok())
            .find(browser_safe_jbox_url)
            .map(Into::into)
            .ok_or_else(|| AppError::JBoxError("云盘没有返回可打开的文件链接".into()))
    }

    fn compute_chunk_size(file_size: usize) -> usize {
        file_size.div_ceil(JBOX_UPLOAD_CHUNK_SIZE).max(1)
    }

    async fn upload_chunk(
        &self,
        ctx: &StartChunkUploadContext,
        data: Vec<u8>,
        part_number: usize,
    ) -> Result<()> {
        let url = format!(
            "https://{}{}?uploadId={}&partNumber={}",
            ctx.domain, ctx.path, ctx.upload_id, part_number
        );
        let headers = &ctx
            .parts
            .get(&part_number.to_string())
            .ok_or(AppError::JBoxError("非法 Part 结构".to_owned()))?
            .headers;
        self.cli
            .put(&url)
            .header(ACCEPT, "*/*")
            .header(ACCEPT_ENCODING, "gzip, deflate, br")
            .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .header("x-amz-date", &headers.x_amz_date)
            .header("authorization", &headers.authorization)
            .header("x-amz-content-sha256", &headers.x_amz_content_sha256)
            .body(data)
            .send()
            .await?
            .error_for_status()?;
        tracing::info!("upload chunk: {}", part_number);
        Ok(())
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
    async fn returns_the_preview_redirect_without_following_it() {
        let server = MockServer::start_async().await;
        let preview = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v1/file/library/space/docs/a.pdf")
                    .query_param("preview", "")
                    .query_param("type", "html")
                    .query_param("access_token", "test-token");
                then.status(302)
                    .header("Location", "/viewer/a.pdf?signature=xyz");
            })
            .await;
        let viewer = server
            .mock_async(|when, then| {
                when.path("/viewer/a.pdf");
                then.status(200);
            })
            .await;

        let url = client()
            .get_jbox_file_open_url_at(&server.base_url(), r"\docs\a.pdf", &info())
            .await
            .unwrap();
        assert_eq!(url, server.url("/viewer/a.pdf?signature=xyz"));
        preview.assert_async().await;
        viewer.assert_hits_async(0).await;
    }

    #[tokio::test]
    async fn falls_back_to_file_info_and_uses_the_first_safe_cos_url() {
        let server = MockServer::start_async().await;
        for (name, metadata) in [
            (
                "a.pdf",
                json!({ "cosUrl": "https://cdn.example/a.pdf?signature=xyz" }),
            ),
            (
                "b.pdf",
                json!({
                    "cosUrl": "https://cdn.example/b.pdf?access_token=redacted",
                    "availableCosUrls": ["file:///b.pdf", "https://cdn.example/b.pdf?signature=xyz"],
                }),
            ),
        ] {
            let path = format!("/api/v1/file/library/space/docs/{name}");
            let preview = server
                .mock_async(|when, then| {
                    when.method(GET).path(&path).query_param("preview", "");
                    then.status(200).body("<html>viewer</html>");
                })
                .await;
            let metadata = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path(&path)
                        .query_param("info", "")
                        .query_param("purpose", "preview")
                        .query_param("access_token", "test-token");
                    then.status(200).json_body(metadata);
                })
                .await;
            assert_eq!(
                client()
                    .get_jbox_file_open_url_at(&server.base_url(), &format!("docs/{name}"), &info())
                    .await
                    .unwrap(),
                format!("https://cdn.example/{name}?signature=xyz"),
            );
            preview.assert_async().await;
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
            let preview = server
                .mock_async(|when, then| {
                    when.method(GET).path(&path).query_param("preview", "");
                    then.status(status).json_body(json!({ "code": code }));
                })
                .await;
            assert!(matches!(
                client()
                    .get_jbox_file_open_url_at(&server.base_url(), &file, &info())
                    .await,
                Err(AppError::JBoxAuthExpired)
            ));
            preview.assert_async().await;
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
                        .query_param("purpose", "preview");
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
    async fn rejects_browser_urls_containing_the_smh_access_token() {
        let server = MockServer::start_async().await;
        let path = "/api/v1/file/library/space/a.pdf";
        let preview = server
            .mock_async(|when, then| {
                when.method(GET).path(path).query_param("preview", "");
                then.status(302)
                    .header("Location", "/viewer/a.pdf?%61ccess_token=redacted");
            })
            .await;
        let metadata = server
            .mock_async(|when, then| {
                when.method(GET).path(path).query_param("info", "");
                then.status(200).json_body(json!({
                    "cosUrl": "https://cdn.example/a.pdf?access_token=redacted",
                    "availableCosUrls": ["https://cdn.example/a.pdf?ACCESS_TOKEN=redacted"],
                }));
            })
            .await;
        assert!(matches!(
            client().get_jbox_file_open_url_at(&server.base_url(), "a.pdf", &info()).await,
            Err(AppError::JBoxError(message)) if message == "云盘没有返回可打开的文件链接"
        ));
        preview.assert_async().await;
        metadata.assert_async().await;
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
