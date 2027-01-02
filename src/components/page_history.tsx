import { historyDirection, shortcuts } from "../lib/shortcuts";
import { IconButton, Portal, Stack, Tooltip } from "@mui/material";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { usePanes, type ContextLayer } from "../lib/split_context";
import { pages } from "../lib/workspace_pages";
import { current, destination, type PaneState } from "../lib/pane_navigation";

export default function PageHistory({ host, pane, layer }: {
  layer?: ContextLayer;
  host?: HTMLElement | null; pane: PaneState;
}) {
  const { active, panes } = usePanes();
  const other = panes.find(p => p !== pane);
  const split = !!other;
  const focused = pane.id === active;
  const navigate = useNavigate();
  const target = (direction: number) => {
    const next = destination(pane, direction, other && current(other).pathname);
    if (!next) return;
    const page = pages.find(p => "/" + p.key === next.location.pathname);
    return { delta: next.index - pane.index, name: page?.short ?? "页面" };
  };
  const back = layer ? { delta: 0, name: layer.label } : target(-1);
  const forward = target(1);
  const previousDelta = back?.delta;
  const nextDelta = forward?.delta;

  useEffect(() => {
    if (!focused) return;
    function handleDirection(previous: boolean) {
      const delta = previous ? previousDelta : nextDelta;
      if (previous && layer) layer.back();
      else if (delta) navigate(delta);
    }
    function mouse(event: MouseEvent) {
      if (event.defaultPrevented || (event.button !== 3 && event.button !== 4)
        || document.querySelector('.MuiModal-root:not([aria-hidden="true"]), dialog[open]')) return;
      event.preventDefault();
      handleDirection(event.button === 3);
    }
    function shortcut(event: KeyboardEvent) {
      const direction = historyDirection(event);
      if (!direction || event.isComposing || event.defaultPrevented || document.fullscreenElement
        || document.querySelector('.MuiModal-root:not([aria-hidden="true"]), dialog[open]')) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) return;
      event.preventDefault();
      if (!event.repeat) handleDirection(direction < 0);
    }
    window.addEventListener("keydown", shortcut);
    window.addEventListener("mouseup", mouse);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("mouseup", mouse);
    };
  }, [layer, navigate, previousDelta, nextDelta, focused]);

  if (!split && !host) return null;
  return <Portal disablePortal={split} container={host}>
    <Stack component="nav" aria-label="页面历史" direction="row" alignItems="center" sx={{ flexShrink: 0 }}>
      {[back, forward].map((target, index) => {
        const Icon = index ? ArrowRight : ArrowLeft;
        const label = (index ? "前进" : "返回") + (target ? (index ? "到" : "") + target.name : "");
        const key = index ? shortcuts.forward : shortcuts.back;
        return <Tooltip key={key.aria} title={target ? label + "  " + key.label : ""} describeChild>
          <span>
            <IconButton size="small" aria-label={label} aria-keyshortcuts={key.aria} disabled={!target}
              onClick={() => index === 0 && layer ? layer.back() : target && navigate(target.delta)}
              sx={{ display: "flex", width: 28, height: 28, color: "text.secondary" }}>
              <Icon size={17} />
            </IconButton>
          </span>
        </Tooltip>;
      })}
    </Stack>
  </Portal>;
}
