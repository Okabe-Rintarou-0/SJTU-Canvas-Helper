import { coursePriority, courseTitle, translateCourseTermSeasons } from "./course_terms";
import { useWorkspace } from "./workspace_preferences";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useAccountTransitioning } from "./account_transition";
import { useCourses } from "./hooks";
import type { Course } from "./model";
import { compareVideoCourses, mergeVideoCourses } from "./video_courses";

export type AgentCourseOption = { id: number; label: string; name: string; searchText: string; term?: string; teachingClassId?: number };

export function useAgentCourses(includeVideo = false) {
  const { role } = useWorkspace();
  const { data: canvas, isLoading } = useCourses();
  const [video, setVideo] = useState<{ courses: Course[] } | { error: string }>();
  const [videoRequest, setVideoRequest] = useState(0);
  const changingAccount = useAccountTransitioning();
  useEffect(() => {
    if (changingAccount) {
      setVideo(undefined);
      return;
    }
    if (!includeVideo) return;
    let active = true;
    void invoke<Course[]>("list_video_space_courses").then(
      (courses) => { if (active) setVideo({ courses }); },
      (error) => { if (active) setVideo({ error: String(error) }); },
    );
    return () => { active = false; };
  }, [changingAccount, includeVideo, videoRequest]);

  const options = useMemo<AgentCourseOption[]>(() => {
    const teachingClasses = new Map<number, number>();
    if (video && "courses" in video && video.courses.length) {
      for (const { canvasId, teachingClassId } of mergeVideoCourses(canvas, video.courses)) {
        if (canvasId !== undefined && teachingClassId !== undefined) teachingClasses.set(canvasId, teachingClassId);
      }
    }
    return [...canvas].sort((a, b) => coursePriority(a, role === "teaching") - coursePriority(b, role === "teaching") || compareVideoCourses(a, b)).map((course) => ({
      id: course.id, name: courseTitle(course.name), term: translateCourseTermSeasons(course.term?.name ?? ""), teachingClassId: teachingClasses.get(course.id),
      searchText: [course.name, course.course_code, course.term?.name, translateCourseTermSeasons(course.term?.name ?? "")].join(" ").toLowerCase(),
      label: [courseTitle(course.name), translateCourseTermSeasons(course.term?.name ?? "")].filter(Boolean).join(" · "),
    }));
  }, [canvas, video, role]);
  return {
    options, canvas, loadingCanvas: isLoading, loadingVideo: includeVideo && !video,
    videoError: video && "error" in video ? video.error : undefined,
    reloadVideo: () => { setVideo(undefined); setVideoRequest((value) => value + 1); },
  };
}
