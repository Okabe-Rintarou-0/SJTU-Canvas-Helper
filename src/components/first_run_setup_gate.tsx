import WindowControls from "./window_controls";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Alert, Box, Button, CircularProgress } from "@mui/material";
import { getConfig } from "../lib/config";
import type { AppConfig } from "../lib/model";

const FirstRunSetup = lazy(() => import("./first_run_setup").then(({ FirstRunSetup }) => ({ default: FirstRunSetup })));

export default function FirstRunSetupGate({ children }: { children: ReactNode }) {
  const replayRequested = useLocation().pathname === "/setup";
  return <SetupGate key={String(replayRequested)} replayRequested={replayRequested}>{children}</SetupGate>;
}

function SetupGate({ children, replayRequested }: { children: ReactNode; replayRequested: boolean }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [error, setError] = useState(false);
  const navigate = useNavigate();
  const load = useCallback(async () => {
    setError(false);
    try { setConfig(await getConfig(true)); }
    catch { setError(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!config) return <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", p: 3 }}>
    <WindowControls standalone />
    {error ? <Alert severity="error" action={<Button onClick={() => void load()}>重试</Button>}>无法读取应用配置，请重试。</Alert>
      : <div className="boot" role="status" aria-label="正在读取配置"><span />Canvas Helper</div>}
  </Box>;

  if (!config.token.trim() || config.onboarding_completed === false || replayRequested) {
    const replay = replayRequested && Boolean(config.token.trim()) && config.onboarding_completed !== false;
    return (
      <>
        <WindowControls standalone />
        <Suspense fallback={
          <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}>
            <CircularProgress aria-label="正在加载配置向导" />
          </Box>
        }>
          <FirstRunSetup
            initialConfig={config}
            replay={replay}
            onExit={replay ? () => navigate("/settings?section=tools", { replace: true }) : undefined}
            onComplete={(next) => {
              setConfig(next);
              navigate(replay ? "/settings?section=tools" : "/files", { replace: true });
            }}
          />
        </Suspense>
      </>
    );
  }
  return children;
}
