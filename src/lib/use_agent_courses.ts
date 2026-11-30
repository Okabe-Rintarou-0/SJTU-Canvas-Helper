import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useAccountTransitioning } from "./account_transition";
import { useCourses } from "./hooks";
import type { Course } from "./model";
import { compareVideoCourses, mergeVideoCourses } from "./video_courses";

export type AgentCourseOption = { id: number; label: string; name: string; term?: string; teachingClassId?: number };

export function useAgentCourses(includeVideo = false) {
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
    return [...canvas].sort(compareVideoCourses).map((course) => ({
      id: course.id, name: course.name, term: course.term?.name, teachingClassId: teachingClasses.get(course.id),
      label: [course.name, course.term?.name].filter(Boolean).join(" · "),
    }));
  }, [canvas, video]);
  return {
    options, loadingCanvas: isLoading, loadingVideo: includeVideo && !video,
    videoError: video && "error" in video ? video.error : undefined,
    reloadVideo: () => { setVideo(undefined); setVideoRequest((value) => value + 1); },
  };
}
