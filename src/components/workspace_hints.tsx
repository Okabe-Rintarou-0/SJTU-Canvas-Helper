import { Box, Popper, type Theme } from "@mui/material";
import { useEffect, useState } from "react";

export function hintStyle(dark: boolean) {
  return {
    backgroundColor: dark ? "#353a43" : "#282e37",
    color: "#f8f9fb", padding: "6px 10px", borderRadius: "7px",
    fontSize: 12.5, lineHeight: 1.5, fontWeight: 500, overflowWrap: "anywhere" as const,
    boxShadow: "0 2px 8px #1017221f",
  };
}

// MUI puts role="tooltip" on the Popper itself in current versions.
const hasTooltip = () => !!document.querySelector(".MuiTooltip-popper[role=tooltip], .MuiTooltip-popper [role=tooltip]");

function needsHint(anchor: HTMLElement, title: string) {
  const readable = anchor.innerText?.trim().replace(/\s+/g, " ") || "";
  if (!readable) return true;
  if (title && title.replace(/\s+/g, " ") !== readable) return true;
  return [anchor, ...anchor.querySelectorAll<HTMLElement>("span,.MuiTypography-noWrap")].some(
    node => node.clientWidth > 0 && (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
  );
}

// Handle native titles in long lists and rendered Markdown without a Popper per row.
export default function WorkspaceHints() {
  const [hint, show] = useState<{ anchor: HTMLElement; label: string }>();
  useEffect(() => {
    let current: HTMLElement | undefined;
    let original = "";
    let dismiss: number | undefined;
    let timer: number | undefined;
    const close = () => {
      if (!current) return;
      window.clearTimeout(timer);
      window.clearTimeout(dismiss);
      observer.disconnect();
      if (original && current.getAttribute("title") === "") current.title = original;
      if (current.getAttribute("aria-describedby") === "workspace-hint") current.removeAttribute("aria-describedby");
      current = undefined;
      show(undefined);
    };
    const observer = new MutationObserver(() => {
      if (!current?.isConnected || current.title || hasTooltip()) close();
    });
    const enter = (event: PointerEvent | FocusEvent) => {
      if (event instanceof PointerEvent && (event.pointerType === "touch" || event.buttons)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (event.type === "focusin" && !target.matches(":focus-visible")) return;
      window.clearTimeout(dismiss);
      if (target.closest("#workspace-hint")) return;
      const anchor = target.closest('[title],button[aria-label],a[aria-label],[role="button"][aria-label]');
      if (anchor === current) return;
      close();
      if (!(anchor instanceof HTMLElement) || anchor.matches('iframe,video,abbr[aria-describedby],[title=""]')) return;
      const label = anchor.title.trim() || anchor.ariaLabel?.trim();
      if (!label) return;
      current = anchor;
      original = anchor.title;
      if (original) anchor.title = "";
      observer.observe(anchor, { attributes: true, attributeFilter: ["title"] });
      timer = window.setTimeout(() => {
        if (!anchor.isConnected || anchor.hasAttribute("aria-describedby") || hasTooltip()) return;
        if (!anchor.getClientRects().length || !needsHint(anchor, original.trim())) return;
        if (anchor.ariaLabel !== label) anchor.setAttribute("aria-describedby", "workspace-hint");
        show({ anchor, label });
        observer.observe(document.body, { childList: true, subtree: true });
      }, 500);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      const next = event.relatedTarget;
      if (!current || (next instanceof Element && (current.contains(next) || next.closest("#workspace-hint")))) return;
      if (event.type === "focusout") close();
      else {
        window.clearTimeout(dismiss);
        dismiss = window.setTimeout(close, 140);
      }
    };
    const events = new AbortController();
    const { signal } = events;
    document.addEventListener("pointerover", enter, { signal });
    document.addEventListener("pointerout", leave, { signal });
    document.addEventListener("focusin", enter, { signal });
    document.addEventListener("focusout", leave, { signal });
    document.addEventListener("scroll", close, { signal, capture: true });
    document.addEventListener("pointerdown", close, { signal, capture: true });
    document.addEventListener("keydown", close, { signal, capture: true });
    window.addEventListener("blur", close, { signal });
    return () => { events.abort(); close(); };
  }, []);
  return hint ? <Popper id="workspace-hint" role="tooltip" open anchorEl={hint.anchor} container={document.fullscreenElement ?? document.body} placement="bottom"
    modifiers={[{ name: "offset", options: { offset: [0, 8] } }]}
    sx={{ zIndex: theme => theme.zIndex.tooltip }}>
    <Box sx={(theme: Theme) => ({ ...hintStyle(theme.palette.mode === "dark"), maxWidth: "min(360px, 92vw)", whiteSpace: "pre-line" })}>
      {hint.label}
    </Box>
  </Popper> : null;
}
