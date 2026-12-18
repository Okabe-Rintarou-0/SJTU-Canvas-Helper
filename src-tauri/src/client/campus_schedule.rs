use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};

use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, NaiveDateTime, TimeZone};
use regex::Regex;
use reqwest::{
    cookie::{CookieStore, Jar},
    header::{COOKIE, LOCATION, SET_COOKIE},
    redirect, Client, Response, Url,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const AUTH_HOST: &str = "jaccount.sjtu.edu.cn";
const AUTHORIZE: &str = "https://jaccount.sjtu.edu.cn/oauth2/authorize";
const LOGIN: &str = "https://jaccount.sjtu.edu.cn/jaccount/jalogin";
const CALENDAR_LOGIN: &str = "https://calendar.sjtu.edu.cn/login";
const ACADEMIC_LOGIN: &str = "https://i.sjtu.edu.cn/jaccountlogin";
const EXAMS_PAGE: &str =
    "https://i.sjtu.edu.cn/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105&layout=default";
const EXAMS_QUERY: &str =
    "https://i.sjtu.edu.cn/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105";
const FLOW_ERROR: &str = "jAccount 登录流程异常，请检查额外登录态。";
const LOGIN_ERROR: &str = "额外登录态不可用，请在账号设置中重新扫码。";
const NETWORK_ERROR: &str = "校内服务请求失败，请检查网络连接。";
const DATA_ERROR: &str = "校内服务返回的数据不完整或无法识别。";

type CampusResult<T> = Result<T, &'static str>;

#[derive(Clone, Copy)]
enum Portal {
    Calendar,
    Academic,
}

impl Portal {
    fn login(self) -> &'static str {
        match self {
            Self::Calendar => CALENDAR_LOGIN,
            Self::Academic => ACADEMIC_LOGIN,
        }
    }

    fn host(self) -> &'static str {
        match self {
            Self::Calendar => "calendar.sjtu.edu.cn",
            Self::Academic => "i.sjtu.edu.cn",
        }
    }

    fn client_id(self) -> &'static str {
        match self {
            Self::Calendar => "VJ8CM9pQxlqefw4LMLP2",
            Self::Academic => "MVJGw8u0bzoMJVbfb4Fk",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CampusEvent {
    pub key: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub location: String,
    pub kind: String,
}

#[derive(Default, Deserialize, Serialize)]
pub struct CampusRead {
    pub events: Vec<CampusEvent>,
    pub error: Option<String>,
}

impl CampusRead {
    pub fn failed(error: &str) -> Self {
        Self {
            events: vec![],
            error: Some(error.to_owned()),
        }
    }
}

// Each portal has its own transient host-only cookie jar. The user's jAccount
// cookie is attached to the exact login endpoint once, never to Canvas or a
// resource endpoint, and never through the normal diagnostic request logger.
struct Session {
    client: Client,
    portal: Portal,
    auth: Jar,
    site: Jar,
}

fn fixed_url(raw: &str) -> Url {
    Url::parse(raw).expect("fixed campus URL")
}

fn at(url: &Url, endpoint: &str) -> bool {
    let expected = fixed_url(endpoint);
    url.scheme() == "https"
        && url.host_str() == expected.host_str()
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == expected.path()
        && url.fragment().is_none()
}

fn query(url: &Url) -> CampusResult<HashMap<String, String>> {
    let mut fields = HashMap::new();
    for (key, value) in url.query_pairs() {
        if value.is_empty()
            || value.len() > 16384
            || fields
                .insert(key.into_owned(), value.into_owned())
                .is_some()
        {
            return Err(FLOW_ERROR);
        }
    }
    Ok(fields)
}

fn redirect_to(response: &Response) -> CampusResult<Url> {
    if !response.status().is_redirection() {
        return Err(LOGIN_ERROR);
    }
    let raw = response
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(FLOW_ERROR)?;
    let mut url = response.url().join(raw).map_err(|_| FLOW_ERROR)?;
    if url.scheme() == "http"
        && url.host_str() == Some("i.sjtu.edu.cn")
        && url.path() == "/jaccountlogin"
    {
        url.set_scheme("https").map_err(|_| FLOW_ERROR)?;
    }
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(FLOW_ERROR);
    }
    Ok(url)
}

impl Session {
    fn new(portal: Portal) -> CampusResult<Self> {
        let client = Client::builder()
            .redirect(redirect::Policy::none())
            .referer(false)
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| NETWORK_ERROR)?;
        Ok(Self {
            client,
            portal,
            auth: Jar::default(),
            site: Jar::default(),
        })
    }

    async fn send(
        &self,
        mut request: reqwest::RequestBuilder,
        url: &Url,
        root: Option<&str>,
    ) -> CampusResult<Response> {
        let jar = match url.host_str() {
            Some(AUTH_HOST) if at(url, AUTHORIZE) || at(url, LOGIN) => &self.auth,
            Some(host)
                if host == self.portal.host()
                    && url.scheme() == "https"
                    && url.port().is_none()
                    && url.username().is_empty()
                    && url.password().is_none() =>
            {
                &self.site
            }
            _ => return Err(FLOW_ERROR),
        };
        let mut cookies = jar
            .cookies(url)
            .and_then(|value| value.to_str().ok().map(str::to_owned))
            .unwrap_or_default();
        if let Some(root) = root {
            if !at(url, LOGIN) {
                return Err(FLOW_ERROR);
            }
            if !cookies.is_empty() {
                cookies.push_str("; ");
            }
            cookies.push_str(&format!("JAAuthCookie={root}"));
        }
        if !cookies.is_empty() {
            request = request.header(COOKIE, cookies);
        }
        let response = request.send().await.map_err(|_| NETWORK_ERROR)?;
        for raw in response.headers().get_all(SET_COOKIE) {
            let Ok(raw) = raw.to_str() else { continue };
            let mut parts = raw.split(';');
            let Some(first) = parts.next() else { continue };
            let Some((name, _)) = first.split_once('=') else {
                continue;
            };
            if ["JAAuthCookie", "JATrustCookie"]
                .iter()
                .any(|root| name.trim().eq_ignore_ascii_case(root))
            {
                continue;
            }
            let mut host_only = first.to_owned();
            let mut valid = true;
            for attr in parts {
                if let Some((key, domain)) = attr.trim().split_once('=') {
                    if key.eq_ignore_ascii_case("domain") {
                        valid &= url.host_str().is_some_and(|host| {
                            domain
                                .trim()
                                .trim_start_matches('.')
                                .eq_ignore_ascii_case(host)
                        });
                        continue;
                    }
                }
                host_only.push(';');
                host_only.push_str(attr);
            }
            if valid {
                jar.add_cookie_str(&host_only, url);
            }
        }
        Ok(response)
    }

    async fn get(&self, url: &Url, root: Option<&str>) -> CampusResult<Response> {
        self.send(self.client.get(url.clone()), url, root).await
    }

    async fn open(portal: Portal, raw: &str) -> CampusResult<Self> {
        let root = raw.trim();
        if root.is_empty()
            || root.len() > 8192
            || root
                .bytes()
                .any(|b| !b.is_ascii_graphic() || b";,\\\"".contains(&b))
        {
            return Err(LOGIN_ERROR);
        }
        let session = Self::new(portal)?;
        let start = fixed_url(portal.login());
        let authorize = redirect_to(&session.get(&start, None).await?)?;
        if !at(&authorize, AUTHORIZE) {
            return Err(FLOW_ERROR);
        }
        let fields = query(&authorize)?;
        let scope = match portal {
            Portal::Calendar => "openid basic essential",
            Portal::Academic => "essential",
        };
        let callback = fields.get("redirect_uri").map(String::as_str);
        if fields.get("response_type").map(String::as_str) != Some("code")
            || fields.get("client_id").map(String::as_str) != Some(portal.client_id())
            || fields.get("scope").map(String::as_str) != Some(scope)
            || !(callback == Some(portal.login())
                || matches!(portal, Portal::Academic)
                    && callback == Some("http://i.sjtu.edu.cn/jaccountlogin"))
        {
            return Err(FLOW_ERROR);
        }
        let mut state = fields.get("state").cloned();
        if matches!(portal, Portal::Calendar) && state.is_none() {
            return Err(FLOW_ERROR);
        }
        let login = redirect_to(&session.get(&authorize, None).await?)?;
        if !at(&login, LOGIN) {
            return Err(FLOW_ERROR);
        }
        let fields = query(&login)?;
        if fields.get("sid").map(String::as_str) != Some("jaoauth220160718")
            || !fields.contains_key("returl")
            || !fields.contains_key("se")
        {
            return Err(FLOW_ERROR);
        }
        let mut callback = redirect_to(&session.get(&login, Some(root)).await?)?;
        for _ in 0..5 {
            if !at(&callback, AUTHORIZE) {
                break;
            }
            let fields = query(&callback)?;
            if !fields.contains_key("context") || !fields.contains_key("jatkt") {
                return Err(FLOW_ERROR);
            }
            if matches!(portal, Portal::Academic) && fields.contains_key("state") {
                state = fields.get("state").cloned();
            }
            callback = redirect_to(&session.get(&callback, None).await?)?;
        }
        if !at(&callback, portal.login()) {
            return Err(FLOW_ERROR);
        }
        let fields = query(&callback)?;
        if (matches!(portal, Portal::Calendar) || fields.contains_key("state"))
            && fields.get("state") != state.as_ref()
            || !(fields.contains_key("code")
                || matches!(portal, Portal::Academic) && fields.contains_key("jatkt"))
        {
            return Err(FLOW_ERROR);
        }
        let response = session.get(&callback, None).await?;
        if response.status().is_redirection() {
            let target = redirect_to(&response)?;
            if target.host_str() != Some(portal.host()) || target.query().is_some() {
                return Err(FLOW_ERROR);
            }
        } else if !response.status().is_success() {
            return Err(LOGIN_ERROR);
        }
        Ok(session)
    }

    async fn json<T: serde::de::DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
        url: &Url,
    ) -> CampusResult<T> {
        let mut response = self
            .send(request.header("Accept", "application/json"), url, None)
            .await?;
        if response.status().is_redirection() || matches!(response.status().as_u16(), 401 | 403) {
            return Err(LOGIN_ERROR);
        }
        if !response.status().is_success() {
            return Err(NETWORK_ERROR);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK_ERROR)? {
            if body.len() + chunk.len() > 8 * 1024 * 1024 {
                return Err(DATA_ERROR);
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| DATA_ERROR)
    }
}

fn shanghai() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("fixed timezone")
}

fn calendar_time(raw: &str) -> Option<DateTime<FixedOffset>> {
    if let Ok(time) = DateTime::parse_from_rfc3339(raw) {
        return Some(time.with_timezone(&shanghai()));
    }
    for format in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(time) = NaiveDateTime::parse_from_str(raw, format) {
            return shanghai().from_local_datetime(&time).single();
        }
    }
    None
}

fn identifier(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    data: Option<T>,
}

#[derive(Deserialize)]
struct CalendarInfo {
    id: Value,
    name: String,
}

#[derive(Deserialize)]
struct Calendars {
    my: Vec<CalendarInfo>,
    share: Option<Vec<CalendarInfo>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CalendarRow {
    #[serde(default)]
    event_id: Value,
    #[serde(default)]
    calendar_id: Value,
    title: Option<String>,
    title_en: Option<String>,
    start_time: Option<String>,
    end_time: Option<String>,
    location: Option<String>,
    location_en: Option<String>,
    all_day: Option<bool>,
}

#[derive(Deserialize)]
struct CalendarData {
    events: Vec<CalendarRow>,
}

fn preferred(first: Option<String>, second: Option<String>) -> String {
    first
        .filter(|s| !s.trim().is_empty())
        .or(second)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

fn course_event(row: CalendarRow) -> CampusResult<Option<CampusEvent>> {
    if row.all_day.unwrap_or(false) {
        return Ok(None);
    }
    let start = row
        .start_time
        .as_deref()
        .and_then(calendar_time)
        .ok_or(DATA_ERROR)?;
    let end = row
        .end_time
        .as_deref()
        .and_then(calendar_time)
        .ok_or(DATA_ERROR)?;
    let title = preferred(row.title, row.title_en);
    if start >= end || title.is_empty() {
        return Err(DATA_ERROR);
    }
    let location = preferred(row.location, row.location_en);
    Ok(Some(CampusEvent {
        key: format!(
            "course:{}:{}:{}:{}",
            identifier(&row.calendar_id),
            identifier(&row.event_id),
            start.to_rfc3339(),
            title
        ),
        title,
        start: start.to_rfc3339(),
        end: end.to_rfc3339(),
        location,
        kind: "course".into(),
    }))
}

fn is_course_calendar(name: &str) -> bool {
    name.contains("课程") || name.contains("课表") || name.to_lowercase().contains("course")
}

async fn read_courses(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusResult<CampusRead> {
    let session = Session::open(Portal::Calendar, cookie).await?;
    let list = fixed_url("https://calendar.sjtu.edu.cn/api/calendar/list");
    let response: Envelope<Calendars> = session
        .json(session.client.get(list.clone()), &list)
        .await?;
    let data = response
        .data
        .filter(|_| response.success)
        .ok_or(DATA_ERROR)?;
    let mut ids = HashSet::new();
    for info in data.my.into_iter().chain(data.share.unwrap_or_default()) {
        let id = identifier(&info.id);
        if id.is_empty() || info.name.trim().is_empty() {
            return Err(DATA_ERROR);
        }
        if is_course_calendar(&info.name) {
            ids.insert(id);
        }
    }
    let mut output = CampusRead::default();
    if ids.is_empty() {
        return Ok(output);
    }
    let url = fixed_url("https://calendar.sjtu.edu.cn/api/event/list");
    let mut seen = HashSet::new();
    let mut first = start;
    while first <= end {
        let last = (first + chrono::Days::new(30)).min(end);
        let params = [
            ("startDate", format!("{first} 00:00")),
            ("endDate", format!("{last} 23:59")),
            ("weekly", "false".into()),
            ("ids", "".into()),
        ];
        let response: CampusResult<Envelope<CalendarData>> = session
            .json(session.client.get(url.clone()).query(&params), &url)
            .await;
        match response
            .and_then(|response| response.data.filter(|_| response.success).ok_or(DATA_ERROR))
        {
            Ok(data) => {
                for row in data.events {
                    if !ids.contains(&identifier(&row.calendar_id)) {
                        continue;
                    }
                    match course_event(row) {
                        Ok(Some(event)) if seen.insert(event.key.clone()) => {
                            output.events.push(event)
                        }
                        Ok(_) => {}
                        Err(error) => output.error = Some(error.into()),
                    }
                }
            }
            Err(error) => {
                output.error = Some(error.into());
                break;
            }
        }
        first = last + chrono::Days::new(1);
    }
    Ok(output)
}

static EXAM_TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(\d{4}-\d{2}-\d{2})\s*[(（]\s*(\d{1,2}:\d{2})\s*[-~至—～]\s*(\d{1,2}:\d{2})\s*[)）]",
    )
    .expect("fixed exam time")
});

#[derive(Deserialize)]
struct ExamRow {
    #[serde(default)]
    sjbh: Value,
    #[serde(default)]
    xnm: Value,
    #[serde(default)]
    xqm: Value,
    kcmc: Option<String>,
    kch: Option<String>,
    kssj: Option<String>,
    cdxqmc: Option<String>,
    xqmc: Option<String>,
    cdmc: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExamData {
    items: Option<Vec<ExamRow>>,
    #[serde(default)]
    total_result: Value,
    #[serde(default)]
    current_page: Value,
    success: Option<bool>,
}

fn exam_event(row: ExamRow, year: i32, term: &str) -> CampusResult<Option<CampusEvent>> {
    let raw_year = identifier(&row.xnm);
    let raw_term = identifier(&row.xqm);
    if (!raw_year.is_empty() && raw_year != year.to_string())
        || (!raw_term.is_empty() && raw_term != term)
    {
        return Err(DATA_ERROR);
    }
    let when = row.kssj.as_deref().unwrap_or("").trim();
    if matches!(when, "" | "待定" | "未安排") {
        return Ok(None);
    }
    let captures = EXAM_TIME.captures(when).ok_or(DATA_ERROR)?;
    let start = calendar_time(&format!("{} {}", &captures[1], &captures[2])).ok_or(DATA_ERROR)?;
    let end = calendar_time(&format!("{} {}", &captures[1], &captures[3])).ok_or(DATA_ERROR)?;
    let title = row.kcmc.unwrap_or_default().trim().to_owned();
    if start >= end || title.is_empty() {
        return Err(DATA_ERROR);
    }
    let code = row.kch.unwrap_or_default();
    let location = format!(
        "{} {}",
        preferred(row.cdxqmc, row.xqmc),
        row.cdmc.unwrap_or_default()
    )
    .trim()
    .to_owned();
    Ok(Some(CampusEvent {
        key: format!(
            "exam:{year}:{term}:{}:{code}:{}:{title}",
            identifier(&row.sjbh),
            start.to_rfc3339()
        ),
        title,
        start: start.to_rfc3339(),
        end: end.to_rfc3339(),
        location,
        kind: "exam".into(),
    }))
}

// Wide overlapping term boundaries select possible exam lists. Exact dates
// from those lists determine whether an exam falls inside the requested range.
fn candidate_terms(start: NaiveDate, end: NaiveDate) -> Vec<(i32, &'static str)> {
    let date = |year, month| NaiveDate::from_ymd_opt(year, month, 1).expect("valid term boundary");
    let mut terms = vec![];
    for year in start.year() - 1..=end.year() {
        for (term, first, last) in [
            ("3", date(year, 8), date(year + 1, 4)),
            ("12", date(year + 1, 1), date(year + 1, 9)),
            ("16", date(year + 1, 5), date(year + 1, 11)),
        ] {
            if first <= end && last > start {
                terms.push((year, term));
            }
        }
    }
    terms
}

fn exam_page_terms(html: &str, field: &str) -> Option<HashSet<String>> {
    use select::{
        document::Document,
        predicate::{Attr, Name},
    };
    let document = Document::from(html);
    let prefixed = format!("cx_{field}");
    let selector = document
        .find(Attr("id", prefixed.as_str()))
        .next()
        .or_else(|| document.find(Attr("id", field)).next())?;
    let values: HashSet<String> = selector
        .find(Name("option"))
        .filter_map(|option| option.attr("value"))
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect();
    (!values.is_empty()).then_some(values)
}

async fn read_exams(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusResult<CampusRead> {
    let session = Session::open(Portal::Academic, cookie).await?;
    let page = fixed_url(EXAMS_PAGE);
    let response = session.get(&page, None).await?;
    if !response.status().is_success() {
        return Err(LOGIN_ERROR);
    }
    let html = response.text().await.map_err(|_| DATA_ERROR)?;
    let years = exam_page_terms(&html, "xnm");
    let terms = exam_page_terms(&html, "xqm");
    let url = fixed_url(EXAMS_QUERY);
    let mut output = CampusRead::default();
    let mut seen = HashSet::new();
    for (year, term) in candidate_terms(start, end) {
        let year_text = year.to_string();
        if years
            .as_ref()
            .is_some_and(|years| !years.contains(&year_text))
            || terms.as_ref().is_some_and(|terms| !terms.contains(term))
        {
            continue;
        }
        let form = [
            ("xnm", year_text.as_str()),
            ("xqm", term),
            ("ksmcdmb_id", ""),
            ("kch", ""),
            ("kc", ""),
            ("ksrq", ""),
            ("kkbm_id", ""),
            ("_search", "false"),
            ("queryModel.showCount", "5000"),
            ("queryModel.currentPage", "1"),
            ("queryModel.sortName", ""),
            ("queryModel.sortOrder", "asc"),
            ("time", "1"),
        ];
        let request = session
            .client
            .post(url.clone())
            .header("Referer", EXAMS_PAGE)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(&form);
        let response: ExamData = match session.json(request, &url).await {
            Ok(response) => response,
            Err(error) => {
                output.error = Some(error.into());
                continue;
            }
        };
        let total = identifier(&response.total_result);
        let page = identifier(&response.current_page);
        if response.success == Some(false)
            || (!page.is_empty() && page != "1")
            || (response.items.is_none() && total != "0")
            || (!total.is_empty()
                && total != response.items.as_ref().map_or(0, Vec::len).to_string())
        {
            output.error = Some(DATA_ERROR.into());
            continue;
        }
        for row in response.items.unwrap_or_default() {
            match exam_event(row, year, term) {
                Ok(Some(event)) => {
                    if let Some(date) = calendar_time(&event.start).map(|time| time.date_naive()) {
                        if start <= date && date <= end && seen.insert(event.key.clone()) {
                            output.events.push(event);
                        }
                    }
                }
                Ok(None) => {}
                Err(error) => output.error = Some(error.into()),
            }
        }
    }
    Ok(output)
}

pub async fn courses(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusRead {
    read_courses(cookie, start, end)
        .await
        .unwrap_or_else(CampusRead::failed)
}

pub async fn exams(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusRead {
    read_exams(cookie, start, end)
        .await
        .unwrap_or_else(CampusRead::failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exam_and_course_dates_in_shanghai_and_selects_cross_term_exams() {
        let row: ExamRow = serde_json::from_value(serde_json::json!({
            "sjbh": 12, "xnm": "2026", "xqm": 3, "kcmc": "算法", "kssj": "2027-01-04（8:30—10:30）",
            "cdxqmc": "闵行", "cdmc": "东上院 101"
        }))
        .unwrap();
        let event = exam_event(row, 2026, "3").unwrap().unwrap();
        assert_eq!(event.start, "2027-01-04T08:30:00+08:00");
        assert_eq!(event.end, "2027-01-04T10:30:00+08:00");
        assert_eq!(event.location, "闵行 东上院 101");
        let day = NaiveDate::from_ymd_opt(2027, 1, 4).unwrap();
        assert_eq!(candidate_terms(day, day), vec![(2026, "3"), (2026, "12")]);
        let course: CalendarRow = serde_json::from_value(serde_json::json!({
            "calendarId": 1, "eventId": "same", "title": "算法", "startTime": "2026-10-10 10:00",
            "endTime": "2026-10-10 11:40", "allDay": false
        }))
        .unwrap();
        assert_eq!(
            course_event(course).unwrap().unwrap().start,
            "2026-10-10T10:00:00+08:00"
        );
    }
}
