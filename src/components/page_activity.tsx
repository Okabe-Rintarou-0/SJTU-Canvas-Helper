import { Box, CircularProgress, Portal } from "@mui/material";
import { useCallback, useContext, useState, type PropsWithChildren } from "react";
import { floatingNoticeSx } from "../lib/feedback";
import { PaneSurface } from "../lib/split_context";
import { Registry, usePageActivity, type Activity, type Register } from "../lib/page_activity";

// Group requests within one pane. A retained, hidden page must never advertise work.
export function PaneActivity({ children }: PropsWithChildren) {
  const [jobs, setJobs] = useState(() => new Map<string, Activity>());
  const register = useCallback<Register>((id, job) => {
    setJobs(current => new Map(current).set(id, job));
    return () => setJobs(current => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const labels = [...new Set([...jobs.values()].map(job => job.label))];
  const details = [...jobs.values()].map(job => job.detail ?? job.label);
  return <Registry.Provider value={register}>
    {children}
    {!!labels.length && <Indicator label={labels.slice(0, 2).join(" · ") + (labels.length > 2 ? " …" : "")}
      detail={[...new Set(details)].join("，")} />}
  </Registry.Provider>;
}

export default function PageActivity({ label, detail }: Activity) {
  const standalone = usePageActivity(label, detail);
  return standalone ? <Indicator label={label} detail={detail}/> : null;
}

function Indicator({ label, detail }: Activity) {
  const surface = useContext(PaneSurface);
  return (
    <Portal container={surface ?? undefined}>
      <Box role="status" sx={{
        position: surface ? "absolute" : "fixed", bottom: 16, left: surface ? 20 : "var(--activity-left, 20px)",
        ...(!surface && { "body:has(nav[data-placement=side]) &": { left: { xs: 64, sm: 88 } } }),
        zIndex: (theme) => theme.zIndex.appBar - 1, pointerEvents: "none",
        display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.75,
        maxWidth: surface ? "calc(100% - 40px)" : "calc(100% - 108px)", ...floatingNoticeSx,
        color: "text.secondary", typography: "body2", fontSize: 13, lineHeight: 1.5,
        animation: "activity-enter 160ms ease 600ms both",
        "@keyframes activity-enter": { from: { opacity: 0 }, to: { opacity: 1 } },
      }}>
        <CircularProgress aria-label={label} sx={{ flexShrink: 0 }} size={14} thickness={4} />
        <Box component="span" aria-hidden={!!detail} sx={{ overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{label}</Box>
        {detail && <Box component="span" sx={{ position: "absolute", clipPath: "inset(50%)", width: 1, height: 1, overflow: "hidden" }}>{detail}</Box>}
      </Box>
    </Portal>
  );
}
