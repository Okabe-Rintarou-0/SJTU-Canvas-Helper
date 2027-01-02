use std::{
    collections::{HashMap, HashSet},
    hash::{BuildHasher, RandomState},
    time::Duration,
};

use reqwest::{header, Response, Url};
use serde::de::DeserializeOwned;
use tokio::{
    sync::{Mutex, Semaphore},
    time::{sleep_until, Instant},
};

use super::Client;
use crate::error::{AppError, Result};

/// Token-authenticated Canvas traffic must not share browser cookies with LTI
/// sessions, or implicitly replay a write after a redirect.
pub(super) struct CanvasHttp {
    pub(super) client: reqwest::Client,
    reads: Semaphore,
    // Rate limits are scoped to a credential. Keep only an in-process fingerprint.
    fingerprints: RandomState,
    resume: Mutex<HashMap<u64, Instant>>,
}

impl CanvasHttp {
    pub(super) fn new(no_proxy: bool) -> Self {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .user_agent(concat!("SJTU-Canvas-Helper/", env!("CARGO_PKG_VERSION")));
        if no_proxy {
            builder = builder.no_proxy();
        }
        Self {
            client: builder.build().unwrap(),
            reads: Semaphore::new(6),
            fingerprints: RandomState::new(),
            resume: Mutex::new(HashMap::new()),
        }
    }
}

fn retry_delay(response: &Response, attempt: u32) -> Duration {
    let value = response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok());
    let seconds = value.and_then(|s| {
        s.parse::<u64>().ok().or_else(|| {
            let date = chrono::DateTime::parse_from_rfc2822(s).ok()?;
            Some((date.timestamp() - chrono::Utc::now().timestamp()).max(0) as u64)
        })
    });
    Duration::from_secs(seconds.unwrap_or(1 << attempt).min(3600))
}

fn next_link(response: &Response, initial: &Url) -> Result<Option<Url>> {
    let invalid = || AppError::Canvas("分页链接无效，请刷新重试");
    let mut next = None;
    for value in response.headers().get_all(header::LINK) {
        for entry in value.to_str().map_err(|_| invalid())?.split('<').skip(1) {
            let (href, params) = entry.split_once('>').ok_or_else(invalid)?;
            let is_next = params
                .split(';')
                .filter_map(|p| p.trim().split_once('='))
                .any(|(k, v)| {
                    k.trim().eq_ignore_ascii_case("rel")
                        && v.trim()
                            .trim_end_matches(',')
                            .trim()
                            .trim_matches('"')
                            .split_ascii_whitespace()
                            .any(|r| r.eq_ignore_ascii_case("next"))
                });
            if !is_next {
                continue;
            }
            let mut url = response.url().join(href).map_err(|_| invalid())?;
            url.set_fragment(None);
            if url.origin() != initial.origin()
                || !url.username().is_empty()
                || url.password().is_some()
                || next.as_ref().is_some_and(|previous| previous != &url)
            {
                return Err(invalid());
            }
            next = Some(url);
        }
    }
    Ok(next)
}

impl Client {
    pub(super) async fn canvas_get(&self, url: &str, token: Option<&str>) -> Result<Response> {
        let api = &self.canvas_http;
        let _permit = api
            .reads
            .acquire()
            .await
            .expect("Canvas read semaphore never closes");
        let scope = token.map(|value| api.fingerprints.hash_one(value));
        let deadline = Instant::now() + Duration::from_secs(10);
        for attempt in 0..=2 {
            if let Some(key) = scope {
                loop {
                    let Some(resume) = api.resume.lock().await.get(&key).copied() else {
                        break;
                    };
                    if resume <= Instant::now() {
                        break;
                    }
                    if resume > deadline {
                        return Err(AppError::Canvas("Canvas 请求过于频繁，请稍后重试"));
                    }
                    sleep_until(resume).await;
                }
            }
            let mut request = api.client.get(url);
            if let Some(token) = token {
                request = request.bearer_auth(token);
            }
            let response = self.debug_store.send(&api.client, request.build()?).await?;
            let Some(key) = scope else {
                return Ok(response);
            };
            if response.status() != reqwest::StatusCode::TOO_MANY_REQUESTS {
                return Ok(response);
            }
            let retry = Instant::now() + retry_delay(&response, attempt);
            let mut resume = api.resume.lock().await;
            resume.retain(|_, until| *until > Instant::now());
            resume
                .entry(key)
                .and_modify(|until| *until = (*until).max(retry))
                .or_insert(retry);
        }
        Err(AppError::Canvas("Canvas 请求过于频繁，请稍后重试"))
    }

    pub async fn list_items<T: DeserializeOwned>(&self, url: &str, token: &str) -> Result<Vec<T>> {
        self.list_pages(url, token, 100, true).await
    }

    pub(super) async fn list_pages<T: DeserializeOwned>(
        &self,
        url: &str,
        token: &str,
        size: usize,
        fallback: bool,
    ) -> Result<Vec<T>> {
        let initial = Url::parse(url).map_err(|_| AppError::Canvas("列表地址无效"))?;
        let numbered = |page: usize| {
            let mut target = initial.clone();
            target
                .query_pairs_mut()
                .append_pair("page", &page.to_string())
                .append_pair("per_page", &size.to_string());
            target
        };
        let mut target = numbered(1);
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        let mut numeric = fallback;
        loop {
            if seen.len() >= 1000 || !seen.insert(target.clone()) {
                return Err(AppError::Canvas("分页异常，无法确认列表是否完整"));
            }
            let response = self
                .get_request_with_token(target.as_str(), None::<&str>, token)
                .await?
                .error_for_status()?;
            numeric &= !response.headers().contains_key(header::LINK);
            let next = next_link(&response, &initial)?;
            let batch: Vec<T> = self.parse_response_json(response).await?;
            let empty = batch.is_empty();
            items.extend(batch);
            // Canvas cursor URLs include their own parameters. Only use legacy
            // page numbers when no Link header has ever been returned.
            target = match next {
                Some(url) => url,
                None if numeric && !empty => numbered(seen.len() + 1),
                None => return Ok(items),
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Client;
    use httpmock::prelude::*;

    fn client(server: &MockServer) -> Client {
        Client::new_without_proxy(server.base_url().as_str(), "", "", "", None)
    }

    #[tokio::test]
    async fn follows_opaque_cursor_verbatim_and_does_not_invent_a_third_page() {
        let server = MockServer::start();
        let next = server.url("/items?cursor=xy%2Bz%3D&filter=1");
        server.mock(|when, then| {
            when.method(GET).path("/items").query_param("page", "1");
            then.header("Link", format!("<{next}>; rel=\"next\""))
                .body("[1]");
        });
        let second = server.mock(|when, then| {
            when.method(GET)
                .path("/items")
                .query_param("cursor", "xy+z=")
                .query_param("filter", "1")
                .header("authorization", "Bearer token");
            then.body("[2]");
        });
        assert_eq!(
            client(&server)
                .list_items::<u64>(&server.url("/items"), "token")
                .await
                .unwrap(),
            [1, 2]
        );
        second.assert_hits(1);
    }

    #[tokio::test]
    async fn rejects_pagination_loops_and_cross_site_continuations() {
        let server = MockServer::start();
        let other = MockServer::start();
        let foreign = other.mock(|_, then| {
            then.body("[]");
        });
        for link in [
            other.url("/foreign"),
            server.url("/items?page=1&per_page=100"),
        ] {
            let mut first = server.mock(|when, then| {
                when.method(GET).path("/items");
                then.header("Link", format!("<{link}>; rel=\"next\""))
                    .body("[1]");
            });
            assert!(client(&server)
                .list_items::<u64>(&server.url("/items"), "token")
                .await
                .is_err());
            first.assert_hits(1);
            first.delete();
        }
        foreign.assert_hits(0);
    }

    #[tokio::test]
    async fn grouped_submissions_follow_the_server_cursor_within_a_batch() {
        let server = MockServer::start();
        let path = "/api/v1/courses/41/students/submissions";
        server.mock(|when, then| {
            when.method(GET)
                .path(path)
                .query_param("grouped", "true")
                .query_param("student_ids[]", "3");
            then.header("Link", r#"<?cursor=next>; rel="next""#)
                .body(r#"[{"user_id":3}]"#);
        });
        server.mock(|when, then| {
            when.method(GET).path(path).query_param("cursor", "next");
            then.body(r#"[{"user_id":5}]"#);
        });
        let rows = client(&server)
            .list_user_submissions(41, &[3, 5], "token")
            .await
            .unwrap();
        assert_eq!(
            rows.iter().map(|row| row.user_id).collect::<Vec<_>>(),
            [3, 5]
        );
    }

    #[tokio::test]
    async fn limits_read_retries_and_never_replays_writes() {
        let server = MockServer::start();
        let client = client(&server);
        let limited = server.mock(|when, then| {
            when.method(GET).path("/items");
            then.status(429).header("Retry-After", "0");
        });
        assert!(client
            .list_items::<u64>(&server.url("/items"), "token")
            .await
            .is_err());
        limited.assert_hits(3);
        let long_wait = server.mock(|when, then| {
            when.method(GET).path("/busy");
            then.status(429).header("Retry-After", "120");
        });
        assert!(client
            .list_items::<u64>(&server.url("/busy"), "token")
            .await
            .is_err());
        assert!(client
            .list_items::<u64>(&server.url("/busy"), "token")
            .await
            .is_err());
        long_wait.assert_hits(1);
        let other = server.mock(|when, then| {
            when.method(GET)
                .path("/other")
                .header("authorization", "Bearer different");
            then.body("[]");
        });
        client
            .list_items::<u64>(&server.url("/other"), "different")
            .await
            .unwrap();
        other.assert_hits(1);
        let write = server.mock(|when, then| {
            when.method(POST);
            then.status(429).header("Retry-After", "0");
        });
        let target = client.submission_target(1, 2, "token".into()).await;
        assert!(client.submit_assignment(&target, &[], None).await.is_err());
        write.assert_hits(1);
    }
}
