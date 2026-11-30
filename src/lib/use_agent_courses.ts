import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useAccountTransitioning } from "./account_transition";
import type { AgentReferenceScope } from "./agent_references";
import { useCourses } from "./hooks";
import type { Course } from "./model";
import { compareVideoCourses } from "./video_courses";

export type AgentCourseOption = AgentReferenceScope & { label: string; name: string; term?: string };

export function useAgentCourses(includeVideo = false) {
  const { data: canvas, isLoading } = useCourses();
  const [video, setVideo] = useState<Course[]>();
  const changingAccount = useAccountTransitioning();
  useEffect(() => {
    if (changingAccount) {
      setVideo(undefined);
      return;
    }
    if (!includeVideo) return;
    let active = true;
    void invoke<Course[]>("list_video_space_courses").then(
      (courses) => { if (active) setVideo(courses); },
      () => { if (active) setVideo([]); },
    );
    return () => { active = false; };
  }, [changingAccount, includeVideo]);

  const options = useMemo<AgentCourseOption[]>(() => [
    ...canvas.map((course) => ({ source: "canvas" as const, course })),
    ...(video ?? []).map((course) => ({ source: "videoSpace" as const, course })),
  ].sort((a, b) => compareVideoCourses(a.course, b.course)).map(({ source, course }) => ({
    source, id: course.id, name: course.name, term: course.term?.name,
    label: [course.name, course.term?.name, source === "videoSpace" && "视频空间"].filter(Boolean).join(" · "),
  })), [canvas, video]);
  return { options, loadingCanvas: isLoading };
}
