import { IconButton, Portal, Stack, Tooltip } from "@mui/material";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { SplitDock } from "../lib/split_context";
import { pages } from "../lib/workspace_pages";

type Entry = { key: string; pathname: string; search: string; hash: string };
type Trail = { entries: Entry[]; index: number };

// Mirror only entries observed in this pane. The router remains the owner of
// URLs, state and POP navigation, including the secondary pane's MemoryRouter.
function record(trail: Trail, entry: Entry, action: string): Trail {
  const { entries, index } = trail;
  if (entries[index].key === entry.key) return trail;
  if (action === "REPLACE") {
    const next = entries.slice();
    next[index] = entry;
    return { entries: next, index };
  }
  if (action === "PUSH") return { entries: [...entries.slice(0, index + 1), entry], index: index + 1 };
  const position = entries.findIndex(item => item.key === entry.key);
  return position < 0 ? { entries: [entry], index: 0 } : { entries, index: position };
}

function destination({ entries, index }: Trail, direction: number) {
  const current = entries[index];
  for (let i = index + direction; entries[i]; i += direction) {
    const item = entries[i];
    if (item.pathname === current.pathname && item.search === current.search && item.hash === current.hash) continue;
    const page = pages.find(page => "/" + page.key === item.pathname);
    return { delta: i - index, name: page?.short ?? page?.label ?? "页面" };
  }
}

export default function PageHistory({ host, split, secondary }: {
  host?: HTMLElement | null; split: boolean; secondary?: boolean;
}) {
  const { key, pathname, search, hash } = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const [trail, setTrail] = useState<Trail>(() => ({ entries: [{ key, pathname, search, hash }], index: 0 }));
  useLayoutEffect(() => {
    setTrail(previous => record(previous, { key, pathname, search, hash }, action));
  }, [key, pathname, search, hash, action]);

  const back = destination(trail, -1);
  const forward = destination(trail, 1);
  const previousDelta = back?.delta;
  const nextDelta = forward?.delta;
  const secondaryFocused = useContext(SplitDock)?.secondaryFocused;
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.defaultPrevented
        || (event.key !== "ArrowLeft" && event.key !== "ArrowRight") || document.fullscreenElement
        || document.querySelector('.MuiModal-root:not([aria-hidden="true"]), dialog[open]')) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) return;
      if (!!secondaryFocused?.current !== !!secondary) return;
      event.preventDefault();
      const delta = event.key === "ArrowLeft" ? previousDelta : nextDelta;
      if (delta && !event.repeat) navigate(delta);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [navigate, previousDelta, nextDelta, secondary, secondaryFocused]);

  if (!split && !host) return null;
  return <Portal disablePortal={split} container={host}>
    <Stack component="nav" aria-label="页面历史" direction="row" alignItems="center" sx={{ flexShrink: 0 }}>
      {[back, forward].map((target, index) => {
        const Icon = index ? ArrowRight : ArrowLeft;
        const label = (index ? "前进" : "返回") + (target ? (index ? "到" : "") + target.name : "");
        const key = index ? "ArrowRight" : "ArrowLeft";
        return <Tooltip key={key} title={target ? label + (index ? " · Alt+→" : " · Alt+←") : ""} describeChild>
          <span>
            <IconButton size="small" aria-label={label} aria-keyshortcuts={"Alt+" + key} disabled={!target}
              onClick={() => target && navigate(target.delta)}
              sx={{ display: "flex", width: 28, height: 28, color: "text.secondary" }}>
              <Icon size={17} />
            </IconButton>
          </span>
        </Tooltip>;
      })}
    </Stack>
  </Portal>;
}
