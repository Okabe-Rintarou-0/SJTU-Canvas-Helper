import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useAccountTransitioning } from "./account_transition";
import type { AgentReferenceScope, VideoReferenceTarget } from "./agent_references";
import type { Assignment, CanvasVideo, File } from "./model";

function useReferenceResource<T>(load: (() => Promise<T>) | undefined) {
  const changing = useAccountTransitioning();
  const [state, setState] = useState<{ load: typeof load; data?: T; error?: string; elapsedMs?: number }>();
  useEffect(() => {
    setState(undefined);
    if (!load || changing) return;
    let active = true;
    const started = performance.now();
    void load().then(
      (data) => { if (active) setState({ load, data, elapsedMs: performance.now() - started }); },
      (error) => { if (active) setState({ load, error: String(error) }); },
    );
    return () => { active = false; };
  }, [load, changing]);
  return state && !changing && state.load === load ? state : undefined;
}

export function useReferencedFile(fileId?: number, courseId?: number, moduleItem = false) {
  return useReferenceResource(useMemo(() => fileId
    ? async () => {
      const file = await invoke<File>("get_agent_reference_file", { fileId, courseId: courseId ?? null, ...(moduleItem && { moduleItem }) });
      return moduleItem ? { ...file, external_type: "File" as const } : file;
    }
    : undefined, [fileId, courseId, moduleItem]));
}

export function useReferencedAssignment(courseId: number, assignmentId: number) {
  return useReferenceResource(useMemo(() => async () => {
    const assignments = await invoke<Assignment[]>("list_course_assignments", { courseId });
    const assignment = assignments.find(({ id }) => id === assignmentId);
    if (!assignment) throw new Error("课程中找不到此作业。");
    return assignment;
  }, [courseId, assignmentId]));
}

function loadReferencedVideo({ scope, recordingKey }: VideoReferenceTarget) {
  return invoke<CanvasVideo>("get_agent_reference_video", { scope, recordingKey });
}

export function useReferencedVideo(source?: AgentReferenceScope["source"], courseId?: number, recordingKey?: string) {
  return useReferenceResource(useMemo(() => source && courseId && recordingKey
    ? () => loadReferencedVideo({ scope: { source, id: courseId }, recordingKey })
    : undefined, [source, courseId, recordingKey]));
}

export function useReferencedLesson(recordings?: VideoReferenceTarget[]) {
  return useReferenceResource(useMemo(() => recordings?.length ? async () => {
    const results = await Promise.allSettled(recordings.map(loadReferencedVideo));
    const videos = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    if (!videos.length) throw new Error("当前课程中没有可打开的小节。");
    return { videos, unavailable: recordings.length - videos.length };
  } : undefined, [recordings]));
}
