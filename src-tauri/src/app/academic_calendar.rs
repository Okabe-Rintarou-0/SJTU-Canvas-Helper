use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};

use chrono::{DateTime, NaiveDate, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use tokio::{fs, sync::Mutex, task};

use super::{file_sync::write_atomic_bytes, App};

const CALENDAR_URL: &str = "https://geek.sjtu.edu.cn/api/calendar/";
const CACHE_VERSION: u32 = 1;
static CACHE: LazyLock<AcademicCalendarCache> = LazyLock::new(AcademicCalendarCache::default);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcademicCalendar {
    start_year: i32,
    semesters: Vec<AcademicCalendarSemester>,
    teaching_swaps: Vec<AcademicCalendarTeachingSwap>,
    #[serde(default)]
    holidays: Vec<AcademicCalendarDateRange>,
    #[serde(default)]
    makeup_workdays: Vec<AcademicCalendarMakeupWorkday>,
    #[serde(default)]
    special_dates: Vec<AcademicCalendarDateRange>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AcademicCalendarSemester {
    slug: String,
    name: String,
    #[serde(alias = "first_day")]
    first_day: String,
    #[serde(alias = "last_day")]
    last_day: Option<String>,
    #[serde(alias = "teaching_weeks")]
    teaching_weeks: Option<u32>,
    #[serde(alias = "exam_weeks")]
    exam_weeks: Option<u32>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AcademicCalendarTeachingSwap {
    date: String,
    name: String,
    #[serde(alias = "follows_semester")]
    follows_semester: Option<String>,
    #[serde(alias = "follows_week")]
    follows_week: Option<u32>,
    #[serde(alias = "follows_weekday")]
    follows_weekday: Option<u32>,
    #[serde(alias = "follows_date")]
    follows_date: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct AcademicCalendarDateRange {
    name: String,
    start: String,
    end: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct AcademicCalendarMakeupWorkday {
    date: String,
    name: String,
    #[serde(default)]
    compensates: Option<String>,
}

impl AcademicCalendar {
    fn is_valid_for(&self, start_year: i32) -> bool {
        self.start_year == start_year
            && self.semesters.iter().all(|semester| {
                !semester.slug.trim().is_empty()
                    && NaiveDate::parse_from_str(&semester.first_day, "%Y-%m-%d").is_ok()
            })
    }
}

#[derive(Deserialize)]
struct CalendarResponse {
    #[serde(default)]
    success: bool,
    data: Option<CalendarData>,
}

#[derive(Deserialize)]
struct CalendarData {
    semesters: Vec<AcademicCalendarSemester>,
    #[serde(default)]
    teaching_swaps: Vec<AcademicCalendarTeachingSwap>,
    #[serde(default)]
    holidays: Vec<AcademicCalendarDateRange>,
    #[serde(default)]
    makeup_workdays: Vec<AcademicCalendarMakeupWorkday>,
    #[serde(default)]
    special_dates: Vec<AcademicCalendarDateRange>,
}

#[derive(Deserialize, Serialize)]
struct CachedCalendar {
    #[serde(default)]
    version: u32,
    fetched_at: i64,
    calendar: AcademicCalendar,
}

impl CachedCalendar {
    fn is_fresh(&self, now: DateTime<Utc>) -> bool {
        if self.version != CACHE_VERSION {
            return false;
        }
        let today = (now + TimeDelta::hours(8)).date_naive();
        let end_of_year = NaiveDate::from_ymd_opt(self.calendar.start_year + 1, 8, 31).unwrap();
        let ttl = if self.calendar.semesters.is_empty() {
            TimeDelta::hours(6)
        } else if end_of_year < today {
            TimeDelta::days(30)
        } else {
            TimeDelta::days(1)
        };
        (0..ttl.num_seconds()).contains(&now.timestamp().saturating_sub(self.fetched_at))
    }
}

type YearCache = Arc<Mutex<Option<CachedCalendar>>>;

#[derive(Default)]
struct AcademicCalendarCache {
    years: Mutex<HashMap<i32, YearCache>>,
}

impl AcademicCalendarCache {
    async fn get(
        &self,
        start_year: i32,
        base_url: &str,
        cache_dir: Option<&Path>,
        now: DateTime<Utc>,
    ) -> Option<AcademicCalendar> {
        if !(2015..=2100).contains(&start_year) {
            return None;
        }

        let year = self
            .years
            .lock()
            .await
            .entry(start_year)
            .or_default()
            .clone();
        let mut cached = year.lock().await;
        if let Some(entry) = cached.as_ref().filter(|entry| entry.is_fresh(now)) {
            return Some(entry.calendar.clone());
        }

        let path = cache_dir.map(|dir| dir.join(format!("{start_year}.json")));
        if let Some(path) = path.as_deref() {
            if let Some(entry) = read_cache(path, start_year).await.filter(|entry| {
                cached
                    .as_ref()
                    .is_none_or(|memory| entry.fetched_at > memory.fetched_at)
            }) {
                *cached = Some(entry);
            }
        }
        if let Some(entry) = cached.as_ref().filter(|entry| entry.is_fresh(now)) {
            return Some(entry.calendar.clone());
        }

        if let Some(calendar) = fetch_calendar(base_url, start_year).await {
            let entry = CachedCalendar {
                version: CACHE_VERSION,
                fetched_at: now.timestamp(),
                calendar,
            };
            if let Some(path) = path {
                write_cache(path, &entry).await;
            }
            *cached = Some(entry);
        }
        cached.as_ref().map(|entry| entry.calendar.clone())
    }
}

async fn fetch_calendar(base_url: &str, start_year: i32) -> Option<AcademicCalendar> {
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?
        .get(base_url)
        .query(&[
            ("start", format!("{start_year}-09-01")),
            ("end", format!("{}-08-31", start_year + 1)),
        ])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: CalendarResponse = response.json().await.ok()?;
    let data = body.data.filter(|_| body.success)?;
    let calendar = AcademicCalendar {
        start_year,
        semesters: data.semesters,
        teaching_swaps: data.teaching_swaps,
        holidays: data.holidays,
        makeup_workdays: data.makeup_workdays,
        special_dates: data.special_dates,
    };
    calendar.is_valid_for(start_year).then_some(calendar)
}

async fn read_cache(path: &Path, start_year: i32) -> Option<CachedCalendar> {
    let bytes = fs::read(path).await.ok()?;
    let entry: CachedCalendar = serde_json::from_slice(&bytes).ok()?;
    entry.calendar.is_valid_for(start_year).then_some(entry)
}

async fn write_cache(path: PathBuf, entry: &CachedCalendar) {
    if let Ok(bytes) = serde_json::to_vec(entry) {
        let _ = task::spawn_blocking(move || {
            std::fs::create_dir_all(path.parent().unwrap())?;
            write_atomic_bytes(&path, &bytes)
        })
        .await;
    }
}

pub async fn get(start_year: i32) -> Option<AcademicCalendar> {
    let cache_dir = App::config_dir()
        .ok()
        .map(|dir| Path::new(&dir).join("academic-calendar"));
    CACHE
        .get(start_year, CALENDAR_URL, cache_dir.as_deref(), Utc::now())
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use serde_json::{json, Value};
    use tempfile::tempdir;

    const YEAR: i32 = 2026;
    const PATH: &str = "/api/calendar/";

    fn now() -> DateTime<Utc> {
        "2026-12-17T12:00:00Z".parse().unwrap()
    }

    fn semester() -> Value {
        json!({
            "slug": "2026-2027-1", "name": "2026-2027学年 秋季学期",
            "first_day": "2026-09-14", "last_day": "2027-01-17", "teaching_weeks": 16
        })
    }

    fn calendar_body(semester: Value) -> Value {
        json!({
            "success": true,
            "data": {
                "semesters": [semester],
                "teaching_swaps": [{
                    "date": "2026-09-20", "name": "调休上课", "follows_semester": "2026-2027-1",
                    "follows_week": 3, "follows_weekday": null, "follows_date": "2026-10-02"
                }],
                "holidays": [{"name": "国庆节", "start": "2026-10-01", "end": "2026-10-07"}],
                "makeup_workdays": [{"date": "2026-09-20", "name": "调休上班", "compensates": "国庆节"}],
                "special_dates": [{"name": "校庆日", "start": "2027-04-08", "end": "2027-04-08"}]
            }
        })
    }

    fn cached_calendar() -> CachedCalendar {
        CachedCalendar {
            version: CACHE_VERSION,
            fetched_at: (now() - TimeDelta::days(2)).timestamp(),
            calendar: AcademicCalendar {
                start_year: YEAR,
                semesters: vec![serde_json::from_value(semester()).unwrap()],
                teaching_swaps: vec![],
                holidays: vec![],
                makeup_workdays: vec![],
                special_dates: vec![],
            },
        }
    }

    #[tokio::test]
    async fn fetches_the_year_once_and_reuses_memory_and_disk() {
        let server = MockServer::start_async().await;
        let expected = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path(PATH)
                    .query_param("start", "2026-09-01")
                    .query_param("end", "2027-08-31");
                then.status(200).json_body(calendar_body(semester()));
            })
            .await;
        let url = server.url(PATH);
        let directory = tempdir().unwrap();
        let cache = AcademicCalendarCache::default();
        let (left, right) = tokio::join!(
            cache.get(YEAR, &url, Some(directory.path()), now()),
            cache.get(YEAR, &url, Some(directory.path()), now())
        );
        let calendar = left.unwrap();
        assert_eq!(right.as_ref(), Some(&calendar));
        assert_eq!(calendar.semesters[0].exam_weeks, None);
        let frontend = serde_json::to_value(&calendar).unwrap();
        assert_eq!(frontend["startYear"], YEAR);
        assert_eq!(frontend["semesters"][0]["firstDay"], "2026-09-14");
        assert_eq!(frontend["semesters"][0]["lastDay"], "2027-01-17");
        assert_eq!(frontend["semesters"][0]["teachingWeeks"], 16);
        assert_eq!(
            frontend["teachingSwaps"][0]["followsSemester"],
            "2026-2027-1"
        );
        assert_eq!(frontend["teachingSwaps"][0]["followsWeek"], 3);
        assert!(frontend["teachingSwaps"][0]["followsWeekday"].is_null());
        assert_eq!(frontend["teachingSwaps"][0]["followsDate"], "2026-10-02");
        assert_eq!(frontend["holidays"][0]["name"], "国庆节");
        assert_eq!(frontend["makeupWorkdays"][0]["compensates"], "国庆节");
        assert_eq!(frontend["specialDates"][0]["start"], "2027-04-08");

        let on_disk = AcademicCalendarCache::default();
        assert_eq!(
            on_disk
                .get(YEAR, &url, Some(directory.path()), now())
                .await
                .as_ref(),
            Some(&calendar)
        );
        let in_memory = cache.get(YEAR, &url, None, now()).await;
        assert_eq!(in_memory.as_ref(), Some(&calendar));
        expected.assert_async().await;
    }

    #[tokio::test]
    async fn replaces_expired_disk_cache_with_the_refreshed_year() {
        let server = MockServer::start_async().await;
        let expected = server
            .mock_async(|when, then| {
                let mut updated = semester();
                updated["first_day"] = json!("2026-09-15");
                when.method(GET).path(PATH);
                then.status(200)
                    .json_body(json!({ "success": true, "data": { "semesters": [updated] } }));
            })
            .await;
        let directory = tempdir().unwrap();
        let file = directory.path().join("2026.json");
        write_cache(file.clone(), &cached_calendar()).await;
        let calendar = AcademicCalendarCache::default()
            .get(YEAR, &server.url(PATH), Some(directory.path()), now())
            .await
            .unwrap();
        assert_eq!(calendar.semesters[0].first_day, "2026-09-15");
        assert!(calendar.teaching_swaps.is_empty());
        let persisted = read_cache(&file, YEAR).await.unwrap();
        assert_eq!(persisted.calendar, calendar);
        assert_eq!(persisted.fetched_at, now().timestamp());
        expected.assert_async().await;
    }

    #[tokio::test]
    async fn refresh_failure_falls_back_to_stale_disk_or_none() {
        let server = MockServer::start_async().await;
        for (status, body) in [
            (500, "{}"),
            (200, "malformed JSON"),
            (200, r#"{"success":false,"data":{"semesters":[]}}"#),
            (200, r#"{"success":true,"data":{}}"#),
            (
                200,
                r#"{"success":true,"data":{"semesters":[{"slug":"2026-2027-1"}]}}"#,
            ),
        ] {
            let expected = server
                .mock_async(|when, then| {
                    when.method(GET).path(PATH);
                    then.status(status).body(body);
                })
                .await;
            let url = server.url(PATH);
            let directory = tempdir().unwrap();
            let stale = cached_calendar();
            write_cache(directory.path().join("2026.json"), &stale).await;
            let actual = AcademicCalendarCache::default()
                .get(YEAR, &url, Some(directory.path()), now())
                .await;
            assert_eq!(actual, Some(stale.calendar));
            let cold = tempdir().unwrap();
            let actual = AcademicCalendarCache::default()
                .get(YEAR, &url, Some(cold.path()), now())
                .await;
            assert!(actual.is_none());
            expected.assert_hits_async(2).await;
            expected.delete_async().await;
        }
    }

    #[tokio::test]
    async fn skips_the_network_for_out_of_range_years() {
        let server = MockServer::start_async().await;
        let request = server
            .mock_async(|when, then| {
                when.method(GET).path(PATH);
                then.status(500);
            })
            .await;
        let cache = AcademicCalendarCache::default();
        for year in [2014, 2101] {
            assert!(cache
                .get(year, &server.url(PATH), None, now())
                .await
                .is_none());
        }
        request.assert_hits_async(0).await;
    }

    #[test]
    fn cache_lifetimes_depend_on_the_shanghai_date_and_publication() {
        let mut entry = cached_calendar();
        let last_day = "2027-08-31T15:59:59Z".parse::<DateTime<Utc>>().unwrap();
        entry.fetched_at = (last_day - TimeDelta::days(2)).timestamp();
        assert!(!entry.is_fresh(last_day));
        assert!(entry.is_fresh(last_day + TimeDelta::seconds(1)));
        assert!(!entry.is_fresh(last_day + TimeDelta::days(28)));
        assert!(entry.is_fresh(last_day - TimeDelta::days(1) - TimeDelta::seconds(1)));
        assert!(!entry.is_fresh(last_day - TimeDelta::days(1)));

        entry.calendar.semesters.clear();
        let fetched_at = DateTime::from_timestamp(entry.fetched_at, 0).unwrap();
        assert!(entry.is_fresh(fetched_at + TimeDelta::hours(6) - TimeDelta::seconds(1)));
        assert!(!entry.is_fresh(fetched_at + TimeDelta::hours(6)));
    }
}
