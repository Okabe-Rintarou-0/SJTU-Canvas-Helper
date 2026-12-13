import { afterEach, expect, it, vi } from "vitest";
import { changeSessionAccount } from "./account_sessions";
import { isAccountTransitioning } from "./account_transition";
import { resetAISessions } from "./ai_sessions";
import { canvasAgentSession } from "./canvas_agent_session";
import { getConfig, saveConfig } from "./config";
import { configStore, courseSlice } from "./store";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), releaseWorkspace: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./video_library_tasks", () => ({ recordingRequest: vi.fn() }));
vi.mock("./video_workspace", () => ({ resetVideoWorkspace: mocks.releaseWorkspace }));
afterEach(() => { resetAISessions(); vi.clearAllMocks(); mocks.invoke.mockReset(); });

const fixture = (token: string) => ({ token, show_alert_map: { first: true } });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it("returns independent drafts and saves the submitted values, not subsequent edits", async () => {
  mocks.invoke.mockResolvedValueOnce(fixture("A")).mockResolvedValueOnce(undefined);
  const draft = await getConfig(true);
  draft.show_alert_map.first = false;
  expect((await getConfig()).show_alert_map.first).toBe(true);
  const edited = { ...draft, token: "edited" };
  const saving = saveConfig(edited);
  edited.token = "too late";
  await saving;
  expect(mocks.invoke.mock.calls[1]).toEqual(["save_config", { config: { token: "edited", show_alert_map: { first: false } } }]);
  expect((await getConfig()).token).toBe("edited");
});

it("resets the selected course and rejects old drafts even after switching A→B→A", async () => {
  let account = "A";
  mocks.invoke.mockImplementation(async () => fixture(account));
  const first = await getConfig(true);
  configStore.dispatch(courseSlice.actions.setSelectedCourseId(42));
  await changeSessionAccount(account, async () => { account = "B"; });
  expect(configStore.getState().course.selectedCourseId).toBe(-1);
  expect(configStore.getState().config.data).toBeNull();
  expect((await getConfig()).token).toBe("B");
  await changeSessionAccount(account, async () => { account = "A"; });
  await expect(saveConfig({ ...first, token: "obsolete" })).rejects.toThrow("账号已切换");
  expect((await getConfig()).token).toBe("A");
  expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(["get_config", "get_config", "get_config"]);
});

it("finishes an issued save before switching, without publishing its obsolete result", async () => {
  const entered = deferred();
  const release = deferred();
  const change = vi.fn();
  mocks.invoke.mockResolvedValueOnce(fixture("A")).mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    expect(change).not.toHaveBeenCalled();
  });
  const draft = await getConfig(true);
  const obsolete = expect(saveConfig(draft)).rejects.toThrow("账号已切换");
  await entered.promise;
  const switching = changeSessionAccount("A", change);
  expect(configStore.getState().config.data).toBeNull();
  release.resolve();
  await Promise.all([obsolete, switching]);
  expect(change).toHaveBeenCalledOnce();
  expect(configStore.getState().config.data).toBeNull();
});

it("does not publish a late config read and reloads after a failed native switch", async () => {
  const entered = deferred();
  const release = deferred();
  mocks.invoke.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return fixture("before");
  });
  const obsolete = expect(getConfig(true)).rejects.toThrow("账号已切换");
  await entered.promise;
  mocks.invoke.mockResolvedValueOnce({ current_account: "A" });
  const failure = expect(changeSessionAccount("A", async () => { throw new Error("native failure"); })).rejects.toThrow("native failure");
  const blocked = expect(getConfig()).rejects.toThrow("账号已切换");
  await Promise.all([blocked, failure]);
  expect(configStore.getState().config.data).toBeNull();
  mocks.invoke.mockResolvedValueOnce(fixture("authoritative"));
  expect((await getConfig()).token).toBe("authoritative");
  release.resolve();
  await obsolete;
  expect(configStore.getState().config.data?.token).toBe("authoritative");
});

it("does not switch/delete accounts while any AI request is still active", async () => {
  const change = vi.fn();
  canvasAgentSession.update({ loading: true });
  await expect(changeSessionAccount("A", change)).rejects.toThrow("AI 请求仍在处理中");
  expect(change).not.toHaveBeenCalled(); expect(mocks.releaseWorkspace).not.toHaveBeenCalled();
});

it("blocks new requests and duplicate switches, then resets sessions on success", async () => {
  let finish!: () => void;
  canvasAgentSession.update({ input: "草稿" });
  const changing = changeSessionAccount("A", () => new Promise<void>((resolve) => { finish = resolve; }));
  expect(isAccountTransitioning()).toBe(true);
  await canvasAgentSession.send("不应发送");
  expect(mocks.invoke).not.toHaveBeenCalled(); expect(mocks.listen).not.toHaveBeenCalled();
  await expect(changeSessionAccount("A", vi.fn())).rejects.toThrow("账号正在切换");
  finish(); await changing;
  expect(isAccountTransitioning()).toBe(false);
  expect(canvasAgentSession.getSnapshot().input).toBe("");
  expect(mocks.releaseWorkspace).toHaveBeenCalledOnce();
});

it("keeps old sessions and playback when switching fails, and unlocks retry", async () => {
  canvasAgentSession.update({ input: "保留草稿" });
  mocks.invoke.mockResolvedValueOnce({ current_account: "A" });
  await expect(changeSessionAccount("A", () => Promise.reject(new Error("切换失败")))).rejects.toThrow("切换失败");
  expect(mocks.invoke).toHaveBeenCalledWith("read_account_info");
  expect(isAccountTransitioning()).toBe(false);
  expect(canvasAgentSession.getSnapshot().input).toBe("保留草稿");
  expect(mocks.releaseWorkspace).not.toHaveBeenCalled();
  await changeSessionAccount("A", () => Promise.resolve());
  expect(mocks.releaseWorkspace).toHaveBeenCalledOnce();
});

it.each(["changed", "unavailable"])("drops old drafts if a failed switch leaves the owner %s", async (outcome) => {
  canvasAgentSession.update({ input: "旧草稿" });
  if (outcome === "changed") mocks.invoke.mockResolvedValueOnce({ current_account: "B" });
  else mocks.invoke.mockRejectedValueOnce(new Error("read failure"));
  await expect(changeSessionAccount("A", async () => { throw new Error("original error"); })).rejects.toThrow("original error");
  expect(canvasAgentSession.getSnapshot().input).toBe("");
  expect(mocks.releaseWorkspace).toHaveBeenCalledOnce();
});
