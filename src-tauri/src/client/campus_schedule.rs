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

#[cfg(test)]
type TestTransport = Box<dyn Fn(reqwest::Request) -> CampusResult<Response> + Send + Sync>;

// Each portal has its own transient host-only cookie jar. The user's jAccount
// cookie is attached to the exact login endpoint once, never to Canvas or a
// resource endpoint, and never through the normal diagnostic request logger.
struct Session {
    client: Client,
    portal: Portal,
    auth: Jar,
    site: Jar,
    #[cfg(test)]
    transport: Option<TestTransport>,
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
            #[cfg(test)]
            transport: None,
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
        let response = self.execute(request).await?;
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

    async fn execute(&self, request: reqwest::RequestBuilder) -> CampusResult<Response> {
        #[cfg(test)]
        if let Some(transport) = &self.transport {
            return transport(request.build().map_err(|_| NETWORK_ERROR)?);
        }
        request.send().await.map_err(|_| NETWORK_ERROR)
    }

    async fn get(&self, url: &Url, root: Option<&str>) -> CampusResult<Response> {
        self.send(self.client.get(url.clone()), url, root).await
    }

    async fn open(&self, raw: &str) -> CampusResult<()> {
        let portal = self.portal;
        let root = raw.trim();
        if root.is_empty()
            || root.len() > 8192
            || root
                .bytes()
                .any(|b| !b.is_ascii_graphic() || b";,\\\"".contains(&b))
        {
            return Err(LOGIN_ERROR);
        }
        let start = fixed_url(portal.login());
        let authorize = redirect_to(&self.get(&start, None).await?)?;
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
        let login = redirect_to(&self.get(&authorize, None).await?)?;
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
        let mut callback = redirect_to(&self.get(&login, Some(root)).await?)?;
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
            callback = redirect_to(&self.get(&callback, None).await?)?;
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
        let response = self.get(&callback, None).await?;
        if response.status().is_redirection() {
            let target = redirect_to(&response)?;
            if target.host_str() != Some(portal.host()) || target.query().is_some() {
                return Err(FLOW_ERROR);
            }
        } else if !response.status().is_success() {
            return Err(LOGIN_ERROR);
        }
        Ok(())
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

async fn read_courses(
    session: &Session,
    start: NaiveDate,
    end: NaiveDate,
) -> CampusResult<CampusRead> {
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

async fn read_exams(
    session: &Session,
    start: NaiveDate,
    end: NaiveDate,
) -> CampusResult<CampusRead> {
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

async fn read_schedule(
    session: &Session,
    cookie: &str,
    start: NaiveDate,
    end: NaiveDate,
) -> CampusResult<CampusRead> {
    session.open(cookie).await?;
    match session.portal {
        Portal::Calendar => read_courses(session, start, end).await,
        Portal::Academic => read_exams(session, start, end).await,
    }
}

async fn read_portal(portal: Portal, cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusRead {
    let result = match Session::new(portal) {
        Ok(session) => read_schedule(&session, cookie, start, end).await,
        Err(error) => Err(error),
    };
    result.unwrap_or_else(CampusRead::failed)
}

pub async fn courses(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusRead {
    read_portal(Portal::Calendar, cookie, start, end).await
}

pub async fn exams(cookie: &str, start: NaiveDate, end: NaiveDate) -> CampusRead {
    read_portal(Portal::Academic, cookie, start, end).await
}

#[cfg(test)]
mod tests {
    use super::*;

    use reqwest::{Method, ResponseBuilderExt};
    use serde_json::json;
    use std::{
        collections::VecDeque,
        sync::{Arc, Mutex},
    };

    const ROOT: &str = "synthetic-root";
    const CALENDAR_LIST: &str = "https://calendar.sjtu.edu.cn/api/calendar/list";
    const EVENT_LIST: &str = "https://calendar.sjtu.edu.cn/api/event/list";
    const LOGIN_QUERY: &str =
        "https://jaccount.sjtu.edu.cn/jaccount/jalogin?sid=jaoauth220160718&returl=return&se=seed";

    struct Step {
        method: Method,
        url: Url,
        cookies: Vec<&'static str>,
        status: u16,
        headers: Vec<(&'static str, String)>,
        body: String,
        term: Option<(i32, &'static str)>,
    }

    impl Step {
        fn get(url: impl AsRef<str>, cookies: &[&'static str]) -> Self {
            Self {
                method: Method::GET,
                url: fixed_url(url.as_ref()),
                cookies: cookies.to_vec(),
                status: 200,
                headers: vec![],
                body: String::new(),
                term: None,
            }
        }

        fn redirect(mut self, target: impl Into<String>) -> Self {
            self.status = 302;
            self.headers.push(("Location", target.into()));
            self
        }

        fn with_cookie(mut self, cookie: &str) -> Self {
            self.headers.push(("Set-Cookie", cookie.into()));
            self
        }

        fn with_status(mut self, status: u16) -> Self {
            self.status = status;
            self
        }

        fn json(mut self, data: Value) -> Self {
            self.body = data.to_string();
            self
        }

        fn exam(year: i32, term: &'static str, data: Value) -> Self {
            let mut step = Self::get(EXAMS_QUERY, &["service=academic"]).json(data);
            step.method = Method::POST;
            step.term = Some((year, term));
            step
        }

        fn respond(self, request: reqwest::Request) -> CampusResult<Response> {
            assert_eq!(request.method(), &self.method);
            assert_eq!(request.url(), &self.url);
            let mut actual: Vec<_> = request
                .headers()
                .get(COOKIE)
                .map(|header| header.to_str().unwrap().split("; ").collect())
                .unwrap_or_default();
            actual.sort_unstable();
            let mut expected = self.cookies;
            expected.sort_unstable();
            assert_eq!(actual, expected, "cookies sent to {}", request.url());
            if let Some((year, term)) = self.term {
                assert_eq!(request.headers()["Referer"], EXAMS_PAGE);
                assert_eq!(request.headers()["X-Requested-With"], "XMLHttpRequest");
                let form = request.body().unwrap().as_bytes().unwrap();
                let url = fixed_url(&format!(
                    "https://example.test/?{}",
                    std::str::from_utf8(form).unwrap()
                ));
                let fields: HashMap<_, _> = url.query_pairs().into_owned().collect();
                assert_eq!(fields["xnm"], year.to_string());
                assert_eq!(fields["xqm"], term);
                assert_eq!(fields["queryModel.currentPage"], "1");
                assert_eq!(fields["queryModel.showCount"], "5000");
            }
            let mut response = http::Response::builder().status(self.status).url(self.url);
            for (name, value) in self.headers {
                response = response.header(name, value);
            }
            Ok(response.body(self.body).unwrap().into())
        }
    }

    fn authorize_url(portal: Portal) -> Url {
        let mut url = fixed_url(AUTHORIZE);
        let (callback, scope) = match portal {
            Portal::Calendar => (CALENDAR_LOGIN, "openid basic essential"),
            Portal::Academic => ("http://i.sjtu.edu.cn/jaccountlogin", "essential"),
        };
        url.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", portal.client_id())
            .append_pair("scope", scope)
            .append_pair("redirect_uri", callback);
        if matches!(portal, Portal::Calendar) {
            url.query_pairs_mut().append_pair("state", "expected");
        }
        url
    }

    fn login_steps(portal: Portal) -> Vec<Step> {
        let authorize = authorize_url(portal);
        let ticket = format!("{AUTHORIZE}?context=context&jatkt=ticket&state=expected");
        let (callback, callback_redirect, service) = match portal {
            Portal::Calendar => (
                format!("{CALENDAR_LOGIN}?code=code&state=expected"),
                "/ui/calendar",
                "service=calendar",
            ),
            Portal::Academic => (
                "http://i.sjtu.edu.cn/jaccountlogin?code=code&state=expected".into(),
                "/xtgl/index_initMenu.html",
                "service=academic",
            ),
        };
        let callback_url = callback.replace("http://", "https://");
        vec![
            Step::get(portal.login(), &[])
                .redirect(authorize.to_string())
                .with_cookie("portal=init; Path=/; Secure"),
            Step::get(authorize.as_str(), &[])
                .redirect(LOGIN_QUERY)
                .with_cookie("auth=init; Domain=.jaccount.sjtu.edu.cn; Path=/; Secure")
                .with_cookie("foreign=bad; Domain=.sjtu.edu.cn; Path=/")
                .with_cookie("JAAuthCookie=ignored; Path=/")
                .with_cookie("JATrustCookie=ignored; Path=/"),
            Step::get(LOGIN_QUERY, &["auth=init", "JAAuthCookie=synthetic-root"])
                .redirect(ticket.clone())
                .with_cookie("auth=ticket; Path=/; Secure"),
            Step::get(&ticket, &["auth=ticket"]).redirect(callback),
            Step::get(callback_url, &["portal=init"])
                .redirect(callback_redirect)
                .with_cookie(&format!(
                    "{service}; Domain={}; Path=/; Secure",
                    portal.host()
                ))
                .with_cookie("portal=removed; Max-Age=0; Path=/"),
        ]
    }

    fn date(raw: &str) -> NaiveDate {
        NaiveDate::parse_from_str(raw, "%Y-%m-%d").unwrap()
    }

    async fn run_steps(
        portal: Portal,
        steps: Vec<Step>,
        start: &str,
        end: &str,
    ) -> CampusResult<CampusRead> {
        let steps = Arc::new(Mutex::new(VecDeque::from(steps)));
        let mut session = Session::new(portal).unwrap();
        let pending = steps.clone();
        session.transport = Some(Box::new(move |request| {
            let step = pending
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected campus request");
            step.respond(request)
        }));
        let result = read_schedule(&session, ROOT, date(start), date(end)).await;
        assert!(
            steps.lock().unwrap().is_empty(),
            "not all expected requests were sent"
        );
        result
    }

    fn calendar_list() -> Step {
        Step::get(CALENDAR_LIST, &["service=calendar"]).json(json!({"success":true,"data":{
            "my":[{"id":1,"name":"课程表"},{"id":2,"name":"个人日程"}],
            "share":[{"id":"3","name":"Shared Courses"}]
        }}))
    }

    fn events_step(start: &str, end: &str) -> Step {
        let mut url = fixed_url(EVENT_LIST);
        url.query_pairs_mut()
            .append_pair("startDate", &format!("{start} 00:00"))
            .append_pair("endDate", &format!("{end} 23:59"))
            .append_pair("weekly", "false")
            .append_pair("ids", "");
        Step::get(url.as_str(), &["service=calendar"])
    }

    #[tokio::test]
    async fn calendar_login_and_chunked_courses_preserve_partial_results() {
        let course = json!({
            "calendarId": 1,"eventId":"a","title":" ","titleEn":"Example Course",
            "startTime":"2026-10-10T02:00:00Z","endTime":"2026-10-10T03:40:00Z",
            "locationEn":"Room 101"
        });
        let shared = json!({
            "calendarId": "3","eventId":42,"title":"课程 B",
            "startTime":"2026-11-02T10:00","endTime":"2026-11-02 11:40:00"
        });
        let mut steps = login_steps(Portal::Calendar);
        steps.push(calendar_list());
        steps.push(events_step("2026-10-01", "2026-10-31").json(json!({
            "success": true,"data":{"events":[course.clone(),course,
              {"calendarId":2,"title":"个人"},
              {"calendarId":1,"allDay":true},
              {"calendarId":1,"title":"缺少时间"},
              {"calendarId":1,"startTime":"2026-10-10 12:00","endTime":"2026-10-10 11:00","title":"无效"}
            ]}
        })));
        steps.push(events_step("2026-11-01", "2026-11-05").json(json!({
            "success":true,"data":{"events":[shared]}
        })));
        let result = run_steps(Portal::Calendar, steps, "2026-10-01", "2026-11-05")
            .await
            .unwrap();
        assert_eq!(result.events.len(), 2);
        assert_eq!(result.events[0].title, "Example Course");
        assert_eq!(result.events[0].location, "Room 101");
        assert_eq!(result.events[0].start, "2026-10-10T10:00:00+08:00");
        assert_eq!(result.events[1].title, "课程 B");
        assert_eq!(result.error.as_deref(), Some(DATA_ERROR));
    }

    #[tokio::test]
    async fn calendar_requests_handle_empty_calendars_and_failed_later_chunks() {
        let mut steps = login_steps(Portal::Calendar);
        steps.push(Step::get(CALENDAR_LIST, &["service=calendar"]).json(json!({
            "success":true,"data":{"my":[{"id":1,"name":"个人日程"}]}
        })));
        let result = run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01")
            .await
            .unwrap();
        assert!(result.events.is_empty() && result.error.is_none());

        let mut steps = login_steps(Portal::Calendar);
        steps.push(calendar_list());
        steps.push(
            events_step("2026-10-01", "2026-10-31").json(json!({"success":true,"data":{
            "events":[{"calendarId":1,"eventId":1,"title":"课程","startTime":"2026-10-10 08:00",
                        "endTime":"2026-10-10 09:40"}]}})),
        );
        steps.push(events_step("2026-11-01", "2026-11-05").with_status(401));
        let result = run_steps(Portal::Calendar, steps, "2026-10-01", "2026-11-05")
            .await
            .unwrap();
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.error.as_deref(), Some(LOGIN_ERROR));

        let mut steps = login_steps(Portal::Calendar);
        steps.push(Step::get(CALENDAR_LIST, &["service=calendar"]).json(json!({
            "success":true,"data":{"my":[{"id":null,"name":"课程"}]}
        })));
        assert!(matches!(
            run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01").await,
            Err(DATA_ERROR)
        ));
    }

    fn exam_page(html: &str) -> Step {
        let mut step = Step::get(EXAMS_PAGE, &["service=academic"]);
        step.body = html.into();
        step
    }

    #[tokio::test]
    async fn academic_login_queries_overlapping_terms_and_validates_exam_rows() {
        let exam = json!({"xnm":2026,"xqm":"3","kcmc":"课程 A","kch":"FAKE-101","sjbh":"sample",
            "kssj":"2027-01-04(8:30-10:30)","xqmc":"闵行","cdmc":"教学楼 101"});
        let mut steps = login_steps(Portal::Academic);
        steps.push(exam_page(r#"<select id="cx_xnm"><option value="2026">2026</option></select>
            <select id="xqm"><option value="3">秋季</option><option value="12">春季</option></select>"#));
        steps.push(Step::exam(
            2026,
            "3",
            json!({
                "currentPage":1,"totalResult":"6","items":[exam.clone(),exam,
                 {"kcmc":"未安排","kssj":"待定"},
                 {"kcmc":"范围外","kssj":"2027-02-04(9:00-10:00)"},
                 {"kcmc":"学期错误","xqm":12,"kssj":"2027-01-04(9:00-10:00)"},
                 {"kcmc":"日期错误","kssj":"unknown"}]
            }),
        ));
        steps.push(Step::exam(
            2026,
            "12",
            json!({
                "currentPage":"1","totalResult":1,"items":[]
            }),
        ));
        let result = run_steps(Portal::Academic, steps, "2027-01-01", "2027-01-07")
            .await
            .unwrap();
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.events[0].title, "课程 A");
        assert_eq!(result.events[0].location, "闵行 教学楼 101");
        assert_eq!(result.error.as_deref(), Some(DATA_ERROR));
    }

    #[tokio::test]
    async fn exam_queries_honor_offered_terms_and_continue_after_a_failed_term() {
        let mut steps = login_steps(Portal::Academic);
        steps.push(exam_page(
            r#"<select id="xqm"><option value="12">春季</option></select>"#,
        ));
        steps.push(Step::exam(2026, "12", json!({"totalResult":0})));
        let result = run_steps(Portal::Academic, steps, "2027-01-01", "2027-01-07")
            .await
            .unwrap();
        assert!(result.error.is_none() && result.events.is_empty());

        let mut steps = login_steps(Portal::Academic);
        steps.push(exam_page(""));
        steps.push(Step::exam(2026, "3", json!({})).with_status(500));
        steps.push(Step::exam(
            2026,
            "12",
            json!({
                "items":[{"kcmc":"课程 B","kssj":"2027-01-05(14:00-16:00)"}]
            }),
        ));
        let result = run_steps(Portal::Academic, steps, "2027-01-01", "2027-01-07")
            .await
            .unwrap();
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.error.as_deref(), Some(NETWORK_ERROR));
    }

    #[tokio::test]
    async fn login_rejects_untrusted_redirects_and_forged_oauth_parameters() {
        for target in [
            "https://example.test/jaccount/jalogin",
            "https://jaccount.sjtu.edu.cn:8443/oauth2/authorize",
            "https://user@jaccount.sjtu.edu.cn/oauth2/authorize",
            "https://jaccount.sjtu.edu.cn/oauth2/authorize?state=a&state=b",
            "https://jaccount.sjtu.edu.cn/oauth2/authorize?response_type=code",
        ] {
            let steps = vec![Step::get(CALENDAR_LOGIN, &[]).redirect(target)];
            assert!(matches!(
                run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01").await,
                Err(FLOW_ERROR)
            ));
        }

        let mut authorize = authorize_url(Portal::Calendar);
        authorize
            .query_pairs_mut()
            .append_pair("client_id", "other");
        let steps = vec![Step::get(CALENDAR_LOGIN, &[]).redirect(authorize.to_string())];
        assert!(matches!(
            run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01").await,
            Err(FLOW_ERROR)
        ));

        let mut steps = login_steps(Portal::Calendar);
        steps.truncate(3);
        steps[2].headers[0].1 = format!("{CALENDAR_LOGIN}?code=code&state=forged");
        assert!(matches!(
            run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01").await,
            Err(FLOW_ERROR)
        ));

        let mut steps = login_steps(Portal::Calendar);
        steps[4].headers[0].1 = "https://example.test/".into();
        assert!(matches!(
            run_steps(Portal::Calendar, steps, "2026-10-01", "2026-10-01").await,
            Err(FLOW_ERROR)
        ));

        let day = date("2026-10-01");
        assert_eq!(
            courses("", day, day).await.error.as_deref(),
            Some(LOGIN_ERROR)
        );
        assert_eq!(
            exams("bad;cookie", day, day).await.error.as_deref(),
            Some(LOGIN_ERROR)
        );

        let session = Session::new(Portal::Calendar).unwrap();
        assert!(matches!(
            session.get(&fixed_url(CALENDAR_LIST), Some(ROOT)).await,
            Err(FLOW_ERROR)
        ));
        assert!(matches!(
            session.get(&fixed_url("https://example.test/"), None).await,
            Err(FLOW_ERROR)
        ));
    }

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
