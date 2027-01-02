use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, Local};
use futures::{stream, StreamExt};

use super::Client;
use crate::{
    error::Result,
    model::{AnnualCourseStatistic, AnnualReport},
};

fn local_date(value: Option<&str>) -> Option<DateTime<Local>> {
    Some(
        DateTime::parse_from_rfc3339(value?)
            .ok()?
            .with_timezone(&Local),
    )
}

impl Client {
    pub async fn generate_annual_report(&self, token: &str, year: i32) -> Result<AnnualReport> {
        let mut courses = self.list_courses(token).await?;
        let mut available_years = std::collections::BTreeSet::new();
        courses.retain(|course| {
            let Some(start) = local_date(course.term.start_at.as_deref()) else {
                return false;
            };
            available_years.insert(start.year());
            // Canvas sometimes omits the end of a semester. Include the preceding
            // autumn in that case so that January submissions aren't lost.
            let end_year = local_date(course.term.end_at.as_deref())
                .map_or(start.year() + i32::from(start.month() >= 7), |end| {
                    end.year()
                });
            start.year() <= year && year <= end_year
        });
        let mut course_to_statistic = HashMap::new();
        let mut active_days = HashSet::new();
        let mut first_submit_at: Option<String> = None;
        let mut last_submit_at: Option<String> = None;
        let mut requests = stream::iter(courses.into_iter().map(|course| async move {
            self.list_course_assignments(course.id, token)
                .await
                .map(|assignments| (course, assignments))
        }))
        .buffer_unordered(6);
        while let Some(result) = requests.next().await {
            let (course, assignments) = result?;
            let mut submit_time_list = vec![];
            let mut deadline_deltas = vec![];
            let mut assignment_count = 0;
            let mut submitted_count = 0;
            let mut late_count = 0;
            let mut graded_count = 0;
            let mut total_points_possible = 0.0;
            let mut total_score = 0.0;
            for assignment in assignments {
                if assignment
                    .submission_types
                    .iter()
                    .any(|kind| kind == "discussion_topic")
                {
                    continue;
                }
                let submitted = local_date(
                    assignment
                        .submission
                        .as_ref()
                        .and_then(|s| s.submitted_at.as_deref()),
                );
                let due = local_date(assignment.due_at.as_deref());
                let belongs = submitted.as_ref().or(due.as_ref()).map_or_else(
                    || {
                        local_date(course.term.start_at.as_deref())
                            .is_some_and(|s| s.year() == year)
                    },
                    |date| date.year() == year,
                );
                if !belongs {
                    continue;
                }
                assignment_count += 1;
                total_points_possible += assignment.points_possible.unwrap_or_default();
                if let Some(submission) = assignment.submission {
                    if let (Some(submitted_at), Some(sent)) = (submission.submitted_at, submitted) {
                        if let Some(due) = due {
                            deadline_deltas.push((due - sent).num_seconds());
                        }
                        active_days.insert(sent.date_naive());
                        if first_submit_at
                            .as_ref()
                            .is_none_or(|current| submitted_at < *current)
                        {
                            first_submit_at = Some(submitted_at.clone());
                        }
                        if last_submit_at
                            .as_ref()
                            .is_none_or(|current| submitted_at > *current)
                        {
                            last_submit_at = Some(submitted_at.clone());
                        }
                        submit_time_list.push(submitted_at);
                    }
                    submitted_count += 1;
                    if submission.late {
                        late_count += 1;
                    }
                    if let Some(grade) = submission.grade {
                        if let Ok(score) = grade.parse::<f64>() {
                            total_score += score;
                            graded_count += 1;
                        }
                    }
                }
            }
            if assignment_count == 0 {
                continue;
            }
            course_to_statistic.insert(
                course.id,
                AnnualCourseStatistic {
                    course_id: course.id,
                    course_name: course.name,
                    assignment_count,
                    submitted_count,
                    late_count,
                    graded_count,
                    total_points_possible,
                    total_score,
                    submit_time_list,
                    deadline_deltas,
                },
            );
        }
        Ok(AnnualReport {
            year,
            available_years: available_years.into_iter().collect(),
            active_day_count: active_days.len() as i32,
            first_submit_at,
            last_submit_at,
            course_to_statistic,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::Client;
    use crate::model::{Assignment, Course, Submission, Term, WorkflowState};
    use httpmock::prelude::*;

    #[tokio::test]
    async fn generate_annual_report_filters_year_and_aggregates_assignments_concurrently() {
        let server = MockServer::start();
        let courses_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses")
                .header("Authorization", "Bearer test-token");
            then.status(200)
                .header("Link", "</api/v1/courses>; rel=\"last\"")
                .json_body(
                    serde_json::to_value(vec![
                        Course {
                            id: 101,
                            name: "Algorithms".to_owned(),
                            term: Term {
                                id: 1,
                                name: "2025 Spring".to_owned(),
                                start_at: Some("2025-02-20T00:00:00Z".to_owned()),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                        Course {
                            id: 102,
                            name: "Compilers".to_owned(),
                            term: Term {
                                id: 2,
                                name: "2025 Fall".to_owned(),
                                start_at: Some("2025-09-01T00:00:00Z".to_owned()),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                        Course {
                            id: 103,
                            name: "Previous Year".to_owned(),
                            term: Term {
                                id: 3,
                                name: "2024 Fall".to_owned(),
                                start_at: Some("2024-09-01T00:00:00Z".to_owned()),
                                end_at: Some("2024-12-22T00:00:00Z".to_owned()),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                        Course {
                            id: 104,
                            name: "Undated".to_owned(),
                            term: Term {
                                id: 4,
                                name: "No Term".to_owned(),
                                start_at: None,
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                    ])
                    .unwrap(),
                );
        });
        let course_101_mock = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/101/assignments");
            then.status(200)
                .header("Link", "</api/v1/courses/101/assignments>; rel=\"last\"")
                .json_body(
                    serde_json::to_value(vec![
                        Assignment {
                            id: 1,
                            course_id: 101,
                            name: "HW1".to_owned(),
                            points_possible: Some(100.0),
                            submission: Some(Submission {
                                id: 11,
                                assignment_id: 1,
                                user_id: 1,
                                submitted_at: Some("2025-03-01T10:00:00Z".to_owned()),
                                grade: Some("95".to_owned()),
                                late: false,
                                workflow_state: WorkflowState::Graded,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                        Assignment {
                            id: 4,
                            course_id: 101,
                            submission: Some(Submission {
                                submitted_at: Some("2026-01-05T12:00:00Z".to_owned()),
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                        Assignment {
                            id: 2,
                            course_id: 101,
                            name: "HW2".to_owned(),
                            points_possible: Some(50.0),
                            submission: Some(Submission {
                                id: 12,
                                assignment_id: 2,
                                user_id: 1,
                                submitted_at: Some("2025-03-01T12:00:00Z".to_owned()),
                                grade: Some("40".to_owned()),
                                late: true,
                                workflow_state: WorkflowState::Graded,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                    ])
                    .unwrap(),
                );
        });
        let course_102_mock = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/102/assignments");
            then.status(200)
                .header("Link", "</api/v1/courses/102/assignments>; rel=\"last\"")
                .json_body(
                    serde_json::to_value(vec![Assignment {
                        id: 3,
                        course_id: 102,
                        name: "Lab1".to_owned(),
                        points_possible: Some(20.0),
                        submission: Some(Submission {
                            id: 13,
                            assignment_id: 3,
                            user_id: 1,
                            submitted_at: Some("2025-10-15T12:00:00Z".to_owned()),
                            grade: Some("18.5".to_owned()),
                            late: false,
                            workflow_state: WorkflowState::Graded,
                            ..Default::default()
                        }),
                        ..Default::default()
                    }])
                    .unwrap(),
                );
        });
        let old_course_mock = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/103/assignments");
            then.status(200)
                .header("Link", "</api/v1/courses/103/assignments>; rel=\"last\"")
                .json_body(serde_json::json!([]));
        });

        let client = Client::new_without_proxy(server.base_url().as_str(), "", "", "", None);
        let report = client
            .generate_annual_report("test-token", 2025)
            .await
            .unwrap();

        courses_mock.assert_hits(1);
        course_101_mock.assert_hits(1);
        course_102_mock.assert_hits(1);
        old_course_mock.assert_hits(0);

        assert_eq!(report.year, 2025);
        assert_eq!(report.active_day_count, 2);
        assert_eq!(
            report.first_submit_at.as_deref(),
            Some("2025-03-01T10:00:00Z")
        );
        assert_eq!(
            report.last_submit_at.as_deref(),
            Some("2025-10-15T12:00:00Z")
        );
        assert_eq!(report.course_to_statistic.len(), 2);

        let alg = &report.course_to_statistic[&101];
        assert_eq!(alg.assignment_count, 2);
        assert_eq!(alg.submitted_count, 2);
        assert_eq!(alg.late_count, 1);
        assert_eq!(alg.graded_count, 2);
        assert_eq!(alg.total_points_possible, 150.0);
        assert_eq!(alg.total_score, 135.0);

        let comp = &report.course_to_statistic[&102];
        assert_eq!(comp.assignment_count, 1);
        assert_eq!(comp.submitted_count, 1);
        assert_eq!(comp.late_count, 0);
        assert_eq!(comp.graded_count, 1);
        assert_eq!(comp.total_points_possible, 20.0);
        assert_eq!(comp.total_score, 18.5);
    }
}
