use std::{future::Future, time::Duration};

use chrono::{Datelike, NaiveDate};
use serde::Serialize;

use super::{cache::Cache, App};
use crate::client::campus_schedule::{self, CampusRead};

#[derive(Default, Serialize)]
pub struct CampusSchedule {
    courses: CampusRead,
    exams: CampusRead,
}

impl App {
    pub async fn get_campus_schedule(&self, start: &str, end: &str) -> CampusSchedule {
        let config = self.config.read().await;
        if !config.experimental_campus_schedule {
            return CampusSchedule::default();
        }
        let (Ok(start), Ok(end)) = (
            NaiveDate::parse_from_str(start, "%Y-%m-%d"),
            NaiveDate::parse_from_str(end, "%Y-%m-%d"),
        ) else {
            return CampusSchedule::default();
        };
        if end < start || (end - start).num_days() > 62 || start.year() < 2015 || end.year() > 2100
        {
            return CampusSchedule::default();
        }
        if config.ja_auth_cookie.trim().is_empty() {
            let message = "请在账号设置中连接额外 jAccount 登录态。";
            return CampusSchedule {
                courses: CampusRead::failed(message),
                exams: CampusRead::failed(message),
            };
        }

        // Keep the account read guard until results are stored, so switching
        // accounts or replacing their extra login can't publish stale data.
        let cookie = &config.ja_auth_cookie;
        let course_key = format!("campus_courses:{start}:{end}");
        let exam_key = format!("campus_exams:{start}:{end}");
        let (courses, exams) = tokio::join!(
            fetch_cached(
                &self.cache,
                &course_key,
                campus_schedule::courses(cookie, start, end),
                "交大日历请求超时。"
            ),
            fetch_cached(
                &self.cache,
                &exam_key,
                campus_schedule::exams(cookie, start, end),
                "考试安排请求超时。"
            ),
        );
        CampusSchedule { courses, exams }
    }
}

async fn fetch_cached(
    cache: &Cache,
    key: &str,
    fetch: impl Future<Output = CampusRead>,
    timeout_message: &str,
) -> CampusRead {
    if let Ok(Some(saved)) = cache.get_recent::<CampusRead>(key, 300) {
        return saved;
    }
    let result = tokio::time::timeout(Duration::from_secs(40), fetch)
        .await
        .unwrap_or_else(|_| CampusRead::failed(timeout_message));
    if result.error.is_none() {
        let _ = cache.set_recent(key, &result);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::basic::live_proxy_tests::app_with_base_url;
    use crate::client::campus_schedule::CampusEvent;

    fn event() -> CampusEvent {
        CampusEvent {
            key: "sample".into(),
            title: "课程 A".into(),
            start: "2026-10-01T08:00:00+08:00".into(),
            end: "2026-10-01T09:40:00+08:00".into(),
            location: "教学楼 101".into(),
            kind: "course".into(),
        }
    }

    #[tokio::test]
    async fn campus_cache_reuses_success_but_retries_partial_results() {
        let cache = Cache::default();
        let partial = fetch_cached(
            &cache,
            "courses",
            async {
                CampusRead {
                    events: vec![event()],
                    error: Some("partial".into()),
                }
            },
            "timeout",
        )
        .await;
        assert_eq!(partial.events, vec![event()]);
        assert_eq!(partial.error.as_deref(), Some("partial"));
        assert!(cache
            .get_recent::<CampusRead>("courses", 300)
            .unwrap()
            .is_none());

        let fetched = fetch_cached(
            &cache,
            "courses",
            async {
                CampusRead {
                    events: vec![event()],
                    error: None,
                }
            },
            "timeout",
        )
        .await;
        assert_eq!(fetched.events, vec![event()]);
        let cached = fetch_cached(
            &cache,
            "courses",
            async { panic!("cache hit must not poll the fetch") },
            "timeout",
        )
        .await;
        assert_eq!(cached.events, fetched.events);
        assert!(cached.error.is_none());
    }

    #[tokio::test]
    async fn campus_schedule_checks_opt_in_and_reuses_independent_cache_entries() {
        let app = app_with_base_url("http://127.0.0.1", "synthetic-token");
        let disabled = app.get_campus_schedule("2026-10-01", "2026-10-02").await;
        assert!(disabled.courses.events.is_empty() && disabled.courses.error.is_none());

        app.config.write().await.experimental_campus_schedule = true;
        for (start, end) in [
            ("invalid", "2026-10-01"),
            ("2026-10-02", "2026-10-01"),
            ("2026-10-01", "2027-01-01"),
        ] {
            let result = app.get_campus_schedule(start, end).await;
            assert!(result.courses.error.is_none() && result.exams.error.is_none());
        }
        let missing = app.get_campus_schedule("2026-10-01", "2026-10-02").await;
        assert!(missing.courses.error.is_some() && missing.exams.error.is_some());

        app.config.write().await.ja_auth_cookie = "invalid;cookie".into();
        app.cache
            .set_recent(
                "campus_courses:2026-10-01:2026-10-02",
                CampusRead {
                    events: vec![event()],
                    error: None,
                },
            )
            .unwrap();
        let result = app.get_campus_schedule("2026-10-01", "2026-10-02").await;
        assert_eq!(result.courses.events, vec![event()]);
        assert!(result.courses.error.is_none());
        assert!(result.exams.error.is_some());
        assert!(app
            .cache
            .get_recent::<CampusRead>("campus_exams:2026-10-01:2026-10-02", 300)
            .unwrap()
            .is_none());

        app.cache
            .set_recent("campus_exams:2026-10-01:2026-10-02", CampusRead::default())
            .unwrap();
        let result = app.get_campus_schedule("2026-10-01", "2026-10-02").await;
        assert!(result.courses.error.is_none() && result.exams.error.is_none());
    }
}
