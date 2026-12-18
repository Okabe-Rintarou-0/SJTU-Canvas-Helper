import { lazy, Suspense } from "react";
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
    { path: "/agent", element: <CanvasAgentPage /> },
    { path: "/annual", element: <AnnualPage /> },
    { path: "/assignments", element: <AssignmentsPage /> },
    { path: "/calendar", element: <CalendarPage /> },
    { path: "/debug", element: <DebugPage /> },
    { path: "/discussions", element: <DiscussionsPage /> },
    { path: "/files", element: <FilesPage /> },
    { path: "/downloads", element: <Navigate to="/settings?section=storage" replace /> },
    { path: "/grades", element: <GradePage /> },
    { path: "/qrcode", element: <QRCodePage /> },
    { path: "/relationship", element: <RelationshipPage /> },
    { path: "/settings", element: <SettingsPage /> },
    { path: "/submissions", element: <SubmissionsPage /> },
    { path: "/syllabus", element: <SyllabusPage /> },
    { path: "/users", element: <UsersPage /> },
    { path: "/video", element: null },
];

export default function AppRouter() {
    return (
        <BrowserRouter>
            <FirstRunSetupGate>
                <CourseFavoritesProvider>
                    <AppShell>
                        <RetainedVideoWorkspace />
                        <Suspense fallback={<WorkspaceLoading />}>
                            <Routes>
                                <Route index element={<Navigate to="/files" replace />} />
                                {routesConfig.map((route, index) => (
                                    <Route key={index} path={route.path} element={route.element} />
                                ))}
                                <Route path="*" element={<Navigate to="/" />} />
                            </Routes>
                        </Suspense>
                    </AppShell>
                </CourseFavoritesProvider>
            </FirstRunSetupGate>
        </BrowserRouter>
    );
}
