use std::time::Duration;

use chrono::{Datelike, NaiveDate};
use serde::Serialize;

use super::App;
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
        let courses = async {
            if let Ok(Some(saved)) = self.cache.get_recent::<CampusRead>(&course_key, 300) {
                return saved;
            }
            let result = tokio::time::timeout(
                Duration::from_secs(40),
                campus_schedule::courses(cookie, start, end),
            )
            .await
            .unwrap_or_else(|_| CampusRead::failed("交大日历请求超时。"));
            if result.error.is_none() {
                let _ = self.cache.set_recent(&course_key, &result);
            }
            result
        };
        let exams = async {
            if let Ok(Some(saved)) = self.cache.get_recent::<CampusRead>(&exam_key, 300) {
                return saved;
            }
            let result = tokio::time::timeout(
                Duration::from_secs(40),
                campus_schedule::exams(cookie, start, end),
            )
            .await
            .unwrap_or_else(|_| CampusRead::failed("考试安排请求超时。"));
            if result.error.is_none() {
                let _ = self.cache.set_recent(&exam_key, &result);
            }
            result
        };
        let (courses, exams) = tokio::join!(courses, exams);
        CampusSchedule { courses, exams }
    }
}
