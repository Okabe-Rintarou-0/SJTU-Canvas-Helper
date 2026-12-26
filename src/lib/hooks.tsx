import { usePageActivity } from "./page_activity";
/* eslint react-refresh/only-export-components: "off" -- These hooks also provide dialog content. */
import { PaneCourse } from "./split_context";
import { invoke } from "@tauri-apps/api/core";
import { currentTerm, isTeachingCourse } from "./course_terms";
import {
  CSSProperties,
  MutableRefObject,
  Suspense,
  lazy,
  Dispatch,
  ReactNode,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { TypedUseSelectorHook, useDispatch, useSelector } from "react-redux";
import { getConfig } from "./config";
import { BASE_URL, JI_BASE_URL } from "./constants";
import { appMessage } from "./message";
import {
  AnnualReport,
  Assignment,
  Course,
  Entry,
  File,
  Folder,
  LOG_LEVEL_ERROR,
  ModuleItem,
  RelationshipTopo,
  User,
  UserSubmissions,
  isFile,
} from "./model";
import { ConfigDispatch, ConfigState, courseSlice } from "./store";
import { consoleLog, moduleItem2File } from "./utils";

import type { SyncedPreviewSource } from "../components/preview_modal";

const PreviewModal = lazy(() => import("../components/preview_modal"));
const LoginAlertModal = lazy(() => import("../components/login_alert_modal").then(({ LoginAlertModal }) => ({ default: LoginAlertModal })));

const EMPTY_ARRAY: never[] = [];
const EMPTY_FILES: File[] = [];

export function usePreview(
  footer?: ReactNode,
  bodyStyle?: CSSProperties,
  monitorBlankKey = true,
  getSyncedSource?: (file: File) => SyncedPreviewSource | undefined,
) {
  const entries = useRef<Entry[]>([]);
  const setEntries = useCallback<Dispatch<SetStateAction<Entry[]>>>((next) => {
    entries.current = typeof next === "function" ? next(entries.current) : next;
  }, []);
  const [previewEntry, setPreviewEntry] = useState<Entry | undefined>(
    undefined
  );
  const hoveredEntry = useRef<EntryType>(undefined);

  const onHoverEntry = useCallback((entry: Entry) => {
    if (!previewEntry) {
      hoveredEntry.current = entry;
    }
  }, [previewEntry]);

  const onLeaveEntry = useCallback(() => {
    if (!previewEntry) {
      hoveredEntry.current = undefined;
    }
  }, [previewEntry]);

  const previewer = useMemo(
    () => (
      <Previewer
        previewEntry={previewEntry}
        setPreviewEntry={setPreviewEntry}
        hoveredEntry={hoveredEntry}
        entries={entries}
        footer={footer}
        bodyStyle={bodyStyle}
        monitorBlankKey={monitorBlankKey}
        getSyncedSource={getSyncedSource}
      />
    ),
    [bodyStyle, footer, monitorBlankKey, previewEntry, getSyncedSource]
  );

  return {
    previewer,
    previewEntry,
    onHoverEntry,
    onLeaveEntry,
    setPreviewEntry,
    setEntries,
  };
}

type EntryType = Entry | undefined;

function Previewer({
  previewEntry,
  setPreviewEntry,
  hoveredEntry,
  entries,
  footer,
  bodyStyle,
  monitorBlankKey,
  getSyncedSource,
}: {
  previewEntry: EntryType;
  setPreviewEntry: Dispatch<SetStateAction<EntryType>>;
  hoveredEntry: MutableRefObject<EntryType>;
  entries: MutableRefObject<Entry[]>;
  footer?: ReactNode;
  bodyStyle?: CSSProperties;
  monitorBlankKey: boolean;
  getSyncedSource?: (file: File) => SyncedPreviewSource | undefined;
}) {
  const previewEntryRef = useRef<EntryType>(previewEntry);
  const monitorBlankKeyRef = useRef(monitorBlankKey);

  useEffect(() => {
    previewEntryRef.current = previewEntry;
  }, [previewEntry]);

  useEffect(() => {
    monitorBlankKeyRef.current = monitorBlankKey;
  }, [monitorBlankKey]);

  useEffect(() => {
    const handleKeyDownEvent = (ev: KeyboardEvent) => {
      const currentPreviewEntry = previewEntryRef.current;
      const currentHoveredEntry = hoveredEntry.current;

      if (!monitorBlankKeyRef.current || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        return;
      }
      const target = ev.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || target.closest('[role="tree"], [role="separator"], [aria-label="预览方式"]')) {
        return;
      }
      if (ev.key === " " && !ev.repeat) {
        if (currentPreviewEntry && target.closest("button, a")?.closest('[role="dialog"]')) return;
        ev.stopPropagation();
        ev.preventDefault();
        if (currentHoveredEntry && !currentPreviewEntry) {
          hoveredEntry.current = undefined;
          setPreviewEntry(currentHoveredEntry);
        } else if (currentPreviewEntry) {
          setPreviewEntry(undefined);
        }
        return;
      }
      if (currentPreviewEntry && !ev.repeat && (ev.key === "ArrowRight" || ev.key === "ArrowLeft")) {
        ev.stopPropagation();
        ev.preventDefault();
        const list = entries.current;
        const index = list.findIndex((entry) => entry.id === currentPreviewEntry.id);
        if (index >= 0) {
          const step = ev.key === "ArrowRight" ? 1 : -1;
          hoveredEntry.current = undefined;
          setPreviewEntry(list[(index + step + list.length) % list.length]);
        }
      }
    };

    document.body.addEventListener("keydown", handleKeyDownEvent, true);
    return () => {
      document.body.removeEventListener("keydown", handleKeyDownEvent, true);
    };
  }, [entries, hoveredEntry, setPreviewEntry]);

  const currentFile = useMemo(() => {
    if (previewEntry && isFile(previewEntry)) {
      return previewEntry as File;
    }
    return undefined;
  }, [previewEntry]);

  const previewFiles = useMemo(() => {
    return currentFile ? [currentFile] : [];
  }, [currentFile]);

  const handleCancelPreview = useCallback(() => {
    setPreviewEntry(undefined);
  }, [setPreviewEntry]);

  const syncedSource = useMemo(() => currentFile && getSyncedSource?.(currentFile), [currentFile, getSyncedSource]);
  const shouldOpen = previewEntry !== undefined && currentFile !== undefined;
  return (
    <Suspense fallback={null}>
      {shouldOpen && (
        <PreviewModal
          open={shouldOpen}
          files={previewFiles}
          syncedSource={syncedSource}
          footer={footer}
          bodyStyle={bodyStyle}
          title={currentFile.display_name}
          handleCancelPreview={handleCancelPreview}
        />
      )}
    </Suspense>
  );
}

export { useQRCode } from "./use_qrcode";

export function useLoginModal({ onLogin }: { onLogin?: () => void }) {
  const [open, setOpen] = useState<boolean>(false);
  const showModal = () => setOpen(true);
  const closeModal = () => setOpen(false);
  const modal = open ? (
    <Suspense fallback={null}>
      <LoginAlertModal open={open} onCancelLogin={closeModal} onLogin={onLogin} />
    </Suspense>
  ) : null;

  return { modal, showModal, closeModal };
}

const loadingLabels: Record<string, string> = {
  list_courses: "正在读取课程", list_user_submissions: "正在读取提交记录", list_course_assignments: "正在读取作业",
  list_course_students: "正在读取学生名单", list_course_folders: "正在读取目录", list_folder_folders: "正在读取目录",
  list_folder_files: "正在读取文件", list_external_module_items: "正在读取课程资料", collect_relationship: "正在整理课程关系",
};

export function useData<T>(
  command: string,
  shouldFetch: boolean,
  args?: Parameters<typeof invoke>[1],
  notifyOnError = true
) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<unknown>();
  const [isLoading, setIsLoading] = useState(shouldFetch);

  usePageActivity(isLoading && shouldFetch ? loadingLabels[command] ?? "正在加载数据" : undefined);
  const latestRequest = useRef({ id: 0 });
  const mutate = useCallback(async () => {
    const request = ++latestRequest.current.id;
    setIsLoading(true);
    setError(undefined);
    try {
      const data = (await invoke(command, args)) as T;
      if (request === latestRequest.current.id) setData(data);
    } catch (e) {
      if (request !== latestRequest.current.id) return;
      consoleLog(LOG_LEVEL_ERROR, e);
      if (notifyOnError) appMessage().error(e as string);
      setError(e);
    } finally {
      if (request === latestRequest.current.id) setIsLoading(false);
    }
  }, [command, args, notifyOnError]);

  useEffect(() => {
    if (shouldFetch) void mutate();
    else setIsLoading(false);
    const sequence = latestRequest.current;
    return () => { sequence.id++; };
  }, [mutate, shouldFetch]);
  return {
    data,
    isLoading,
    error,
    mutate,
  };
}

export { useCourseSyllabus } from "./course_syllabus";

export function useCourses(shouldFetch = true) {
  const courses = useData<Course[]>("list_courses", shouldFetch);

  return {
    ...courses,
    data: courses.data ?? (EMPTY_ARRAY as Course[]),
  };
}

export function useTAOrTeacherCourses(notifyOnError = true) {
  const courses = useData<Course[]>("list_courses", true, undefined, notifyOnError);
  const data = useMemo(() => (courses.data ?? (EMPTY_ARRAY as Course[])).filter((course) =>
    course.enrollments.find(
      (enrollment) =>
        enrollment.role === "TaEnrollment" ||
        enrollment.role === "TeacherEnrollment"
    )
  ), [courses.data]);
  return {
    ...courses,
    data,
  };
}

export function useCurrentTermCourses() {
  const courses = useCourses();
  const data = useMemo(() => {
    return courses.data.filter(course => {
      const end = course.term?.end_at;
      return isTeachingCourse(course) || (end ? Date.parse(end) > Date.now() : currentTerm(course.term));
    });
  }, [courses.data]);
  return { ...courses, data };
}

export function useMe() {
  return useData<User>("get_me", true);
}

export function useUserSubmissions(
  courseId?: number,
  studentIds?: number[],
  notifyOnError = true
) {
  const args = useMemo(() => ({ courseId, studentIds }), [courseId, studentIds]);
  const shouldFetch = courseId != undefined && (studentIds?.length ?? 0) > 0;
  const submissions = useData<UserSubmissions[]>(
    "list_user_submissions",
    shouldFetch,
    args,
    notifyOnError
  );
  return {
    ...submissions,
    data: submissions.data ?? (EMPTY_ARRAY as UserSubmissions[]),
  };
}

export function useAssignments(courseId?: number, notifyOnError = true) {
  const args = useMemo(() => ({ courseId }), [courseId]);
  const shouldFetch = courseId != undefined;
  const assignments = useData<Assignment[]>(
    "list_course_assignments",
    shouldFetch,
    args,
    notifyOnError
  );
  return {
    ...assignments,
    data: assignments.data ?? (EMPTY_ARRAY as Assignment[]),
  };
}

export function useStudents(courseId?: number, notifyOnError = true) {
  const args = useMemo(() => ({ courseId }), [courseId]);
  const shouldFetch = courseId != undefined;
  const students = useData<User[]>("list_course_students", shouldFetch, args, notifyOnError);
  return {
    ...students,
    data: students.data ?? (EMPTY_ARRAY as User[]),
  };
}

export function useRelationship() {
  return useData<RelationshipTopo>("collect_relationship", true);
}

export function useFolderFiles(folderId?: number) {
  const args = useMemo(() => ({ folderId }), [folderId]);
  const shouldFetch = folderId != undefined;
  return useData<File[]>("list_folder_files", shouldFetch, args);
}

export function useFolderFolders(folderId?: number) {
  const args = useMemo(() => ({ folderId }), [folderId]);
  const shouldFetch = folderId != undefined;
  return useData<Folder[]>("list_folder_folders", shouldFetch, args);
}

export function useCourseFolders(courseId?: number) {
  const args = useMemo(() => ({ courseId }), [courseId]);
  const shouldFetch = courseId != undefined;
  return useData<Folder[]>("list_course_folders", shouldFetch, args);
}

export const useKeyPress = (targetKey: string, action: () => void) => {
  useEffect(() => {
    const keyHandler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === targetKey) {
        event.preventDefault();
        action();
      }
    };

    window.addEventListener("keydown", keyHandler);

    return () => {
      window.removeEventListener("keydown", keyHandler);
    };
  }, [targetKey, action]);
};

export const useBaseURL = () => {
  const accountType = useConfigSelector((state) => state.config.data?.account_type);
  const [fallback, setFallback] = useState<{ accountType?: string }>();
  useEffect(() => {
    if (accountType !== undefined) return;
    let active = true;
    void getConfig().then(
      (config) => { if (active) setFallback({ accountType: config.account_type }); },
      () => { if (active) setFallback({}); },
    );
    return () => { active = false; };
  }, [accountType]);
  return {
    isLoading: accountType === undefined && fallback === undefined,
    data: (accountType ?? fallback?.accountType) === "JI" ? JI_BASE_URL : BASE_URL,
  };
};

export const useAnnualReport = (year: number) => {
  const args = useMemo(() => ({ year }), [year]);
  return useData<AnnualReport>("generate_annual_report", true, args);
};

export const useConfigDispatch: () => ConfigDispatch = useDispatch;
export const useConfigSelector: TypedUseSelectorHook<ConfigState> = useSelector;

export function useSelectedCourse() {
  const selectedCourseId = useConfigSelector(
    (state) => state.course.selectedCourseId
  );
  const dispatch = useConfigDispatch();
  const setSelectedCourseId = useCallback(
    (courseId: number) =>
      dispatch(courseSlice.actions.setSelectedCourseId(courseId)),
    [dispatch]
  );
  return useContext(PaneCourse) ?? { selectedCourseId, setSelectedCourseId };
}

export function useAutoLoadCourse(
  load: (courseId: number) => void,
  ready?: boolean
) {
  const { selectedCourseId } = useSelectedCourse();
  const loadedRef = useRef(-1);
  useEffect(() => {
    if (selectedCourseId <= 0) loadedRef.current = -1;
    if (
      ready !== false &&
      selectedCourseId > 0 &&
      loadedRef.current !== selectedCourseId
    ) {
      loadedRef.current = selectedCourseId;
      load(selectedCourseId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCourseId, ready]);
}

export function useExternalFiles(courseId?: number) {
  const args = useMemo(() => ({ courseId }), [courseId]);
  const shouldFetch = courseId !== undefined && courseId !== -1;
  const { data,
    isLoading,
    error,
    mutate } = useData<ModuleItem[]>("list_external_module_items", shouldFetch, args);
  const externalFiles = useMemo(() =>
    data?.map(item => moduleItem2File(item))
      .filter(item => item.external_type === "File"),
    [data]);

  return {
    data: externalFiles ?? EMPTY_FILES,
    isLoading,
    error,
    mutate,
  };
}
