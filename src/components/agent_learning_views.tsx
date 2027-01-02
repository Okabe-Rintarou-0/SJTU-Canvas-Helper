import { useContext } from "react";
import { Button, Stack, Typography } from "@mui/material";
import { Link, useInRouterContext } from "react-router-dom";
import { CalendarDays, Columns2, ArrowUpRight } from "lucide-react";
import { SplitContext } from "../lib/split_context";
import { ReferenceContext } from "./agent_citations";
import { referenceRoute, resolveReferenceLink, type CanvasResourceReference } from "../lib/agent_references";
import type { LearningView } from "../lib/agent_presentation";
import { formatVideoTimestamp } from "../lib/video_library";

type Destination = { label: string; route?: string; reference?: CanvasResourceReference };

export default function AgentLearningViews({ views }: { views: LearningView[] }) {
  const context = useContext(ReferenceContext);
  const split = useContext(SplitContext);
  const inRouter = useInRouterContext();
  if (!context || !Array.isArray(views)) return null;
  // Only resolve known resources and typed calendar days. Never follow model-provided URLs.
  const destinations = views.slice(0, 2).flatMap((view): Destination[] => {
    if (inRouter && typeof view?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(view.date)) {
      return [{ label: view.date, route: "/calendar?date=" + view.date }];
    }
    if (typeof view?.refId !== "string") return [];
    const query = new URLSearchParams({ ref: view.refId });
    if (view.timeMs != null) query.set("timeMs", String(view.timeMs));
    if (view.page != null) query.set("page", String(view.page));
    const ref = resolveReferenceLink("#" + query, context.references);
    if (!ref || ref.kind === "conversation") return [];
    const position = ref.kind === "file" && ref.page ? " · 第 " + ref.page + " 页" : "";
    return [{ label: ref.label + position, reference: ref, route: referenceRoute(ref) }];
  });
  if (!destinations.length) return null;
  const [first, second] = destinations.map(d => d.route);
  return <Stack direction="row" flexWrap="wrap" gap={1} sx={{ mt: 1 }}>
    {destinations.map(({ label, reference, route }, i) => reference
      ? <Button key={i} variant="outlined" size="small" startIcon={<ArrowUpRight size={15} />} sx={{ maxWidth: "100%" }}
          title={reference.kind === "video" && reference.timeMs != null ? label + " · " + formatVideoTimestamp(reference.timeMs / 1000) : label}
          onClick={() => context.open(reference)}><Typography variant="inherit" noWrap>{label}</Typography></Button>
      : <Button key={i} variant="outlined" size="small" component={Link} to={route!} startIcon={<CalendarDays size={15} />}>{label}</Button>)}
    {inRouter && !split.open && first && second && first.split("?")[0] !== second.split("?")[0] &&
      <Button component={Link} size="small" to={first} startIcon={<Columns2 size={15} />}
        onClick={e => {
          if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) split.setPage(second.slice(1));
        }}>分屏打开</Button>}
  </Stack>;
}
