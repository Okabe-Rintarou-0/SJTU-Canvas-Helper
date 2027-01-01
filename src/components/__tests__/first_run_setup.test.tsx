import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import FirstRunSetupGate from "../first_run_setup_gate";
import { FirstRunSetup } from "../first_run_setup";
import type { AccountInfo, AppConfig } from "../../lib/model";
import { runAccountTransition } from "../../lib/account_transition";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), getConfig: vi.fn(), saveConfig: vi.fn(), open: vi.fn(), validatePath: vi.fn(), showQRCode: vi.fn(), qr: { qrcode: "", loading: false, error: "" }, onScanSuccess: undefined as undefined | (() => void), onSavingChange: undefined as undefined | ((saving: boolean) => void) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../lib/account_sessions", () => ({
  changeSessionAccount: (_previous: string, change: () => Promise<unknown>) => runAccountTransition(change, () => false, () => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("../../lib/config", () => ({ getConfig: mocks.getConfig, saveConfig: mocks.saveConfig }));
vi.mock("../../lib/utils", () => ({ savePathValidator: mocks.validatePath }));
let accounts: AccountInfo;
vi.mock("../../lib/hooks", () => ({
  useData: (_command: string, active: boolean) => ({ data: active ? accounts : undefined }),
  useQRCode: (options: { onScanSuccess: () => void; onSavingChange: (saving: boolean) => void }) => {
    mocks.onScanSuccess = options.onScanSuccess; mocks.onSavingChange = options.onSavingChange;
    return { ...mocks.qr, showQRCode: mocks.showQRCode, refreshQRCode: vi.fn() };
  },
}));

let config: AppConfig;
beforeEach(() => {
  vi.resetAllMocks();
  accounts = { current_account: "Default", all_accounts: ["Default"] };
  config = { token: "", account_type: "Default", save_path: "", ja_auth_cookie: "", disabled_external_agents: ["opencode", "codex"] } as AppConfig;
  mocks.getConfig.mockImplementation(async () => structuredClone(config));
  mocks.saveConfig.mockImplementation(async (next: AppConfig) => { config = structuredClone(next); });
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "test_token") return { name: "测试同学" };
    if (command === "list_external_agents") return ["codex", "grok-build"];
    return false;
  });
  mocks.validatePath.mockResolvedValue(undefined);
  mocks.open.mockResolvedValue("D:\\Courses");
  mocks.qr = { qrcode: "", loading: false, error: "" };
});
afterEach(cleanup);

function RouteContent() { return <div>当前页面：{useLocation().pathname}</div>; }
function renderGate() { return render(<MemoryRouter initialEntries={["/video"]}><FirstRunSetupGate><RouteContent /></FirstRunSetupGate></MemoryRouter>); }
async function connect() {
  fireEvent.change(await screen.findByLabelText("Canvas Token"), { target: { value: "  valid-token  " } });
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));
  await screen.findByRole("heading", { name: "给课程资料一个固定位置" });
}
async function saveBasics() {
  await connect();
  fireEvent.click(screen.getByRole("button", { name: "选择目录" }));
  await waitFor(() => expect(screen.getByLabelText("下载保存目录")).toHaveValue("D:\\Courses"));
  fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
  await screen.findByRole("heading", { name: "按需连接额外登录态" });
}

it("warns about unusual token lengths without blocking verification", async () => {
  renderGate();
  const token = await screen.findByLabelText("Canvas Token");
  const warning = /Token 长度不是 64 位/;
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  fireEvent.change(token, { target: { value: "a".repeat(64) } });
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  fireEvent.change(token, { target: { value: "a".repeat(65) } });
  expect(screen.getByText(warning)).toBeVisible();
  fireEvent.change(token, { target: { value: "short" } });
  expect(screen.getByText(warning)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));
  await screen.findByRole("heading", { name: "给课程资料一个固定位置" });
  expect(mocks.invoke).toHaveBeenCalledWith("test_token", { token: "short", accountType: "Default" });
});

it("gates unconfigured pages, saves basics, allows skipping login and completes into files", async () => {
  renderGate();
  await screen.findByRole("main", { name: "首次配置向导" });
  expect(screen.queryByRole("combobox", { name: "当前账号" })).not.toBeInTheDocument();
  expect(screen.queryByText("当前页面：/video")).not.toBeInTheDocument();
  await saveBasics();
  expect(mocks.invoke).toHaveBeenCalledWith("test_token", { token: "valid-token", accountType: "Default" });
  expect(config).toMatchObject({ token: "valid-token", save_path: "D:\\Courses", onboarding_completed: false });
  expect(mocks.showQRCode).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "跳过，稍后配置" }));
  expect(screen.getByRole("heading", { name: "配置 AI 模型" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: "从交我办导入致远一号" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "跳过 AI 配置" }));
  await screen.findByText("检测到 2 个外部 Agent");
  expect(screen.getByRole("switch", { name: "Codex CLI" })).toBeChecked();
  expect(screen.getByRole("switch", { name: "Grok Build" })).not.toBeChecked();
  expect(screen.getByRole("switch", { name: "OpenCode" })).toBeDisabled();
  expect(mocks.invoke).not.toHaveBeenCalledWith("probe_external_agent", expect.anything());
  expect(config.disabled_external_agents).toEqual(["opencode", "codex"]);
  let finishProbe!: (result: unknown) => void;
  mocks.invoke.mockImplementationOnce(() => new Promise((resolve) => { finishProbe = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "确认并继续" }));
  expect(screen.getByRole("button", { name: "正在检查连接…" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "跳过外部 Agent" }));
  await act(async () => finishProbe({ version: "1.0.0", protocolVersion: null, error: null }));
  expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "准备好了，开始探索吧" })).toHaveFocus();
  expect(screen.getByText("AI 学习助手")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "开始使用" }));
  await screen.findByText("当前页面：/files");
  expect(config.onboarding_completed).toBe(true);
  expect(config.disabled_external_agents).toEqual(["opencode", "codex"]);
  cleanup();
  renderGate();
  await screen.findByText("当前页面：/video");
});

it("does not force existing accounts through setup and retries configuration read errors", async () => {
  config.token = "existing-token";
  mocks.getConfig.mockRejectedValueOnce(new Error("read failed"));
  renderGate();
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  await screen.findByText("当前页面：/video");
  expect(screen.queryByRole("main")).not.toBeInTheDocument();
});

it("hides the old workspace and lets someone return from an unfinished account without signing in", async () => {
  config.token = "configured";
  renderGate();
  await screen.findByText("当前页面：/video");
  let finish!: () => void;
  let changing!: Promise<void>;
  act(() => {
    changing = runAccountTransition(() => new Promise<void>((resolve) => { finish = resolve; }), () => false, () => {});
  });
  expect(screen.queryByText("当前页面：/video")).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("正在切换账号");
  config.token = "";
  accounts = { current_account: "Study", all_accounts: ["Default", "Study"] };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "switch_account") config.token = "configured";
  });
  await act(async () => { finish(); await changing; });
  await screen.findByRole("main", { name: "首次配置向导" });
  expect(screen.getByLabelText("Canvas Token")).toHaveValue("");
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: "当前账号" }));
  fireEvent.click(await screen.findByRole("option", { name: "Default" }));
  await screen.findByText("当前页面：/video");
  expect(mocks.invoke).toHaveBeenCalledWith("switch_account", { account: "Default" });
  expect(mocks.saveConfig).not.toHaveBeenCalled();
});

it("reopens from setup with the latest saved config and exits without saving", async () => {
  config.token = "existing-token";
  render(<MemoryRouter initialEntries={["/settings"]}>
    <Link to="/setup">调试向导</Link>
    <FirstRunSetupGate><RouteContent /></FirstRunSetupGate>
  </MemoryRouter>);
  await screen.findByText("当前页面：/settings");
  config.token = "latest-token";
  fireEvent.click(screen.getByRole("link", { name: "调试向导" }));
  await waitFor(() => expect(screen.getByLabelText("Canvas Token")).toHaveValue("latest-token"));
  fireEvent.click(screen.getByRole("button", { name: "返回设置" }));
  await screen.findByText("当前页面：/settings");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  expect(config.onboarding_completed).toBeUndefined();
});

it("does not mark a replayed account as incomplete when saving basics", async () => {
  config.token = "existing-token";
  render(<MemoryRouter initialEntries={["/setup"]}><FirstRunSetupGate><RouteContent /></FirstRunSetupGate></MemoryRouter>);
  await saveBasics();
  expect(config.onboarding_completed).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "返回设置" }));
  await screen.findByText("当前页面：/settings");
});

it("tests the selected Canvas, blocks invalid credentials and retains the draft", async () => {
  renderGate();
  await screen.findByLabelText("Canvas Token");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "账号类型" }));
  fireEvent.click(await screen.findByRole("option", { name: "密院 Canvas" }));
  expect(screen.getByRole("link", { name: "打开 Canvas 个人设置" })).toHaveAttribute("href", "https://jicanvas.com/profile/settings");
  mocks.invoke.mockRejectedValueOnce(new Error("bad token"));
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "ji-token" } });
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));
  await screen.findByText("连接失败，请检查 Token、所选账号类型及网络后重试。");
  expect(screen.getByLabelText("Canvas Token")).toHaveValue("ji-token");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));
  await screen.findByLabelText("下载保存目录");
  expect(mocks.invoke).toHaveBeenLastCalledWith("test_token", { token: "ji-token", accountType: "JI" });
});

it("blocks empty tokens and invalid paths, and retries failed saves without losing input", async () => {
  renderGate();
  fireEvent.click(await screen.findByRole("button", { name: "验证并继续" }));
  expect(screen.getByText("请填写 Canvas Token。")).toBeVisible();
  expect(mocks.invoke).not.toHaveBeenCalled();
  await connect();
  fireEvent.change(screen.getByLabelText("下载保存目录"), { target: { value: "D:\\Missing" } });
  mocks.validatePath.mockRejectedValueOnce(new Error("missing folder"));
  fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
  await screen.findByText("请选择一个已存在的下载目录。");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("下载保存目录"), { target: { value: "D:\\Retry" } });
  mocks.saveConfig.mockRejectedValueOnce(new Error("disk full"));
  fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
  await screen.findByText("设置未能保存，请重试。你的填写内容仍保留在此页。");
  expect(screen.getByLabelText("下载保存目录")).toHaveValue("D:\\Retry");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
  await screen.findByRole("heading", { name: "按需连接额外登录态" });
});

it("resumes pending setup, handles QR failure and preserves the saved cookie on completion", async () => {
  config = { ...config, token: "saved-token", save_path: "D:\\Courses", onboarding_completed: false };
  mocks.qr.error = "二维码获取失败";
  const onComplete = vi.fn();
  render(<FirstRunSetup initialConfig={config} onComplete={onComplete} />);
  fireEvent.click(await screen.findByRole("button", { name: "扫码连接额外登录态" }));
  await waitFor(() => expect(mocks.showQRCode).toHaveBeenCalledTimes(1));
  expect(screen.getByText("二维码获取失败")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重新获取二维码" }));
  expect(mocks.showQRCode).toHaveBeenCalledTimes(2);
  // Simulate the shared QR hook saving the cookie before notifying the wizard.
  config.ja_auth_cookie = "saved-cookie";
  act(() => mocks.onSavingChange?.(true));
  expect(screen.getByRole("button", { name: "正在保存登录态…" })).toBeDisabled();
  act(() => { mocks.onScanSuccess?.(); mocks.onSavingChange?.(false); });
  await screen.findByText("额外登录态已连接，可以继续。");
  fireEvent.click(screen.getByRole("button", { name: "继续" }));
  fireEvent.click(screen.getByRole("button", { name: "跳过 AI 配置" }));
  await screen.findByText("检测到 2 个外部 Agent");
  fireEvent.click(screen.getByRole("button", { name: "跳过外部 Agent" }));
  mocks.saveConfig.mockRejectedValueOnce(new Error("write failed"));
  fireEvent.click(screen.getByRole("button", { name: "开始使用" }));
  await screen.findByText("设置未能保存，请重试。你的填写内容仍保留在此页。");
  expect(onComplete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "开始使用" }));
  await waitFor(() => expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ ja_auth_cookie: "saved-cookie", onboarding_completed: true })));
});

it("imports only after consent and saves the masked model key", async () => {
  config = { ...config, token: "saved-token", save_path: "D:\\Courses", onboarding_completed: false,
    ja_auth_cookie: "mock-cookie", llm_api_keys: [{ name: "已有模型", key: "mock-existing", base_url: "https://existing.example.test/v1", model: "example" }],
    llm_active_api_key: "已有模型" };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "read_zhiyuan_api_key") return { status: "imported", key: "mock-issued-api-key" };
    if (command === "list_external_agents") return [];
    return true;
  });
  render(<FirstRunSetup initialConfig={config} onComplete={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "继续" }));
  const openImport = async () => fireEvent.click(await screen.findByRole("button", { name: "从交我办导入致远一号" }));
  await openImport();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(mocks.invoke.mock.calls.some(([command]) => command === "read_zhiyuan_api_key")).toBe(false);
  await openImport();
  fireEvent.click(screen.getByRole("button", { name: "同意并导入" }));
  await screen.findByText("已填入致远一号配置。选择「保存并继续」后生效。");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(mocks.invoke).toHaveBeenCalledWith("read_zhiyuan_api_key");
  expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "password");
  expect(screen.getByLabelText("API Key")).toHaveValue("mock-issued-api-key");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
  await screen.findByText("检测到 0 个外部 Agent");
  expect(config).toMatchObject({
    llm_active_api_key: "交大致远一号", llm_api_key: "mock-issued-api-key",
    llm_base_url: "https://models.sjtu.edu.cn/api/v1", llm_model: "deepseek-reasoner",
    ja_auth_cookie: "mock-cookie",
  });
  expect(config.llm_api_keys.map((entry) => entry.name)).toEqual(["已有模型", "交大致远一号"]);
});

it("only saves requested Agent preferences after compatible connections are confirmed", async () => {
  config = { ...config, token: "saved-token", save_path: "D:\\Courses", onboarding_completed: false,
    disabled_external_agents: ["codex"] };
  const invoke = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation(async (command: string, args?: { provider: string }) => {
    if (command === "probe_external_agent") return args?.provider === "grok-build"
      ? { version: "0.9.0", protocolVersion: 2, error: "未协商到 ACP v1。" }
      : { version: "1.0.0", protocolVersion: null, error: null };
    return invoke(command);
  });
  render(<FirstRunSetup initialConfig={config} onComplete={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "跳过，稍后配置" }));
  fireEvent.click(screen.getByRole("button", { name: "跳过 AI 配置" }));
  await screen.findByText("检测到 2 个外部 Agent");
  const codex = screen.getByRole("switch", { name: "Codex CLI" });
  const grok = screen.getByRole("switch", { name: "Grok Build" });
  expect(codex).not.toBeChecked();
  fireEvent.click(codex);
  fireEvent.click(grok);
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认并继续" }));
  expect(await screen.findByText(/0\.9\.0.*未协商到 ACP v1/)).toBeVisible();
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  fireEvent.click(grok);
  fireEvent.click(screen.getByRole("button", { name: "确认并继续" }));
  await screen.findByRole("heading", { name: "准备好了，开始探索吧" });
  expect(config.disabled_external_agents).toEqual([]);
  expect(config.enabled_additional_external_agents).toBeUndefined();
  expect(mocks.invoke).not.toHaveBeenCalledWith("probe_external_agent", { provider: "opencode" });
});
