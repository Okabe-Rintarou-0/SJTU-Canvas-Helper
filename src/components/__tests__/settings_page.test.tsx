import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PropsWithChildren } from "react";
import SettingsPage from "../../page/settings";
import type { AppConfig } from "../../lib/model";
import { MemoryRouter, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), getConfig: vi.fn(), saveConfig: vi.fn(), dispatch: vi.fn(), open: vi.fn(),
  validatePath: vi.fn(), changeAccount: vi.fn(async (_previous: string, action: () => Promise<unknown>) => action()),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), open: vi.fn(), destroy: vi.fn() },
  showQRCode: vi.fn(),
  writeClipboard: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("../../lib/config", () => ({ getConfig: mocks.getConfig, saveConfig: mocks.saveConfig, updateConfig: (data: unknown) => data }));
vi.mock("../../lib/hooks", () => ({ useConfigDispatch: () => mocks.dispatch, useCourses: () => ({ data: [] }),
  useQRCode: () => ({ qrcode: null, showQRCode: mocks.showQRCode, refreshQRCode: vi.fn(), loading: false, error: "测试二维码" }) }));
vi.mock("../../lib/utils", () => ({ consoleLog: vi.fn(), savePathValidator: mocks.validatePath }));
vi.mock("../../lib/account_sessions", () => ({ changeSessionAccount: mocks.changeAccount }));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.message, null] }));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../log_modal", () => ({ default: ({ onClose }: { onClose: () => void }) => <div role="dialog" aria-label="日志与反馈"><button onClick={onClose}>关闭日志</button></div> }));
vi.mock("react-json-view-ts", () => ({ default: ({ src }: { src: unknown }) => <pre>{JSON.stringify(src)}</pre> }));

let config: AppConfig;
beforeEach(() => {
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(navigator, "clipboard", { value: { writeText: mocks.writeClipboard }, configurable: true });
  mocks.writeClipboard.mockResolvedValue(undefined);
  config = {
    token: "test-token", account_type: "Default", save_path: "D:\\Downloads", serve_as_plaintext: "md,txt",
    oauth_consumer_key: "", ja_auth_cookie: "", video_cookies: "", proxy_port: 3030,
    course_assignment_file_bindings: {}, show_alert_map: {}, llm_api_key: "", llm_base_url: "https://example.com/v1",
    llm_model: "test-model", llm_temperature: null, llm_api_keys: [], llm_active_api_key: "",
    theme: "light", color_primary: "#00b96b", compact_mode: false, mcp_enabled: false, mcp_port: 3100, debug_mode: false,
  };
  mocks.getConfig.mockImplementation(async () => structuredClone(config));
  mocks.saveConfig.mockResolvedValue(undefined);
  mocks.validatePath.mockResolvedValue(undefined);
  mocks.open.mockResolvedValue("D:\\Selected");
  mocks.invoke.mockImplementation(async (command: string, args?: { request?: { op: string } }) => {
    if (command === "list_accounts") return ["Default", "Study"];
    if (command === "read_account_info") return { current_account: "Default", all_accounts: ["Default", "Study"] };
    if (command === "check_extra_login_status") return true;
    if (command === "list_external_agents") return ["opencode", "codex", "grok-build"];
    if (command === "probe_external_agent") return { version: "1.0.0", protocolVersion: 1, error: null };
    if (command === "get_raw_config") return JSON.stringify({ theme: "light" });
    if (command === "test_token") return { name: "测试用户" };
    if (command === "downloaded_files") return { directory: config.save_path, files: [], totalBytes: 0, warnings: [], busy: false };
    if (command === "app_data") return args?.request?.op === "overview" ? { directory: "D:/应用数据", totalBytes: 0, categories: [] } : [];
  });
});
afterEach(cleanup);
async function openSettings() {
  render(<MemoryRouter><SettingsPage /></MemoryRouter>);
  await screen.findByRole("tab", { name: "账号与连接" });
}
function section(name: string) { fireEvent.click(screen.getByRole("tab", { name })); }
function save() { fireEvent.click(screen.getByRole("button", { name: "保存全部设置" })); }

it("saves external Agent availability independently for each provider", async () => {
  await openSettings();
  section("AI 与模型");
  const opencode = screen.getByRole("switch", { name: "OpenCode" });
  const codex = screen.getByRole("switch", { name: "Codex CLI" });
  const grok = screen.getByRole("switch", { name: "Grok Build" });
  await waitFor(() => expect(opencode).toBeEnabled());
  expect(opencode).toBeChecked();
  expect(codex).toBeChecked();
  expect(grok).not.toBeChecked();
  expect(screen.getByRole("switch", { name: "Claude Code CLI" })).toBeDisabled();
  expect(screen.getByText("所有设置已同步")).toBeVisible();
  fireEvent.click(codex);
  expect(screen.getByText("修改尚未保存")).toBeVisible();
  fireEvent.click(codex);
  await waitFor(() => expect(screen.getByText("所有设置已同步")).toBeVisible());
  fireEvent.click(opencode);
  fireEvent.click(grok);
  await waitFor(() => expect(grok).toBeChecked());
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
    disabled_external_agents: ["opencode"],
    enabled_additional_external_agents: ["grok-build"],
  })));
  expect(codex).toBeChecked();
});

it("shows the installed Agent version and leaves an incompatible Agent disabled", async () => {
  await openSettings();
  section("AI 与模型");
  const grok = screen.getByRole("switch", { name: "Grok Build" });
  await waitFor(() => expect(grok).toBeEnabled());
  mocks.invoke.mockResolvedValueOnce({ version: "0.9.0", protocolVersion: 2, error: "未协商到 ACP v1。" });
  fireEvent.click(grok);
  expect(await screen.findByText(/0\.9\.0.*未协商到 ACP v1/)).toBeVisible();
  expect(grok).not.toBeChecked();
  expect(screen.getByText("所有设置已同步")).toBeVisible();
});

it("defaults automatic conversation titles on and saves when switched off", async () => {
  await openSettings();
  section("AI 与模型");
  const toggle = screen.getByRole("switch", { name: "自动生成会话标题" });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
    agent_auto_title: false,
  })));
});

it("defaults recording topics and campus schedule off and saves the experiment settings", async () => {
  await openSettings();
  section("高级与实验");
  const toggle = screen.getByRole("switch", { name: "生成课堂主题" });
  const campus = screen.getByRole("switch", { name: "日程管理中显示课表和考试" });
  expect(toggle).not.toBeChecked();
  expect(campus).not.toBeChecked();
  fireEvent.click(toggle);
  fireEvent.click(campus);
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
    experimental_video_topics: true,
    experimental_campus_schedule: true,
  })));
});

it("defaults to the original video UI and persists both choices from appearance settings", async () => {
  await openSettings();
  section("界面偏好");
  const toggle = screen.getByRole("switch", { name: "使用新版视频工作台" });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  section("账号与连接");
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ video_workspace_v2: true })));
  section("界面偏好");
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ video_workspace_v2: false })));
});

it("defaults to Canvas previews and persists both preview modes", async () => {
  await openSettings();
  section("界面偏好");
  expect(screen.getByRole("combobox", { name: "文件预览方式" })).toHaveTextContent("支持的类型使用 Canvas");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "文件预览方式" }));
  fireEvent.click(await screen.findByRole("option", { name: "全部内联预览" }));
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  section("账号与连接");
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ file_preview_mode: "inline" })));
  section("界面偏好");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "文件预览方式" }));
  fireEvent.click(await screen.findByRole("option", { name: "支持的类型使用 Canvas" }));
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ file_preview_mode: "canvas" })));
});

it("previews the current release without changing the upgrade baseline or saving drafts", async () => {
  const key = "sjtu-canvas-helper:update-notice:last-run-version";
  localStorage.setItem(key, "3.0.11");
  try {
    await openSettings();
    fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "draft-token" } });
    section("工具与诊断");
    fireEvent.click(screen.getByRole("button", { name: "预览更新提示" }));
    const dialog = await screen.findByRole("dialog", { name: "更新成功" });
    expect(dialog).not.toHaveTextContent("v3.0.11");
    fireEvent.click(within(dialog).getByRole("button", { name: "开始使用" }));
    expect(localStorage.getItem(key)).toBe("3.0.11");
    expect(mocks.saveConfig).not.toHaveBeenCalled();
    section("账号与连接");
    expect(screen.getByLabelText("Canvas Token")).toHaveValue("draft-token");
  } finally {
    localStorage.removeItem(key);
  }
});

it("offers a setup debugging entry and protects unsaved settings", async () => {
  function CurrentPath() { return <div>路径：{useLocation().pathname}</div>; }
  render(<MemoryRouter initialEntries={["/settings"]}><SettingsPage /><CurrentPath /></MemoryRouter>);
  await screen.findByRole("tab", { name: "账号与连接" });
  section("工具与诊断");
  const launch = screen.getByRole("link", { name: "预览配置向导" });
  expect(launch).not.toHaveAttribute("aria-disabled", "true");
  section("账号与连接");
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "draft-token" } });
  section("工具与诊断");
  expect(launch).toHaveAttribute("aria-disabled", "true");
  save();
  await waitFor(() => expect(launch).not.toHaveAttribute("aria-disabled", "true"));
  fireEvent.click(launch);
  expect(screen.getByText("路径：/setup")).toBeVisible();
});

it("keeps the footer save status across categories and failed saves, then clears it on success", async () => {
  await openSettings();
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "updated-token" } });
  const reminder = screen.getByText("修改尚未保存");
  section("高级与实验");
  expect(screen.getByText("当前账号：Default")).toBeVisible();
  expect(reminder).toBeVisible();
  mocks.saveConfig.mockRejectedValueOnce("保存失败");
  save();
  await waitFor(() => expect(mocks.message.error).toHaveBeenCalledWith("保存失败"));
  expect(reminder).toBeVisible();
  save();
  await waitFor(() => expect(screen.queryByText("修改尚未保存")).not.toBeInTheDocument());
  expect(screen.getByText("所有设置已同步")).toBeVisible();
});

it("opens and focuses the playback proxy setting from a playback error link", async () => {
  render(<MemoryRouter initialEntries={["/settings?focus=proxy-port"]}><SettingsPage /></MemoryRouter>);
  const port = await screen.findByLabelText("播放代理端口");
  expect(port).toBeVisible();
  expect(screen.getByRole("tab", { name: "高级与实验" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(port).toHaveFocus());
  expect(port).toHaveValue(3030);
  fireEvent.change(port, { target: { value: "3031" } });
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ proxy_port: 3031 })));
});

it("focuses the PPT cleanup switch from the download settings link", async () => {
  render(<MemoryRouter initialEntries={["/settings?focus=ppt-cleanup"]}><SettingsPage /></MemoryRouter>);
  const cleanupSwitch = await screen.findByRole("switch", { name: "导出 PPT 时去除无用页面" });
  expect(screen.getByText("导出 PPT 时去除无用页面")).toBeVisible();
  await waitFor(() => expect(cleanupSwitch).toHaveFocus());
});

it("opens the external Agent settings from the Agents page link", async () => {
  render(<MemoryRouter initialEntries={["/settings?section=ai"]}><SettingsPage /></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "外部 Agent" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "AI 与模型" })).toHaveAttribute("aria-selected", "true");
});

it("rejects empty, out-of-range and fractional playback ports before saving", async () => {
  await openSettings();
  section("高级与实验");
  const port = screen.getByLabelText("播放代理端口");
  for (const value of ["", "0", "-1", "65536", "3030.5"]) {
    fireEvent.change(port, { target: { value } });
    section("工具与诊断");
    save();
    await waitFor(() => expect(screen.getByRole("tab", { name: "高级与实验" })).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByText("请输入 1–65535 之间的整数端口。")).toBeVisible();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
  }
  fireEvent.change(port, { target: { value: "65535" } });
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ proxy_port: 65535 })));
});

it("opens token instructions for the selected Canvas and returns to the draft", async () => {
  await openSettings();
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "draft-token" } });
  fireEvent.click(screen.getByRole("button", { name: "获取 Canvas Token" }));
  let guide = within(screen.getByRole("dialog", { name: "获取 Canvas Token" }));
  expect(guide.getByRole("link", { name: "打开 Canvas 个人设置" })).toHaveAttribute("href", "https://oc.sjtu.edu.cn/profile/settings");
  expect(guide.getByText("点击“创建新访问许可证”")).toBeVisible();
  expect(guide.getByText("填写用途并生成 Token")).toBeVisible();
  expect(guide.getByText("复制 Token，返回应用填写")).toBeVisible();
  fireEvent.click(guide.getByRole("button", { name: "返回填写 Token" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByLabelText("Canvas Token")).toHaveFocus());
  expect(screen.getByLabelText("Canvas Token")).toHaveValue("draft-token");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "账号类型" }));
  fireEvent.click(await screen.findByRole("option", { name: "密院" }));
  fireEvent.click(screen.getByRole("button", { name: "获取 Canvas Token" }));
  guide = within(screen.getByRole("dialog", { name: "获取 Canvas Token" }));
  expect(guide.getByRole("link", { name: "打开 Canvas 个人设置" })).toHaveAttribute("href", "https://jicanvas.com/profile/settings");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
});

it("links to the full-window setup guide from diagnostics", async () => {
  await openSettings();
  section("工具与诊断");
  expect(screen.getByRole("link", { name: "预览配置向导" })).toHaveAttribute("href", "/setup");
  expect(mocks.saveConfig).not.toHaveBeenCalled();
});

it("keeps token help available without the old first-run dialog", async () => {
  config.token = "";
  render(<MemoryRouter><SettingsPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "获取 Canvas Token" }));
  const guide = within(screen.getByRole("dialog", { name: "获取 Canvas Token" }));
  expect(guide.getByText("点击“创建新访问许可证”")).toBeVisible();
});

it("keeps edits across categories and saves all categories together", async () => {
  await openSettings();
  expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "updated-token" } });
  section("界面偏好");
  expect(screen.getByLabelText("Canvas Token")).not.toBeVisible();
  fireEvent.change(screen.getByLabelText("主色调"), { target: { value: "#336699" } });
  section("高级与实验");
  fireEvent.click(screen.getByRole("switch", { name: "使用任务中心替代页面任务列表" }));
  section("账号与连接");
  expect(screen.getByLabelText("Canvas Token")).toHaveValue("updated-token");
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ token: "updated-token", color_primary: "#336699", experimental_task_center_only: true })));
  await waitFor(() => expect(screen.getByText("所有设置已同步")).toBeVisible());
});

it("applies a completed color selection once and saves the default color with other edits", async () => {
  config.color_primary = "#336699";
  await openSettings();
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "draft-token" } });
  section("界面偏好");
  const picker = screen.getByLabelText("选择主色");
  fireEvent.input(picker, { target: { value: "#ff0000" } });
  fireEvent.input(picker, { target: { value: "#123456" } });
  expect(mocks.dispatch).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { value: "#123456" } });
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ color_primary: "#123456", token: "draft-token" }));
  fireEvent.click(screen.getByRole("button", { name: "恢复默认主色调" }));
  expect(screen.getByLabelText("主色调")).toHaveValue("#00b96b");
  expect(screen.getByText("修改尚未保存")).toBeVisible();
  expect(mocks.saveConfig).not.toHaveBeenCalled();
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ color_primary: "#00b96b", token: "draft-token" })));
  await waitFor(() => expect(screen.getByText("所有设置已同步")).toBeVisible());
});

it("restores the saved theme when leaving after an unsaved color reset", async () => {
  config.color_primary = "#336699";
  const { unmount } = render(<MemoryRouter><SettingsPage /></MemoryRouter>);
  await screen.findByRole("tab", { name: "界面偏好" });
  section("界面偏好");
  fireEvent.click(screen.getByRole("button", { name: "恢复默认主色调" }));
  expect(mocks.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ color_primary: "#00b96b" }));
  unmount();
  expect(mocks.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ color_primary: "#336699" }));
});

it("returns to the invalid category when saving from another category", async () => {
  await openSettings();
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "" } });
  section("工具与诊断"); save();
  expect(await screen.findByText("请输入有效的 Canvas Token。")).toBeVisible();
  expect(screen.getByRole("tab", { name: "账号与连接" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText("Canvas Token")).toHaveFocus();
  expect(mocks.saveConfig).not.toHaveBeenCalled();
});

it("warns about unusual token lengths without blocking testing or saving", async () => {
  await openSettings();
  const token = screen.getByLabelText("Canvas Token");
  const warning = /Token 长度不是 64 位/;
  expect(screen.getByText(warning)).toBeVisible();
  fireEvent.change(token, { target: { value: "a".repeat(64) } });
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  fireEvent.change(token, { target: { value: "a".repeat(65) } });
  expect(screen.getByText(warning)).toBeVisible();
  fireEvent.change(token, { target: { value: "short" } });
  fireEvent.click(screen.getByRole("button", { name: "测试 Canvas Token" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("test_token", { token: "short" }));
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ token: "short" })));
});

it("retains token visibility, token test, folder selection and account creation", async () => {
  await openSettings();
  expect(within(screen.getByRole("group", { name: "Canvas Token 与校验" })).getByRole("button", { name: "测试 Canvas Token" })).toBeVisible();
  expect(within(screen.getByRole("group", { name: "额外登录状态与检查" })).getByText("额外登录已连接")).toBeVisible();
  expect(screen.getByLabelText("Canvas Token")).toHaveAttribute("type", "password");
  fireEvent.click(screen.getByRole("button", { name: "显示 Token" }));
  expect(screen.getByLabelText("Canvas Token")).toHaveAttribute("type", "text");
  fireEvent.click(screen.getByRole("button", { name: "测试 Canvas Token" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("test_token", { token: "test-token" }));
  expect(await screen.findByText("Token 校验通过，已连接到 测试用户 的 Canvas。")).toBeVisible();
  section("存储与数据");
  fireEvent.click(screen.getByRole("button", { name: "选择目录" }));
  await waitFor(() => expect(screen.getByLabelText("下载保存目录")).toHaveValue("D:\\Selected"));
  section("账号与连接");
  expect(screen.getByRole("button", { name: "删除当前账号" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "新建账号" }));
  fireEvent.change(screen.getByLabelText("新账号名称"), { target: { value: "Research" } });
  fireEvent.click(screen.getByRole("button", { name: "创建账号" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("create_account", { account: "Research" }));
  await screen.findByRole("combobox", { name: "选择账号" });
});

it("keeps an extra login saved while the settings form was open", async () => {
  await openSettings();
  config.ja_auth_cookie = "new-login";
  fireEvent.change(screen.getByLabelText("Canvas Token"), { target: { value: "edited-token" } });
  save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
    token: "edited-token", ja_auth_cookie: "new-login",
  })));
});

it("retains API Key creation, editing and removal", async () => {
  await openSettings(); section("AI 与模型");
  fireEvent.click(screen.getByRole("button", { name: "添加 Key" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "Test provider" } });
  fireEvent.change(dialog.getByLabelText("API Key"), { target: { value: "test-key" } });
  fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: "https://example.com/v1" } });
  fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "test-model" } });
  fireEvent.click(dialog.getByRole("button", { name: "添加" }));
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ llm_active_api_key: "Test provider", llm_api_key: "test-key" })));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const name = screen.getByLabelText("名称");
  fireEvent.change(name, { target: { value: "Renamed" } }); fireEvent.blur(name);
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ llm_active_api_key: "Renamed" })));
  await screen.findByText("所有设置已同步");
  section("界面偏好"); section("AI 与模型");
  expect(screen.getByLabelText("名称")).toHaveValue("Renamed");
  fireEvent.click(screen.getByRole("button", { name: "删除此 Key" })); save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ llm_api_keys: [], llm_active_api_key: "", llm_api_key: "" })));
}, 15000);

it("shows every category after repeated switches and recovers a failed config preview", async () => {
  await openSettings();
  const token = screen.getByLabelText("Canvas Token");
  for (const [tab, heading] of [
    ["AI 与模型", "AI 与模型"], ["工具与诊断", "实用工具"], ["高级与实验", "高级选项"],
    ["工具与诊断", "实用工具"], ["界面偏好", "界面偏好"], ["账号与连接", "账号设置"], ["工具与诊断", "实用工具"],
  ]) {
    section(tab);
    const panels = screen.getAllByRole("tabpanel");
    expect(panels).toHaveLength(1);
    expect(panels[0]).toHaveStyle({ display: "block" });
    expect(within(panels[0]).getByRole("heading", { name: heading })).toBeVisible();
  }
  expect(screen.getByLabelText("Canvas Token")).toBe(token);
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", behavior: "instant" });
  const invoke = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command: string, ...args: unknown[]) => command === "get_raw_config" ? Promise.reject("无法读取文件") : invoke(command, ...args));
  fireEvent.click(screen.getByRole("button", { name: "加载原始配置" }));
  expect(screen.getByRole("button", { name: "加载中…" })).toBeDisabled();
  expect(await screen.findByText("无法加载配置：无法读取文件")).toBeVisible();
  expect(screen.getByRole("button", { name: "打开配置目录" })).toBeVisible();
  mocks.invoke.mockImplementation(invoke);
  fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
  expect(await screen.findByText('{"theme":"light"}')).toBeVisible();
}, 15000);

it("retains MCP settings, raw config preview and diagnostic tools", async () => {
  await openSettings(); section("高级与实验");
  expect(screen.getByLabelText("MCP 端口")).toBeDisabled();
  fireEvent.click(screen.getByRole("switch", { name: "启用 MCP Server" }));
  fireEvent.change(screen.getByLabelText("MCP 端口"), { target: { value: "3200" } });
  const connectionText = (screen.getByLabelText("MCP 连接配置") as HTMLTextAreaElement).value;
  expect(connectionText).toContain('"type": "streamable-http"');
  expect(connectionText).toContain("http://localhost:3200");
  fireEvent.click(screen.getByRole("button", { name: "复制配置" }));
  expect(mocks.writeClipboard).toHaveBeenCalledWith(connectionText);
  fireEvent.click(screen.getByRole("switch", { name: "启用 Debug 模式" })); save();
  await waitFor(() => expect(mocks.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ mcp_enabled: true, mcp_port: 3200, debug_mode: true })));
  section("工具与诊断");
  fireEvent.click(screen.getByRole("button", { name: "打开配置目录" }));
  expect(mocks.invoke).toHaveBeenCalledWith("open_config_dir");
  fireEvent.click(screen.getByRole("button", { name: "日志与反馈" }));
  expect(screen.getByRole("dialog", { name: "日志与反馈" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭日志" }));
  fireEvent.click(screen.getByRole("button", { name: "加载原始配置" }));
  expect(await screen.findByText('{"theme":"light"}')).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "隐藏原始配置" }));
  expect(screen.queryByText('{"theme":"light"}')).not.toBeInTheDocument();
}, 15000);

it("can switch existing accounts and recover an unavailable extra login", async () => {
  const invoke = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command: string, ...args: unknown[]) => command === "check_extra_login_status" ? Promise.resolve(false) : invoke(command, ...args));
  await openSettings();
  expect(await screen.findByText("扫码完成额外登录")).toBeVisible();
  expect(mocks.showQRCode).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重新获取二维码" }));
  expect(mocks.showQRCode).toHaveBeenCalledTimes(2);
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "选择账号" }));
  fireEvent.click(await screen.findByRole("option", { name: "Study" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("switch_account", { account: "Study" }));
  expect(mocks.changeAccount).toHaveBeenCalledWith("Default", expect.any(Function));
}, 15000);
