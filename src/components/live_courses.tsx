import { useContext, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@mui/material";
import { Radio } from "lucide-react";
import { Link } from "react-router-dom";
import type { CanvasLiveList, Course } from "../lib/model";
import { courseTitle, currentTerm } from "../lib/course_terms";
import { mergeVideoCourses, shouldShowLivePanel, type VideoCourseOption } from "../lib/video_courses";
import { liveRequest, liveSessionStatus } from "../lib/video_live";
import { WorkspaceActivity } from "../lib/workspace_activity";

type Schedule = { course: VideoCourseOption; data: CanvasLiveList; offset: number };

export function useLiveCourses(courses: Course[], now: number) {
  const active = useContext(WorkspaceActivity);
  const [loading, setLoading] = useState(false);
  const [schedule, setSchedule] = useState<Schedule[]>([]);
  useEffect(() => {
    setSchedule([]);
    setLoading(false);
    if (!active || !courses.length) return;
    let cancelled = false;
    let running = false;
    let initial = true;
    const load = async () => {
      if (running || document.hidden) return;
      running = true;
      if (initial) setLoading(true);
      try {
        const space = await liveRequest(invoke<Course[]>("list_video_space_courses")).catch(() => []);
        if (cancelled) return;
        const options = mergeVideoCourses(courses, space);
        const queue = options.filter(c => currentTerm(c.term) && shouldShowLivePanel(c, options));
        const result: Schedule[] = [];
        const worker = async () => {
          while (!cancelled && !document.hidden) {
            const course = queue.shift();
            if (!course) return;
            try {
              const data = await liveRequest(invoke<CanvasLiveList>("get_video_live_sessions", {
                canvasCourseId: course.canvasId, teachingClassId: course.teachingClassId,
              }));
              if (data?.sessions?.length) {
                result.push({ course, data, offset: data.serverTime - Date.now() });
                if (initial && !cancelled) setSchedule([...result]);
              }
            } catch { /* Some courses do not provide a live feed. */ }
          }
        };
        await Promise.all([worker(), worker()]);
        if (!cancelled && !document.hidden) {
          setSchedule(result);
          initial = false;
        }
      } finally {
        running = false;
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 300_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [courses, active]);

  const live = schedule.filter(({ data, offset }) =>
    data.sessions.some(s => liveSessionStatus(s, now + offset) === "live")).map(({ course }) => course);
  return { live, loading };
}

export function LiveCourseLink({ course }: { course: VideoCourseOption }) {
  const param = course.canvasId ? "courseId=" + course.canvasId : "teachingClassId=" + course.teachingClassId;
  const title = courseTitle(course.name);
  return <Button component={Link} to={"/video?live=1&" + param} aria-label={"直播中 · " + title}
    title={"观看直播 · " + title} color="error" size="small" startIcon={<Radio size={14}/>}
    sx={{ minWidth: 0, p: 0, fontSize: "0.75rem", flexShrink: 0, "& .MuiButton-startIcon": { ml: 0, mr: .5 } }}>
    直播中
  </Button>;
}
