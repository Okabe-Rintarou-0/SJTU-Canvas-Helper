import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { REFERENCE_KINDS, type AgentReference, type AgentReferenceKind, type CanvasResourceReference } from "../lib/agent_references";
import { useAgentCourses } from "../lib/use_agent_courses";
import { loadVideoCourse, mergeVideoCourses, standardVideoTerm } from "../lib/video_courses";
import { groupSessionsByDate, groupVideoSessions, recordingKey, recordingTime } from "../lib/video_library";
import { loadAcademicCalendar } from "../lib/academic_calendar";
import { videoDateHeading, videoTermYear, videoWeekResolver } from "../lib/video_weeks";
import { readVideoTopics, recordingTopic } from "../lib/video_topics";
import { withTimeout } from "../lib/use_video_track_availability";
import type { CanvasVideo, Course } from "../lib/model";
import { ReferenceChoices, type Choice, type PickerProps } from "./agent_conversation_picker";

const kinds: AgentReferenceKind[] = ["file", "video", "assignment", "discussion", "syllabus"];
type Item = { ref: CanvasResourceReference; label: string; hint?: string };
type Result = { items: Item[]; error?: string };

async function recordings(courses: Course[], id: number, account?: string): Promise<Result> {
  const topics = account ? readVideoTopics(account).catch(() => ({})) : {};
  let error: string | undefined;
  const space = await withTimeout(invoke<Course[]>("list_video_space_courses")).catch(() => {
    error = "视频空间暂不可用"; return [];
  });
  const course = mergeVideoCourses(courses, space).find(option => option.canvasId === id);
  if (!course) throw new Error("课程不可用");
  const term = course.term.name;
  const year = standardVideoTerm(term)?.startYear;
  const calendar = year && loadAcademicCalendar(year).catch(() => undefined);
  const load = (method: string, args: Record<string, unknown>) => withTimeout(invoke<CanvasVideo[]>(method, args));
  const videos = await loadVideoCourse(course,
    courseId => load("get_canvas_videos", { courseId }),
    teachingClassId => load("get_video_space_videos", { teachingClassId }),
    courseId => load("get_legacy_videos", { courseId, courseName: course.name, termName: term, teacherNames: course.teachers.map(t => t.display_name) }));
  const resolve = videoWeekResolver(videos, term, await calendar || undefined);
  const values = await topics;
  const days = groupSessionsByDate(groupVideoSessions(videos).map(session => ({ session })));
  const items: Item[] = [];
  for (const day of days) {
    const sections = day.items.flatMap(item => item.session.videos).sort((a,b) => (recordingTime(a.courseBeginTime) ?? 0) - (recordingTime(b.courseBeginTime) ?? 0));
    const { heading, date } = videoDateHeading(day.title, sections, resolve, videoTermYear(term));
    sections.forEach((video, index) => {
      const source = video.source === "videoSpace" ? "videoSpace" : "canvas";
      const scopeId = source === "videoSpace" ? course.teachingClassId : id;
      if (scopeId == null) return;
      const key = recordingKey(video);
      const time = video.courseBeginTime.match(/\d{1,2}:\d{2}/)?.[0];
      const label = [heading, `第${index + 1}节`, recordingTopic(video, values)].filter(Boolean).join(" · ");
      items.push({ label, hint: [date, time].filter(Boolean).join(" "),
        ref: { id: "ui-video-" + key, kind: "video", label, recordingKey: key, scope: { source, id: scopeId },
          ...(source === "videoSpace" && { canvasCourseId: id }) } });
    });
  }
  return { items, error };
}

async function resources(canvas: Course[], id: number, kind: AgentReferenceKind, account?: string): Promise<Result> {
  if (kind === "video") return recordings(canvas, id, account);
  const refs = await withTimeout(invoke<CanvasResourceReference[]>("list_agent_references", {
    scope: { source: "canvas", id }, kind,
  }));
  if (kind === "file") refs.sort((a,b) => a.label.localeCompare(b.label, "zh-CN", { numeric: true }));
  return { items: refs.map(ref => ({ ref, label: kind === "syllabus" ? "教学大纲" : ref.label })) };
}

export default function AgentReferencePicker({ anchor, initialQuery, courseId, account, onSelect, onClose, onBack, conversations }: PickerProps & {
  account?: string; onSelect: (references: AgentReference[]) => void; conversations: (query: string) => void;
}) {
  const { options, canvas, loadingCanvas } = useAgentCourses();
  const [course, setCourse] = useState<number>();
  const [kind, setKind] = useState<AgentReferenceKind>();
  const [query, setQuery] = useState(initialQuery);
  const [cursor, setCursor] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Result>();
  const cache = useRef(new Map<string, Promise<Result>>());
  const selected = options.find(item => item.id === course);
  const key = JSON.stringify([account, course, kind]);

  useEffect(() => {
    if (!kind || course == null) return;
    let active = true;
    let request = cache.current.get(key);
    if (!request) {
      request = resources(canvas, course, kind, account);
      cache.current.set(key, request);
    }
    request.then(value => { if (active) setResult(value); }, () => {
      if (active) setResult({ items: [], error: `${REFERENCE_KINDS[kind]}暂时无法读取` });
    });
    return () => { active = false; };
  }, [account, canvas, course, key, kind, retry]);

  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const back = () => {
    setQuery("");
    if (kind) { setCursor(kind); setKind(undefined); setResult(undefined); }
    else if (course != null) { setCursor(String(course)); setCourse(undefined); }
    else onBack();
  };
  const matchesHere = (result?.items ?? []).filter(item => matches(item.label + " " + (item.hint ?? "")));
  const rows: Choice[] = kind ? matchesHere
    .map(({ ref, label, hint }) => ({ key: ref.id, label, hint, choose: () => onSelect([ref]) }))
    : selected ? kinds.filter(type => matches(REFERENCE_KINDS[type])).map(type => ({
      key: type, label: REFERENCE_KINDS[type], next: true,
      choose: () => { setQuery(""); setCursor(undefined); setKind(type); },
    })) : options.filter(item => matches(item.label + " " + item.searchText))
      .sort((a,b) => Number(b.id === courseId) - Number(a.id === courseId))
      .map(item => ({ key: String(item.id), label: item.label, hint: item.id === courseId ? "已绑定" : "", next: true,
        choose: () => { setQuery(""); setCursor(undefined); setCourse(item.id); } }));
  return <ReferenceChoices key={key} anchor={anchor} title="添加 Canvas 引用" initialKey={cursor}
    selectRange={kind ? (from, to) => onSelect(matchesHere.slice(from, to + 1).map(item => item.ref)) : undefined}
    breadcrumb={selected && [selected.name, kind && REFERENCE_KINDS[kind]].filter(Boolean).join("  /  ")}
    label={kind ? "搜索课程资料" : selected ? "选择资料类型" : "搜索课程"} query={query}
    change={text => !selected && text.startsWith("@") ? conversations(text.slice(1)) : setQuery(text)}
    back={back} close={onClose} rows={rows.slice(0, 150)} loading={kind ? !result : loadingCanvas}
    error={result?.error} retry={() => { cache.current.delete(key); setResult(undefined); setRetry(value => value + 1); }}
    footer={rows.length > 150 ? "显示前 150 项，可继续输入筛选" : !selected ? "↑ ↓ 选课　Enter 确认　再按 @ 引用会话" : undefined} />;
}
