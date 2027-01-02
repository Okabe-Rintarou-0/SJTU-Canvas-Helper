import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useQRCode } from "./hooks";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), getConfig: vi.fn(), saveConfig: vi.fn(), sendMessage: vi.fn(), messageError: vi.fn(), lastMessage: null as MessageEvent | null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-use-websocket", () => ({ default: () => ({ lastMessage: mocks.lastMessage, sendMessage: mocks.sendMessage, readyState: -1 }), ReadyState: { OPEN: 1, CLOSED: 3 } }));
vi.mock("./config", () => ({ getConfig: mocks.getConfig, saveConfig: mocks.saveConfig }));
vi.mock("./message", () => ({ appMessage: () => ({ error: mocks.messageError }) }));
vi.mock("./utils", () => ({ consoleLog: vi.fn(), isMergableFileType: vi.fn(), moduleItem2File: vi.fn() }));
vi.mock("../components/preview_modal", () => ({ default: () => null }));
vi.mock("../components/login_alert_modal", () => ({ LoginAlertModal: () => null }));
vi.mock("./pdf_tasks", () => ({ enqueuePDFMerge: vi.fn() }));

beforeEach(() => { vi.resetAllMocks(); mocks.lastMessage = null; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("exposes QR acquisition errors and allows retrying", async () => {
  mocks.invoke.mockRejectedValueOnce(new Error("network"));
  const view = renderHook(() => useQRCode({}));
  await act(() => view.result.current.showQRCode());
  expect(view.result.current.loading).toBe(false);
  expect(view.result.current.error).toBeTruthy();
  mocks.invoke.mockResolvedValueOnce("new-uuid");
  await act(() => view.result.current.showQRCode());
  expect(view.result.current.error).toBe("");
  expect(view.result.current.loading).toBe(true);
});

it("merges the saved cookie into fresh config without mutating it, and reports saving", async () => {
  const fresh = { token: "saved-token", onboarding_completed: false, ja_auth_cookie: "" };
  mocks.invoke.mockResolvedValue("new-cookie");
  mocks.getConfig.mockResolvedValue(fresh);
  mocks.saveConfig.mockResolvedValue(undefined);
  const onScanSuccess = vi.fn();
  const onSavingChange = vi.fn();
  const view = renderHook(() => useQRCode({ onScanSuccess, onSavingChange }));
  mocks.invoke.mockResolvedValueOnce("scan-id");
  await act(() => view.result.current.showQRCode());
  mocks.lastMessage = new MessageEvent("message", { data: JSON.stringify({ type: "LOGIN" }) });
  view.rerender();
  await waitFor(() => expect(onScanSuccess).toHaveBeenCalledOnce());
  expect(mocks.getConfig).toHaveBeenCalledWith(true);
  expect(mocks.saveConfig).toHaveBeenCalledWith({ ...fresh, ja_auth_cookie: "new-cookie" });
  expect(fresh.ja_auth_cookie).toBe("");
  expect(onSavingChange.mock.calls).toEqual([[true], [false]]);
});

it("does not persist a pending login after the optional QR panel is unmounted", async () => {
  let resolveLogin!: (cookie: string) => void;
  mocks.invoke.mockReturnValue(new Promise<string>((resolve) => { resolveLogin = resolve; }));
  const onScanSuccess = vi.fn();
  const view = renderHook(() => useQRCode({ onScanSuccess }));
  mocks.invoke.mockResolvedValueOnce("scan-id");
  await act(() => view.result.current.showQRCode());
  mocks.lastMessage = new MessageEvent("message", { data: JSON.stringify({ type: "LOGIN" }) });
  view.rerender();
  expect(mocks.invoke).toHaveBeenCalledWith("express_login", { uuid: "scan-id" });
  view.unmount();
  await act(async () => { resolveLogin("late-cookie"); });
  expect(mocks.getConfig).not.toHaveBeenCalled();
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  expect(onScanSuccess).not.toHaveBeenCalled();
});

it("stops waiting when the QR socket never opens, even after retrying", async () => {
  vi.useFakeTimers();
  mocks.invoke.mockResolvedValueOnce("scan-id");
  const view = renderHook(() => useQRCode({}));
  await act(() => view.result.current.showQRCode());
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(view.result.current.loading).toBe(false);
  expect(view.result.current.error).toBeTruthy();
  expect(mocks.saveConfig).not.toHaveBeenCalled();
});
