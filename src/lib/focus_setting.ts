// Only called with field names from the settings index or the deep-link allowlist.
export function focusSetting(active: string, key?: string) {
  const panel = document.getElementById("settings-panel-" + active);
  const field = key && (panel?.querySelector<HTMLElement>("#setting-" + key) ??
    panel?.querySelector<HTMLElement>('[name="' + key + '"]'));
  const target = field || panel;
  if (target) {
    const focus = target.matches("input, textarea, button") ? target :
      target.querySelector<HTMLElement>('input:not([type="hidden"]):not(:disabled), textarea, [role="combobox"], button:not(:disabled)') ?? target;
    focus.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: field ? "center" : "start", behavior: "instant" });
  }
}
