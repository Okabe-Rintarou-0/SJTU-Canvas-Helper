use super::{
    video_sync::{AssetKind, SyncedAsset, VideoAsset, VideoSyncTarget},
    App,
};
use crate::error::{AppError, Result};
use axum::{
    body::Body,
    extract::Path,
    http::{HeaderMap, Response, StatusCode},
    routing::get,
    Router,
};
use std::{
    collections::HashMap,
    ops::RangeInclusive,
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::Mutex;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

const EXPOSURE: &str = "Accept-Ranges, Content-Length, Content-Range, Content-Type";
const IDLE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
static MEDIA: std::sync::LazyLock<Mutex<HashMap<Uuid, MediaGrant>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone)]
struct MediaGrant {
    account: String,
    file: SyncedAsset,
    used: Instant,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMediaUrl {
    asset: VideoAsset,
    target: VideoSyncTarget,
    url: String,
    needs_audio: bool,
}

impl App {
    pub async fn video_media_urls(
        &self,
        account: &str,
        keys: &[String],
    ) -> Result<Vec<VideoMediaUrl>> {
        if self.video_data_account().await? != account {
            return Ok(Vec::new());
        }
        let mut files = Vec::new();
        for key in keys {
            files.extend(self.video_manifest(account, key).await?);
        }
        let prefix = format!("http://localhost:{}", self.config.read().await.proxy_port);
        let mut media = MEDIA.lock().await;
        media.retain(|_, grant| grant.used.elapsed() < IDLE_TTL && grant.account == account);
        let mut urls = Vec::new();
        for file in files {
            if !matches!(file.asset.kind, AssetKind::Video | AssetKind::Composite | AssetKind::Subtitle)
                || urls.iter().any(|entry: &VideoMediaUrl| {
                    entry.asset == file.asset && entry.target == file.target
                })
                || file.target == VideoSyncTarget::Local && file.local_path().is_none()
            {
                continue;
            }
            let route = match file.target {
                VideoSyncTarget::Local => "local-media",
                VideoSyncTarget::Cloud => "jbox-media",
            };
            let asset = file.asset;
            let target = file.target;
            let needs_audio = file.needs_audio;
            let token = if let Some((token, grant)) = media.iter_mut().find(|(_, grant)| {
                grant.file.path == file.path
                    && grant.file.asset == file.asset
                    && grant.file.target == file.target
                    && grant.file.size == file.size
                    && grant.file.modified_at == file.modified_at
            }) {
                grant.used = Instant::now();
                *token
            } else {
                let token = Uuid::new_v4();
                media.insert(
                    token,
                    MediaGrant {
                        account: account.into(),
                        file,
                        used: Instant::now(),
                    },
                );
                token
            };
            urls.push(VideoMediaUrl {
                asset,
                target,
                url: format!("{prefix}/{route}/{token}"),
                needs_audio,
            });
        }
        Ok(urls)
    }
}

pub(super) async fn clear_media_grants() {
    MEDIA.lock().await.clear();
}

async fn media_grant(token: &str, target: VideoSyncTarget) -> Option<MediaGrant> {
    let token = Uuid::parse_str(token).ok()?;
    let grant = {
        let mut media = MEDIA.lock().await;
        let grant = media.get_mut(&token)?;
        if grant.file.target != target || grant.used.elapsed() > IDLE_TTL {
            return None;
        }
        grant.used = Instant::now();
        grant.clone()
    };
    (crate::APP.video_data_account().await.ok()? == grant.account).then_some(grant)
}

pub(super) fn routes() -> Router {
    let preflight = || async {
        Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Headers", "Range, If-Range")
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .body(Body::empty())
            .unwrap()
    };
    Router::new()
        .route("/local-media/{token}", get(local_media).options(preflight))
        .route("/jbox-media/{token}", get(jbox_media).options(preflight))
}

fn response(status: StatusCode) -> axum::http::response::Builder {
    Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Expose-Headers", EXPOSURE)
        .header("Cache-Control", "no-store")
}

fn empty(status: StatusCode) -> Response<Body> {
    response(status).body(Body::empty()).unwrap()
}

fn mime(asset: VideoAsset) -> &'static str {
    if matches!(asset.kind, AssetKind::Video | AssetKind::Composite) {
        "video/mp4"
    } else {
        "application/x-subrip; charset=utf-8"
    }
}

fn byte_range(value: &str, size: u64) -> Option<RangeInclusive<u64>> {
    if size == 0 {
        return None;
    }
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    let last = size - 1;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then_some(size.saturating_sub(suffix)..=last);
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        last.min(end.parse().ok()?)
    };
    (start <= end).then_some(start..=end)
}

async fn local_media(Path(token): Path<String>, headers: HeaderMap) -> Response<Body> {
    let Some(grant) = media_grant(&token, VideoSyncTarget::Local).await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Some(path) = grant.file.local_path() else {
        return empty(StatusCode::NOT_FOUND);
    };
    serve_local_media(&path, mime(grant.file.asset), &headers).await
}

async fn serve_local_media(
    path: &std::path::Path,
    mime: &str,
    headers: &HeaderMap,
) -> Response<Body> {
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Ok(metadata) = file.metadata().await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let size = metadata.len();
    let range = headers
        .get("range")
        .filter(|_| !headers.contains_key("if-range"));
    let (status, start, length, content_range) = if let Some(range) = range {
        let Some(range) = range
            .to_str()
            .ok()
            .and_then(|value| byte_range(value, size))
        else {
            return response(StatusCode::RANGE_NOT_SATISFIABLE)
                .header("Accept-Ranges", "bytes")
                .header("Content-Range", format!("bytes */{size}"))
                .body(Body::empty())
                .unwrap();
        };
        (
            StatusCode::PARTIAL_CONTENT,
            *range.start(),
            range.end() - range.start() + 1,
            Some(format!("bytes {}-{}/{size}", range.start(), range.end())),
        )
    } else {
        (StatusCode::OK, 0, size, None)
    };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return empty(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let mut builder = response(status)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", length)
        .header("Content-Type", mime);
    if let Some(value) = content_range {
        builder = builder.header("Content-Range", value);
    }
    builder
        .body(Body::from_stream(ReaderStream::new(file.take(length))))
        .unwrap()
}

async fn jbox_media(Path(token): Path<String>, headers: HeaderMap) -> Response<Body> {
    let Some(grant) = media_grant(&token, VideoSyncTarget::Cloud).await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let app = &*crate::APP;
    let upstream = app
        .with_jbox_retry(Some(&grant.account), |info| {
            let (path, headers) = (&grant.file.path, &headers);
            async move { app.client.stream_jbox_media(path, &info, headers).await }
        })
        .await;
    match upstream {
        Ok(upstream) => cloud_response(upstream, mime(grant.file.asset)),
        Err(AppError::JBoxAuthExpired) => empty(StatusCode::UNAUTHORIZED),
        Err(_) => empty(StatusCode::BAD_GATEWAY),
    }
}

fn cloud_response(upstream: reqwest::Response, mime: &str) -> Response<Body> {
    let status = StatusCode::from_u16(upstream.status().as_u16()).expect("upstream status");
    let mut builder = response(status).header("Content-Type", mime);
    for field in [
        "accept-ranges",
        "content-length",
        "content-range",
        "etag",
        "last-modified",
    ] {
        if let Some(value) = upstream.headers().get(field) {
            builder = builder.header(field, value.as_bytes());
        }
    }
    if status == StatusCode::PARTIAL_CONTENT && !upstream.headers().contains_key("accept-ranges") {
        builder = builder.header("Accept-Ranges", "bytes");
    }
    // Only forward media headers. The signed COS URL and SMH credentials stay server-side.
    builder
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    #[tokio::test]
    async fn streams_full_open_ended_and_suffix_ranges_from_disk() {
        let file = crate::utils::file::TempFile::with_extension(
            std::env::temp_dir().to_string_lossy(),
            "mp4",
        )
        .unwrap();
        std::fs::write(file.path(), b"0123456789").unwrap();
        for (range, code, data, content_range) in [
            (None, StatusCode::OK, "0123456789", None),
            (
                Some("bytes=2-4"),
                StatusCode::PARTIAL_CONTENT,
                "234",
                Some("bytes 2-4/10"),
            ),
            (
                Some("bytes=8-"),
                StatusCode::PARTIAL_CONTENT,
                "89",
                Some("bytes 8-9/10"),
            ),
            (
                Some("bytes=-3"),
                StatusCode::PARTIAL_CONTENT,
                "789",
                Some("bytes 7-9/10"),
            ),
            (
                Some("bytes=10-12"),
                StatusCode::RANGE_NOT_SATISFIABLE,
                "",
                Some("bytes */10"),
            ),
        ] {
            let mut headers = HeaderMap::new();
            if let Some(range) = range {
                headers.insert("range", range.parse().unwrap());
            }
            let response =
                serve_local_media(std::path::Path::new(file.path()), "video/mp4", &headers).await;
            assert_eq!(response.status(), code);
            assert_eq!(response.headers()["access-control-allow-origin"], "*");
            assert_eq!(response.headers()["accept-ranges"], "bytes");
            assert_eq!(
                response
                    .headers()
                    .get("content-range")
                    .map(|value| value.to_str().unwrap()),
                content_range
            );
            assert_eq!(to_bytes(response.into_body(), 10).await.unwrap(), data);
        }
    }

    #[tokio::test]
    async fn both_media_routes_reject_unknown_and_malformed_capabilities() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, routes()).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        for (route, token) in [
            ("local-media", "arbitrary-path".into()),
            ("jbox-media", Uuid::new_v4().to_string()),
        ] {
            let response = client
                .get(format!("http://{address}/{route}/{token}"))
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), reqwest::StatusCode::NOT_FOUND);
        }
        task.abort();
    }

    #[tokio::test]
    async fn cloud_response_forwards_media_headers_and_strips_upstream_secrets() {
        let server = httpmock::MockServer::start();
        let mock = server.mock(|when, then| {
            when.path("/media");
            then.status(206)
                .header("content-length", "4")
                .header("content-range", "bytes 0-3/10")
                .header("etag", "\"v1\"")
                .header("last-modified", "Wed, 21 Oct 2026 07:28:00 GMT")
                .header("x-upstream-secret", "do-not-leak")
                .body("abcd");
        });
        let upstream = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(server.url("/media"))
            .send()
            .await
            .unwrap();
        let response = cloud_response(upstream, "video/mp4");
        mock.assert_hits(1);
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()["content-type"], "video/mp4");
        assert_eq!(response.headers()["accept-ranges"], "bytes");
        assert_eq!(response.headers()["content-range"], "bytes 0-3/10");
        assert_eq!(response.headers()["etag"], "\"v1\"");
        assert!(!response.headers().contains_key("x-upstream-secret"));
        assert_eq!(to_bytes(response.into_body(), 16).await.unwrap(), "abcd");
    }

    #[tokio::test]
    async fn media_routes_handle_preflight_target_checks_and_revocation() {
        let token = Uuid::new_v4();
        {
            let mut media = MEDIA.lock().await;
            media.insert(
                token,
                MediaGrant {
                    account: "test-account".into(),
                    file: serde_json::from_value(serde_json::json!({
                        "asset": { "kind": "subtitle", "track": 0 },
                        "target": "local",
                        "path": "/nonexistent/sub.srt",
                        "size": 10,
                        "modifiedAt": "",
                        "needsAudio": false,
                        "source": "test"
                    }))
                    .unwrap(),
                    used: Instant::now(),
                },
            );
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, routes()).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        for route in ["local-media", "jbox-media"] {
            let preflight = client
                .request(
                    reqwest::Method::OPTIONS,
                    format!("http://{address}/{route}/{token}"),
                )
                .send()
                .await
                .unwrap();
            assert_eq!(preflight.status(), reqwest::StatusCode::NO_CONTENT);
            assert_eq!(preflight.headers()["access-control-allow-origin"], "*");
        }

        // Wrong route target is rejected before account lookup.
        let wrong_target = client
            .get(format!("http://{address}/jbox-media/{token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_target.status(), reqwest::StatusCode::NOT_FOUND);

        // Missing file on disk returns 404.
        let missing = serve_local_media(
            std::path::Path::new("/nonexistent/video.mp4"),
            mime(VideoAsset::video(1)),
            &HeaderMap::new(),
        )
        .await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            mime(VideoAsset { kind: AssetKind::Subtitle, track: 0 }),
            "application/x-subrip; charset=utf-8"
        );

        clear_media_grants().await;
        assert!(media_grant(&token.to_string(), VideoSyncTarget::Local)
            .await
            .is_none());
        task.abort();
    }
}
