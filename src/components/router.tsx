import { usePageState } from "../lib/page_memory";
import { PaneCourse } from "../lib/split_context";
import type { PropsWithChildren } from "react";
import { useCourses, useSelectedCourse } from "../lib/hooks";
import { isTeachingCourse } from "../lib/course_terms";
import { WorkspaceContext, usePreference } from "../lib/workspace_preferences";
import { lazy, Suspense, useCallback, useMemo } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import RetainedVideoWorkspace from "./retained_video_workspace";
import CourseFavoritesProvider from "./course_favorites_provider";
import { AppShell } from "./layout";
import FirstRunSetupGate from "./first_run_setup_gate";
import { WorkspaceLoading } from "./workspace_loading";

const AnnualPage = lazy(() => import("../page/annual"));
const CanvasAgentPage = lazy(() => import("../page/agent"));
const AssignmentsPage = lazy(() => import("../page/assignments"));
const CalendarPage = lazy(() => import("../page/calendar"));
const DebugPage = lazy(() => import("../page/debug"));
const DiscussionsPage = lazy(() => import("../page/discussions"));
const FilesPage = lazy(() => import("../page/files"));
const GradePage = lazy(() => import("../page/grades"));
const QRCodePage = lazy(() => import("../page/qrcode"));
const RelationshipPage = lazy(() => import("../page/relationship"));
const SettingsPage = lazy(() => import("../page/settings"));
const SubmissionsPage = lazy(() => import("../page/submissions"));
const SyllabusPage = lazy(() => import("../page/syllabus"));
const UsersPage = lazy(() => import("../page/users"));

// 路由配置对象
const routesConfig = [
    { path: "/today", element: <CalendarPage today /> },
    { path: "/agent", element: <CanvasAgentPage /> },
    { path: "/annual", element: <AnnualPage /> },
    { path: "/assignments", element: <CoursePage key="assignments" page="assignments"><AssignmentsPage /></CoursePage> },
    { path: "/calendar", element: <CalendarPage /> },
    { path: "/debug", element: <DebugPage /> },
    { path: "/discussions", element: <CoursePage key="discussions" page="discussions"><DiscussionsPage /></CoursePage> },
    { path: "/files", element: <CoursePage key="files" page="files"><FilesPage /></CoursePage> },
    { path: "/downloads", element: <Navigate to="/settings?section=storage" replace /> },
    { path: "/grades", element: <CoursePage key="grades" page="grades"><GradePage /></CoursePage> },
    { path: "/qrcode", element: <CoursePage key="qrcode" page="qrcode"><QRCodePage /></CoursePage> },
    { path: "/relationship", element: <RelationshipPage /> },
    { path: "/settings", element: <SettingsPage /> },
    { path: "/submissions", element: <CoursePage key="submissions" page="submissions"><SubmissionsPage /></CoursePage> },
    { path: "/syllabus", element: <CoursePage key="syllabus" page="syllabus"><SyllabusPage /></CoursePage> },
    { path: "/users", element: <CoursePage key="users" page="users"><UsersPage /></CoursePage> },
    { path: "/video", element: null },
];

// A first visit follows the current course. Subsequent visits resume this page.
function CoursePage({ page, children }: PropsWithChildren<{ page: string }>) {
    const initial = useSelectedCourse();
    const [selectedCourseId, select] = usePageState("course:" + page, initial.selectedCourseId);
    const update = initial.setSelectedCourseId;
    const setSelectedCourseId = useCallback((id: number) => {
        select(id);
        update(id);
    }, [select, update]);
    const course = useMemo(() => ({ selectedCourseId, setSelectedCourseId }), [selectedCourseId, setSelectedCourseId]);
    return <PaneCourse.Provider value={course}>{children}</PaneCourse.Provider>;
}

function WorkspaceProvider({ children }: PropsWithChildren) {
    const { data } = useCourses();
    const hasTeaching = data.some(isTeachingCourse);
    const [preferred, setRole] = usePreference("canvas-workspace-role", ["student", "teaching"] as const);
    const [layout, setLayout] = usePreference("canvas-workspace-layout", ["main", "equal", "reverse"] as const);
    const role = hasTeaching ? preferred : "student";
    return <WorkspaceContext.Provider value={{ hasTeaching, role, layout, setRole, setLayout }}>
        {children}
    </WorkspaceContext.Provider>;
}

export default function AppRouter() {
    return (
        <BrowserRouter>
            <FirstRunSetupGate>
                <CourseFavoritesProvider>
                    <WorkspaceProvider><AppShell>
                        <RetainedVideoWorkspace />
                        <Suspense fallback={<WorkspaceLoading />}>
                            <Routes>
                                <Route index element={<Navigate to="/today" replace />} />
                                {routesConfig.map((route, index) => (
                                    <Route key={index} path={route.path} element={route.element} />
                                ))}
                                <Route path="*" element={<Navigate to="/" />} />
                            </Routes>
                        </Suspense>
                    </AppShell></WorkspaceProvider>
                </CourseFavoritesProvider>
            </FirstRunSetupGate>
        </BrowserRouter>
    );
}
