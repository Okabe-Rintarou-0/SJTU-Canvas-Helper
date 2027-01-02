import { shortcuts } from "../lib/shortcuts";
import { RefreshIcon } from "../lib/action_icons";
import { defaultComposition } from "../lib/model";
import { CompositionEditor } from "../components/video_composition";
import { BookOpen, X } from "lucide-react";
import { usePageState } from "../lib/page_memory";
import { SettingToggle, SummaryPromptSetting, ThemeChoice } from "../components/settings_controls";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import PageActivity from "../components/page_activity";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import NewReleasesOutlinedIcon from "@mui/icons-material/NewReleasesOutlined";
import VisibilityOffRoundedIcon from "@mui/icons-material/VisibilityOffRounded";
import VisibilityRoundedIcon from "@mui/icons-material/VisibilityRounded";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { surfaceCardSx } from "../lib/styles";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import ReactJson from "react-json-view-ts";
import BasicLayout from "../components/layout";
import UpdateSuccessDialog from "../components/update_success_dialog";
import LogModal from "../components/log_modal";
import { CanvasModelSettings } from "../components/canvas_model_settings";
import PrimaryColorField, { DEFAULT_PRIMARY } from "../components/primary_color_field";
import CanvasTokenGuideDialog from "../components/canvas_token_guide";
import { changeSessionAccount } from "../lib/account_sessions";
import { useUpdateNotice } from "../lib/update_notice";
import { focusSetting } from "../lib/focus_setting";
import SettingsShell, { SettingsPanel, type SettingsSection } from "../components/settings_shell";
import NavigationPlacement from "../components/navigation_placement";
import AppDataSettings, { StorageLocation } from "../components/app_data_settings";
import DownloadedFilesSettings from "../components/downloaded_files_settings";
import ExternalAgentSettings from "../components/external_agent_settings";
import { LoginAlert } from "../components/login_alert";
import { getConfig, saveConfig, updateConfig } from "../lib/config";
import { useConfigDispatch } from "../lib/hooks";
import { normalizeLlmConfigForSettings } from "../lib/llm_config";
import { useAppMessage } from "../lib/message";
import { AccountInfo, AppConfig, LOG_LEVEL_INFO, User } from "../lib/model";
import { setExternalAgentEnabled, type ExternalAgentProvider } from "../lib/external_agents";
import { consoleLog, savePathValidator } from "../lib/utils";

type AccountMode = "create" | "select";

function settingsSnapshot(config: AppConfig) {
  const { disabled_external_agents, enabled_additional_external_agents, trusted_external_agents, ...settings } = config;
  return JSON.stringify({
    ...settings,
    trusted_external_agents: [...new Set(trusted_external_agents)].sort(),
    disabled_external_agents: [...new Set(disabled_external_agents)].sort(),
    enabled_additional_external_agents: [...new Set(enabled_additional_external_agents)].sort(),
  });
}

const settingTargets = [
  { focus: "proxy-port", section: "advanced", field: "proxy_port" },
  { focus: "ppt-cleanup", section: "advanced", field: "experimental_ppt_cleanup" },
  { focus: "mcp", section: "ai", field: "mcp_port" },
  { focus: "keys", section: "ai", field: "keys" },
  { focus: "external", section: "ai", field: "external" },
  { focus: "login", section: "account", field: "login" },
  { focus: "token", section: "account", field: "token" },
  { focus: "downloads", section: "storage", field: "save_path" },
  { focus: "text", section: "appearance", field: "serve_as_plaintext" },
] as const;

const DEFAULT_PROXY_PORT = 3030;
const MIN_LLM_TEMPERATURE = 0;
const MAX_LLM_TEMPERATURE = 2;
const LLM_TEMPERATURE_STEP = 0.1;

const cardSx = surfaceCardSx;

export default function SettingsPage() {
  const theme = useTheme();
  const location = useLocation();
  const settingsParams = new URLSearchParams(location.search);
  const focus = settingsParams.get("focus");
  const target = settingTargets.find(item => item.focus === focus);
  const section = settingsParams.get("section") === "media" ? "appearance" : settingsParams.get("section");
  const requestedSection = target?.section ?? (section === "appearance" || section === "ai" || section === "storage" || section === "tools" ? section : null);
  const [activeSection, setActiveSection] = usePageState<SettingsSection>("settings:section", () => requestedSection ?? "account");
  const dispatch = useConfigDispatch();
  const [messageApi, contextHolder] = useAppMessage();
  const tokenFieldRef = useRef<HTMLDivElement>(null);
  const savePathFieldRef = useRef<HTMLDivElement>(null);
  const mcpPortFieldRef = useRef<HTMLInputElement>(null);
  const proxyPortFieldRef = useRef<HTMLInputElement>(null);
  const latestFormDataRef = useRef<AppConfig | null>(null);
  const initialSnapshotRef = useRef<string>("");
  const [accounts, setAccounts] = useState<string[]>([]);
  const [accountMode, setAccountMode] = useState<AccountMode>("select");
  const [currentAccount, setCurrentAccount] = useState<string>("");
  const [rawConfig, setRawConfig] = useState<string>("");
  const [rawConfigLoading, setRawConfigLoading] = useState(false);
  const [rawConfigError, setRawConfigError] = useState("");
  const [testingToken, setTestingToken] = useState(false);
  const [tokenTestResult, setTokenTestResult] = useState<{ severity: "success" | "error"; text: string } | null>(null);
  const simulation = useUpdateNotice(true)?.simulation;
  const [showUpdatePreview, setShowUpdatePreview] = useState(false);
  const [showLogModal, setShowLogModal] = useState<boolean>(false);
  const [formData, setFormData] = useState<AppConfig | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<string>("");
  const [createAccountName, setCreateAccountName] = useState<string>("");
  const [showToken, setShowToken] = useState<boolean>(false);
  const [showTokenGuide, setShowTokenGuide] = useState(false);
  const [tokenError, setTokenError] = useState<string>("");
  const [savePathError, setSavePathError] = useState<string>("");
  const [manageDownloads, setManageDownloads] = useState(false);
  const [extraLoginReady, setExtraLoginReady] = useState<boolean | null>(null);
  const [relogin, setRelogin] = useState(false);
  const [loginSaving, setLoginSaving] = useState(false);
  const [checkingExtraLogin, setCheckingExtraLogin] = useState(true);

  useEffect(() => {
    if (activeSection !== "account" && activeSection !== "storage") return;
    const field = activeSection === "account" && tokenError ? tokenFieldRef.current
      : activeSection === "storage" && savePathError ? savePathFieldRef.current : null;
    field?.querySelector("input")?.focus();
  }, [activeSection, tokenError, savePathError]);

  const savedConfig = useMemo(() => initialSnapshot ? JSON.parse(initialSnapshot) as AppConfig : null, [initialSnapshot]);
  const dirty = useMemo(() => {
    if (!formData || !initialSnapshot) {
      return false;
    }
    return settingsSnapshot(formData) !== initialSnapshot;
  }, [formData, initialSnapshot]);

  const loading = !formData;
  const mcpPortError = formData?.mcp_enabled && (
    !Number.isInteger(formData.mcp_port) || formData.mcp_port < 1 || formData.mcp_port > 65535
      ? "请输入 1–65535 之间的整数端口。"
      : formData.mcp_port === formData.proxy_port ? "MCP 端口不能与播放代理端口相同。" : "");
  const proxyPortError = formData && (!Number.isInteger(formData.proxy_port) || formData.proxy_port < 1 || formData.proxy_port > 65535)
    ? "请输入 1–65535 之间的整数端口。" : "";

  useEffect(() => {
    if (requestedSection) setActiveSection(requestedSection);
  }, [requestedSection, location.key, setActiveSection]);

  const appliedLink = useRef<string>();
  useEffect(() => {
    if (loading || !target || activeSection !== target.section || appliedLink.current === location.key) return;
    appliedLink.current = location.key;
    const field = target.field === "mcp_port" && !formData.mcp_enabled ? "mcp_enabled" : target.field;
    focusSetting(activeSection, field);
  }, [activeSection, target, location.key, loading, formData]);

  useEffect(() => {
    if (activeSection === "advanced" && proxyPortError) proxyPortFieldRef.current?.focus();
    if (activeSection === "ai" && mcpPortError) mcpPortFieldRef.current?.focus();
  }, [activeSection, proxyPortError, mcpPortError]);

  const mcpConnectionText = useMemo(() => {
    if (!formData?.token) return "// 请先配置 Canvas Token 并保存";
    const config = { mcpServers: { "sjtu-canvas": {
      type: "streamable-http",
      url: `http://localhost:${formData.mcp_port ?? 3100}`,
    } } };
    return JSON.stringify(config, null, 2);
  }, [formData?.token, formData?.mcp_port]);

  const parsedRawConfig = useMemo(() => {
    if (!rawConfig) {
      return null;
    }

    try {
      return JSON.parse(rawConfig);
    } catch {
      return null;
    }
  }, [rawConfig]);

  const updateField = useCallback(
    <K extends keyof AppConfig>(key: K, value: AppConfig[K]) => {
      setFormData((prev) => {
        if (!prev) {
          return prev;
        }
        if (Object.is(prev[key], value)) return prev;
        const next = { ...prev, [key]: value };
        if (savedConfig && (key === "theme" || key === "color_primary" || key === "compact_mode")) {
          // Theme preview must not activate draft credentials or server settings.
          dispatch(updateConfig({
            ...savedConfig, theme: next.theme, color_primary: next.color_primary, compact_mode: next.compact_mode,
          }));
        }
        return next;
      });
    },
    [dispatch, savedConfig]
  );

  const toggleExternalAgent = (provider: ExternalAgentProvider, enabled: boolean) => {
    setFormData((previous) => previous && setExternalAgentEnabled(previous, provider, enabled));
  };

  const handlePrimaryColorChange = useCallback(
    (value: string) => updateField("color_primary", value),
    [updateField]
  );

  const handleLlmTemperatureChange = useCallback(
    (rawValue: string) => {
      if (!formData) {
        return;
      }
      if (!rawValue.trim()) {
        updateField("llm_temperature", null);
        return;
      }
      const parsedValue = Number(rawValue);
      if (Number.isNaN(parsedValue)) {
        return;
      }
      const clampedValue = Math.min(
        MAX_LLM_TEMPERATURE,
        Math.max(MIN_LLM_TEMPERATURE, parsedValue)
      );
      updateField("llm_temperature", Number(clampedValue.toFixed(1)));
    },
    [formData, updateField]
  );

  const checkExtraLoginStatus = useCallback(
    async (silent = false) => {
      setCheckingExtraLogin(true);
      consoleLog(LOG_LEVEL_INFO, "check_extra_login_status");
      try {
        const ok = (await invoke("check_extra_login_status")) as boolean;
        setExtraLoginReady(ok);
        if (!ok && !silent) {
          messageApi.warning("当前额外登录态不可用，请重新扫码。");
        }
        consoleLog(LOG_LEVEL_INFO, "check_extra_login_status", ok);
        return ok;
      } catch (error) {
        consoleLog(LOG_LEVEL_INFO, "check_extra_login_status", error);
        setExtraLoginReady(null);
        if (!silent) {
          messageApi.warning(`额外登录态检查失败：${error}`);
        }
        return false;
      } finally {
        setCheckingExtraLogin(false);
      }
    },
    [messageApi]
  );

  const initAccounts = async () => {
    const nextAccounts = (await invoke("list_accounts")) as string[];
    setAccounts(nextAccounts);
  };

  const initConfig = async () => {
    try {
      await initAccounts();
      const config = await getConfig(true);
      const accountInfo = (await invoke("read_account_info")) as AccountInfo;
      const normalizedConfig = normalizeLlmConfigForSettings({
        ...config,
        theme: config.theme ?? "light",
        compact_mode: config.compact_mode ?? false,
        file_preview_mode: config.file_preview_mode ?? "inline",
        video_workspace_v2: config.video_workspace_v2 ?? false,
        agent_auto_title: config.agent_auto_title ?? true,
        experimental_ppt_cleanup: config.experimental_ppt_cleanup ?? false,
        experimental_video_topics: config.experimental_video_topics ?? true,
        experimental_campus_schedule: config.experimental_campus_schedule ?? false,
        experimental_attendance: config.experimental_attendance ?? false,
        mcp_enabled: config.mcp_enabled ?? false,
        mcp_port: config.mcp_port || 3100,
        proxy_port: config.proxy_port || DEFAULT_PROXY_PORT,
        llm_api_keys: config.llm_api_keys ?? [],
        llm_active_api_key: config.llm_active_api_key ?? "",
      });

      setCurrentAccount(accountInfo.current_account);
      setFormData(normalizedConfig);
      const snapshot = settingsSnapshot(normalizedConfig);
      setInitialSnapshot(snapshot);
      initialSnapshotRef.current = snapshot;
      setTokenError("");
      setTokenTestResult(null);
      setSavePathError("");
    } catch (e) {
      messageApi.error(`初始化时发生错误：${e}`);
    }
  };

  useEffect(() => {
    initConfig();
  }, []);

  const checkExtraLoginOnce = useRef(false);
  useEffect(() => {
    if (checkExtraLoginOnce.current) return;
    checkExtraLoginOnce.current = true;
    setExtraLoginReady(null);
    checkExtraLoginStatus(true);
  }, []);

  useEffect(() => {
    latestFormDataRef.current = formData;
  }, [formData]);

  useEffect(() => {
    initialSnapshotRef.current = initialSnapshot;
  }, [initialSnapshot]);

  useEffect(() => {
    return () => {
      if (!initialSnapshotRef.current || !latestFormDataRef.current) {
        return;
      }
      const initialConfig = JSON.parse(initialSnapshotRef.current) as AppConfig;
      const latestConfig = latestFormDataRef.current;
      const visualChanged =
        initialConfig.theme !== latestConfig.theme ||
        initialConfig.color_primary !== latestConfig.color_primary ||
        initialConfig.compact_mode !== latestConfig.compact_mode;

      if (visualChanged) {
        dispatch(updateConfig(initialConfig));
      }
    };
  }, [dispatch]);

  useEffect(() => {
    if (!dirty) {
      return undefined;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty]);

  const validateForm = useCallback(async () => {
    if (!formData) {
      return false;
    }

    let valid = true;

    if (!formData.token.trim()) {
      setTokenError("请输入有效的 Canvas Token。");
      valid = false;
    } else {
      setTokenError("");
    }

    if (!formData.save_path.trim()) {
      setSavePathError("请选择一个有效的下载保存目录。");
      valid = false;
    } else {
      try {
        await savePathValidator(undefined, formData.save_path);
        setSavePathError("");
      } catch (error) {
        setSavePathError((error as Error).message);
        valid = false;
      }
    }

    return valid;
  }, [formData]);

  const handleSaveConfig = useCallback(async () => {
    if (!formData) {
      return;
    }

    const valid = await validateForm();
    if (!valid) {
      setActiveSection(!formData.token.trim() ? "account" : "storage");
      messageApi.error("请先修正表单中的错误，再保存设置。");
      return;
    }

    if (mcpPortError) {
      setActiveSection("ai");
      messageApi.error(mcpPortError);
      mcpPortFieldRef.current?.focus();
      return;
    }
    if (proxyPortError) {
      setActiveSection("advanced");
      messageApi.error(proxyPortError);
      proxyPortFieldRef.current?.focus();
      return;
    }

    try {
      await saveConfig(formData);
      setInitialSnapshot(settingsSnapshot(formData));
      messageApi.success("保存成功！");
      if (rawConfig) {
        await getRawConfig();
      }
    } catch (e) {
      const reason = String(e);
      const mcp = reason.includes("MCP 端口");
      if (mcp || reason.includes("播放代理端口")) {
        setActiveSection(mcp ? "ai" : "advanced");
        requestAnimationFrame(() => {
          const field = (mcp ? mcpPortFieldRef : proxyPortFieldRef).current;
          field?.focus();
          field?.scrollIntoView?.({ block: "center" });
        });
      }
      messageApi.error(reason);
    }
  }, [formData, messageApi, rawConfig, validateForm, proxyPortError, mcpPortError, setActiveSection]);

  const handleTestToken = async () => {
    const token = formData?.token ?? "";
    if (!token.trim()) {
      setTokenError("请输入有效的 Canvas Token。");
      messageApi.warning("请先填写 Token，再执行测试。");
      return;
    }

    setTestingToken(true);
    setTokenTestResult(null);
    try {
      const me = (await invoke("test_token", { token })) as User;
      if (latestFormDataRef.current?.token !== token) return;
      setTokenTestResult({ severity: "success", text: `Token 校验通过，已连接到 ${me.name} 的 Canvas。` });
      messageApi.success(`你好，${me.name}。欢迎使用 SJTU Canvas Helper。`, 2);
    } catch {
      if (latestFormDataRef.current?.token !== token) return;
      setTokenTestResult({ severity: "error", text: "Token 校验失败，请检查 Token 或网络连接后重试。" });
      messageApi.error("Token 无效，请检查后重试。");
    } finally {
      setTestingToken(false);
    }
  };

  const handleTestApiKey = async () => {
    try {
      messageApi.open({
        key: "testing",
        type: "loading",
        content: "正在测试模型连接…",
        duration: 0,
      });
      const resp = await invoke("chat", { prompt: "你好！" });
      messageApi.destroy("testing");
      messageApi.success(`模型回复：${resp}`);
    } catch {
      messageApi.destroy("testing");
      messageApi.error("连接失败，请检查服务地址、模型、API Key 和网络。");
    }
  };

  const handleCheckBalance = async (provider: string, baseUrl: string, apiKey: string) => {
    try {
      messageApi.open({ key: "bal", type: "loading", content: "查询余额中…", duration: 0 });
      const resp = await invoke<{
        available_balance: number;
        voucher_balance?: number;
        cash_balance?: number;
      }>("check_balance", { baseUrl, apiKey, provider });
      messageApi.destroy("bal");
      const parts = [`可用余额: ¥${resp.available_balance.toFixed(2)}`];
      if (resp.voucher_balance !== undefined) {
        parts.push(`赠送余额: ¥${resp.voucher_balance.toFixed(2)}`);
      }
      if (resp.cash_balance !== undefined) {
        parts.push(`现金余额: ¥${resp.cash_balance.toFixed(2)}`);
      }
      messageApi.success(parts.join(" | "));
    } catch (e) {
      messageApi.destroy("bal");
      messageApi.error(e as string);
    }
  };

  const handleOpenConfigDir = async () => {
    try {
      await invoke("open_config_dir");
    } catch (e) {
      messageApi.error(`打开失败：${e}`);
    }
  };

  const handleCreateAccount = async () => {
    try {
      const accountName = createAccountName.trim();
      if (!accountName) {
        messageApi.warning("账号名不得为空。");
        return;
      }

      await invoke("create_account", { account: accountName });
      await initAccounts();
      setCreateAccountName("");
      setAccountMode("select");
      messageApi.success("创建账号成功！");
    } catch (e) {
      messageApi.error(`创建账号失败：${e}`);
    }
  };

  const handleSwitchAccount = async (account: string) => {
    try {
      await changeSessionAccount(() => invoke("switch_account", { account }));
      await initConfig();
    } catch (e) {
      messageApi.error(`切换账号失败：${e}`);
    }
  };

  const handleDeleteAccount = useCallback(async () => {
    try {
      await changeSessionAccount(() => invoke("delete_account", { account: currentAccount }));
      await initConfig();
      messageApi.success("删除账号成功！");
    } catch (e) {
      messageApi.error(`删除账号失败：${e}`);
    }
  }, [currentAccount, messageApi]);

  const getRawConfig = async () => {
    setRawConfigLoading(true);
    setRawConfigError("");
    try {
      const nextRawConfig = (await invoke("get_raw_config")) as string;
      if (!nextRawConfig.trim()) throw new Error("配置内容为空，请稍后重试。");
      setRawConfig(nextRawConfig);
    } catch (e) {
      setRawConfigError(`无法加载配置：${e}`);
      messageApi.error(`获取失败：${e}`);
    } finally {
      setRawConfigLoading(false);
    }
  };

  const handleSelectSavePath = async () => {
    if (!formData) {
      return;
    }

    const selected = await openDialog({
      directory: true,
      title: "选择新下载文件的保存目录",
      defaultPath: formData.save_path || undefined,
    }).catch(e => { messageApi.error(String(e)); return null; });

    if (!selected) {
      return;
    }

    const savePath = Array.isArray(selected) ? selected[0] : selected;
    if (!savePath) {
      return;
    }

    updateField("save_path", savePath);
    setSavePathError("");
  };

  return (
    <BasicLayout scrollKey={activeSection}>
      {contextHolder}
      {loading ? (
        <Box sx={{ minHeight: "100%", display: "grid", placeItems: "center" }}>
          <CircularProgress />
        </Box>
      ) : (
      <Box
        sx={{
          minHeight: "100%",
          color: "text.primary",
        }}
      >
        <SettingsShell active={activeSection} onSectionChange={setActiveSection} dirty={dirty} onSave={loginSaving ? undefined : () => void handleSaveConfig()}>
            <SettingsPanel id="account" active={activeSection}>
              <Stack spacing={3} sx={{ maxWidth: 950, mx: "auto", py: 1, containerType: "inline-size" }}>
                    <Stack direction="row" alignItems="center" gap={2}>
                      <Box aria-hidden sx={{ borderRadius: "50%", bgcolor: "action.selected", color: "primary.main",
                        width: 56, height: 56, flexShrink: 0, display: "grid", placeItems: "center", fontSize: 24, fontWeight: 700 }}>
                        {Array.from(currentAccount)[0]?.toUpperCase() || "?"}
                      </Box>
                      <Box sx={{ minWidth: 0, flex: 1 }}>
                        <Typography variant="h5" fontWeight={700}>账号设置</Typography>
                        <Typography color="text.secondary" variant="body2">切换账号会同时切换课程、下载目录和模型配置。</Typography>
                      </Box>
                      {accountMode === "select" && <Button variant="outlined" onClick={() => setAccountMode("create")}>新建账号</Button>}
                    </Stack>
                    {accountMode === "select" ? (
                      <Stack gap={1} direction="row" alignItems="center" flexWrap="wrap">
                        <TextField select size="small" label="选择账号" name="account_select"
                          sx={{ flex: "1 1 230px" }} value={currentAccount} onChange={event => void handleSwitchAccount(event.target.value)}>
                          {accounts.map(account => <MenuItem key={account} value={account}>{account}</MenuItem>)}
                        </TextField>
                        <Button color="inherit" disabled={currentAccount === "Default"} onClick={handleDeleteAccount}
                          startIcon={<DeleteOutlineRoundedIcon />} sx={{ color: "text.secondary", "&:hover": { color: "error.main" } }}>
                          删除当前账号
                        </Button>
                      </Stack>
                    ) : (
                      <Box
                        sx={{
                          display: "grid",
                          gap: 2,
                          gridTemplateColumns: {
                            xs: "minmax(0, 1fr) auto",
                            sm: "minmax(0, 1fr) auto auto",
                          },
                          alignItems: "start",
                        }}
                      >
                        <TextField size="small" fullWidth
                          label="新账号名称"
                          sx={{ gridColumn: { xs: "1 / -1", sm: "auto" } }}
                          name="account_name"
                          value={createAccountName}
                          onChange={(event) =>
                            setCreateAccountName(event.target.value)
                          }
                          placeholder='例如：本科账号…'
                          helperText="建议按用途命名，后续切换会更清晰。"
                        />
                        <Button variant="contained" onClick={handleCreateAccount} sx={{ minHeight: 40 }}>
                          创建账号
                        </Button>
                        <Button
                          variant="text"
                          onClick={() => setAccountMode("select")}
                          sx={{ minHeight: 40 }}
                        >
                          取消
                        </Button>
                      </Box>
                    )}

                    <Divider />
                    <Stack spacing={1.5}>
                      <Stack direction="row" alignItems="center" justifyContent="space-between">
                        <Typography variant="h6">Canvas</Typography>
                        <Button startIcon={<BookOpen size={16} />} onClick={() => setShowTokenGuide(true)}>Token 获取指南</Button>
                      </Stack>
                      <Box role="group" aria-label="Canvas Token 与校验" sx={{
                        display: "grid", gap: 1.5, alignItems: "start", gridTemplateColumns: "112px minmax(0, 1fr) auto",
                        "@container (max-width: 460px)": { gridTemplateColumns: "1fr", justifyItems: "stretch" },
                      }}>
                        <TextField size="small" select label="账号类型" name="account_type" value={formData?.account_type ?? "Default"}
                          onChange={(event) => {
                            updateField("account_type", event.target.value as AppConfig["account_type"]);
                            setTokenTestResult(null);
                          }}>
                          <MenuItem value="Default">本部</MenuItem>
                          <MenuItem value="JI">密院</MenuItem>
                        </TextField>
                        <Box ref={tokenFieldRef}>
                          <TextField size="small" fullWidth
                            label="Canvas Token"
                            name="token"
                            type={showToken ? "text" : "password"}
                            value={formData?.token ?? ""}
                            onChange={(event) => {
                              updateField("token", event.target.value);
                              setTokenError("");
                              setTokenTestResult(null);
                            }}
                            placeholder="请输入 Canvas Token…"
                            error={Boolean(tokenError)}
                            helperText={
                              tokenError ||
                              (formData?.token && formData.token.length !== 64
                                ? "Token 长度不是 64 位，请检查是否复制完整。仍可继续测试或保存。"
                                : undefined)
                            }
                            autoComplete="off"
                            spellCheck={false}
                            InputProps={{
                              startAdornment: (
                                <InputAdornment position="start">
                                  <KeyRoundedIcon color="action" />
                                </InputAdornment>
                              ),
                              endAdornment: (
                                <InputAdornment position="end">
                                  <Tooltip title={showToken ? "隐藏 Token" : "显示 Token"}>
                                    <IconButton
                                      aria-label={showToken ? "隐藏 Token" : "显示 Token"}
                                      onClick={() => setShowToken((prev) => !prev)}
                                      edge="end"
                                    >
                                      {showToken ? (
                                        <VisibilityOffRoundedIcon />
                                      ) : (
                                        <VisibilityRoundedIcon />
                                      )}
                                    </IconButton>
                                  </Tooltip>
                                </InputAdornment>
                              ),
                            }}
                          />
                        </Box>
                        <Button variant="outlined" onClick={handleTestToken} disabled={testingToken} aria-label="测试 Canvas Token" sx={{ minHeight: 40 }}>
                          {testingToken ? "校验中…" : "测试连接"}
                        </Button>
                      </Box>
                      {tokenTestResult && <Alert severity={tokenTestResult.severity}>{tokenTestResult.text}</Alert>}
                    </Stack>
                    <Divider />
                    <Stack id="setting-login" spacing={1}>
                      {activeSection === "account" && checkingExtraLogin && <PageActivity label="正在检查登录状态" />}
                      <Stack role="group" aria-label="额外登录状态与检查" direction="row" gap={1.5} flexWrap="wrap" alignItems="center">
                        <Typography variant="h6">jAccount</Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ display: "flex", gap: 1, alignItems: "center" }}>
                          <Box component="span" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: extraLoginReady && !checkingExtraLogin ? "success.main" : "text.disabled" }} />
                          {checkingExtraLogin ? "检查中…" : extraLoginReady === null ? "无法确认登录状态" : extraLoginReady ? "额外登录已连接" : "额外登录未连接"}
                        </Typography>
                        <Button sx={{ ml: "auto" }} startIcon={<RefreshIcon size={16} />} onClick={() => void checkExtraLoginStatus()} disabled={checkingExtraLogin || loginSaving || relogin}>
                          检查登录状态
                        </Button>
                        {!checkingExtraLogin && extraLoginReady !== false && (
                          <Button size="small" variant="outlined" disabled={loginSaving} aria-expanded={relogin}
                            onClick={() => setRelogin(open => !open)}>
                            {relogin ? "取消重新登录" : "重新登录"}
                          </Button>
                        )}
                      </Stack>
                      <Typography variant="body2" color="text.secondary">用于交大日历、云盘、课堂转录和视频备用登录。</Typography>
                      {(activeSection === "account" || loginSaving) && (extraLoginReady === false || relogin) && (
                        <LoginAlert
                          onSavingChange={setLoginSaving}
                          onScanSuccess={cookie => {
                            // The login is already saved. Keep pending edits and the clean snapshot in sync.
                            setFormData(draft => draft && { ...draft, ja_auth_cookie: cookie });
                            setInitialSnapshot(snapshot => settingsSnapshot({ ...JSON.parse(snapshot), ja_auth_cookie: cookie }));
                            setRelogin(false);
                            setExtraLoginReady(true);
                            messageApi.success("jAccount 已登录。", 0.8);
                            void checkExtraLoginStatus(true);
                          }}
                        />
                      )}
                    </Stack>
              </Stack>
            </SettingsPanel>
            <SettingsPanel id="storage" active={activeSection}>
              <Stack spacing={3} sx={{ containerType: "inline-size" }}>
                <Box id="setting-save_path" ref={savePathFieldRef}>
                  <StorageLocation title="下载文件" directory={formData.save_path}
                    description="更改目录只影响今后的下载，已有文件留在原处。"
                    openLabel="打开当前下载目录" openTitle={savedConfig?.save_path}
                    onOpen={() => void invoke("open_save_dir").catch(e => messageApi.error(String(e)))}
                    editLabel="更改目录" onEdit={() => void handleSelectSavePath()}
                    onInput={value => { updateField("save_path", value); setSavePathError(""); }}
                    action={<Button variant="outlined" onClick={() => setManageDownloads(true)}>管理文件</Button>} />
                  {savePathError && <Typography variant="body2" color="error" mt={1}>{savePathError}</Typography>}
                </Box>
                <Divider />
                <Box id="setting-storage-data"><AppDataSettings key={currentAccount} active={activeSection === "storage"}
                  conversations={<Button component={Link} size="small" to="/agent" state={{ showAgentHistory: true }}>管理会话</Button>} /></Box>
              </Stack>
              <Dialog open={manageDownloads} onClose={() => setManageDownloads(false)} maxWidth="md" fullWidth
                slotProps={{ paper: { sx: { height: "min(720px, 90dvh)", m: 1.5, width: "calc(100% - 24px)", maxHeight: "calc(100% - 24px)" } } }}>
                <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 1.5 }}>
                  管理下载文件
                  <IconButton size="small" aria-label="关闭" onClick={() => setManageDownloads(false)}><X size={18} /></IconButton>
                </DialogTitle>
                <DialogContent sx={{ display: "flex", flexDirection: "column", pb: 1, px: { xs: 1.5, sm: 3 } }}>
                  <DownloadedFilesSettings active={manageDownloads} refreshKey={initialSnapshot} />
                </DialogContent>
              </Dialog>
            </SettingsPanel>
            <SettingsPanel id="appearance" active={activeSection}>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
                  <Stack spacing={2.5}>
                    <Typography variant="h5">界面偏好</Typography>
                    <Stack id="setting-navigation" gap={1} sx={{ maxWidth: 300 }}>
                      <Typography variant="subtitle1" fontWeight={650}>功能栏位置</Typography>
                      <NavigationPlacement />
                    </Stack>
                    <ThemeChoice value={formData?.theme ?? "light"} color={formData?.color_primary || DEFAULT_PRIMARY}
                      select={mode => updateField("theme", mode)} />
                    <Stack gap={2.5} sx={{ maxWidth: 575 }}>
                      <PrimaryColorField
                        value={formData?.color_primary ?? DEFAULT_PRIMARY}
                        onChange={handlePrimaryColorChange}
                      />
                    </Stack>
                    <Divider />
                    <Stack sx={{ "& > .MuiTypography-subtitle1 + label": { borderTop: 0, pt: 1.25 } }}>
                      <Typography variant="subtitle1" fontWeight={650}>文件预览</Typography>
                      <SettingToggle name="file_preview_mode" label="优先使用 Canvas 在线预览" checked={formData?.file_preview_mode === "canvas"}
                        onChange={checked => updateField("file_preview_mode", checked ? "canvas" : "inline")}>
                        适用于 Canvas 上的 PDF、Word 和 PowerPoint。关闭后统一使用内置预览。
                      </SettingToggle>
                      <TextField size="small" fullWidth sx={{ mb: 2 }} label="始终以纯文本预览的文件扩展名"
                        name="serve_as_plaintext" value={formData.serve_as_plaintext ?? ""}
                        onChange={event => updateField("serve_as_plaintext", event.target.value)}
                        placeholder="例如 md, log, json" autoComplete="off"
                        helperText="用英文逗号分隔。例如填入 md 后，内置预览会显示 Markdown 源码。留空时自动识别文件类型。" />
                      <Typography variant="subtitle1" fontWeight={650} sx={{ mt: 1, pt: 2.5, borderTop: 1, borderColor: "divider" }}>课堂录像</Typography>
                      <SettingToggle name="video_workspace_v2" label="优先显示课堂时间轴" checked={formData?.video_workspace_v2 ?? false}
                        onChange={checked => updateField("video_workspace_v2", checked)}>
                        进入课程时展开时间轴，播放后显示播放器。关闭后优先展示最近可播放的课堂。
                      </SettingToggle>
                      <Box id="setting-video_composition" sx={{ pt: 2, borderTop: 1, borderColor: "divider" }}>
                        <Typography variant="subtitle1" fontWeight={650} mb={2}>默认合成机位布局</Typography>
                        <Box sx={{ maxWidth: 420 }}>
                          <CompositionEditor value={formData.video_composition ?? defaultComposition}
                            onChange={value => updateField("video_composition", value)} />
                        </Box>
                      </Box>
                    </Stack>
                  </Stack>
                </CardContent>
              </Card>
            </SettingsPanel>
            <SettingsPanel id="ai" active={activeSection}>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
                  <Stack spacing={2.5}>
                    <Typography variant="h5">AI 与模型</Typography>
                    <ExternalAgentSettings key={currentAccount} config={formData} onToggle={toggleExternalAgent}
                      onTrustChange={providers => updateField("trusted_external_agents", providers)} />
                    <Divider />
                    <CanvasModelSettings key={"canvas-" + currentAccount} config={formData} saved={savedConfig ?? formData}
                      onChange={setFormData} onTest={handleTestApiKey} onBalance={handleCheckBalance} />
                    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={2}>
                      <Box>
                        <Typography component="label" htmlFor="setting-temperature" fontWeight={600} fontSize={15}>模型温度</Typography>
                        <Typography variant="body2" color="text.secondary" mt={0.5}>数值越低，回答通常越稳定。可填 0–2，留空沿用模型默认值。</Typography>
                      </Box>
                      <TextField size="small" id="setting-temperature" sx={{ width: 104, flexShrink: 0 }}
                        name="llm_temperature"
                        type="number"
                        fullWidth
                        value={formData?.llm_temperature ?? ""}
                        onChange={(event) =>
                          handleLlmTemperatureChange(event.target.value)
                        }
                        placeholder="默认"
                        autoComplete="off"
                        spellCheck={false}
                        inputProps={{
                          min: MIN_LLM_TEMPERATURE,
                          max: MAX_LLM_TEMPERATURE,
                          step: LLM_TEMPERATURE_STEP,
                        }}
                      />
                    </Stack>

                    <Divider />
                    <Typography variant="subtitle1" component="h3" fontWeight={700}>通用对话设置</Typography>
                    <TextField select id="setting-send" size="small" label="Agents 发送快捷键" sx={{ alignSelf: "flex-start" }}
                      value={formData?.agent_send_with_modifier ? "modifier" : "enter"}
                      onChange={(event) => updateField("agent_send_with_modifier", event.target.value === "modifier")}>
                      <MenuItem value="enter">{shortcuts.enter} 发送，{shortcuts.modifiedEnter} 换行</MenuItem>
                      <MenuItem value="modifier">{shortcuts.modifiedEnter} 发送，{shortcuts.enter} 换行</MenuItem>
                    </TextField>
                    <Stack>
                      <SettingToggle name="agent_auto_title" label="自动生成会话标题" checked={formData?.agent_auto_title ?? true}
                        onChange={checked => updateField("agent_auto_title", checked)}>
                        由当前 Agent 在首轮回复时拟定标题。
                      </SettingToggle>
                      <SummaryPromptSetting value={formData.video_summary_prompt}
                        onChange={value => updateField("video_summary_prompt", value)} />
                    </Stack>
                    <Stack spacing={1.5}>
                      <SettingToggle name="mcp_enabled" label="启用 MCP Server" checked={formData.mcp_enabled ?? false}
                        onChange={checked => {
                          if (!checked && mcpPortError) updateField("mcp_port", savedConfig?.mcp_port || 3100);
                          updateField("mcp_enabled", checked);
                        }}>
                        允许本机的 AI 客户端通过 MCP 访问 Canvas。仅监听本机，无需额外鉴权。
                      </SettingToggle>
                      {formData.mcp_enabled && <>
                        <Stack direction="row" alignItems="center" gap={1.5} flexWrap="wrap">
                          <TextField size="small" label="MCP 端口" sx={{ width: 160 }} name="mcp_port"
                            type="number" inputRef={mcpPortFieldRef} value={formData.mcp_port || ""}
                            onChange={event => updateField("mcp_port", Number(event.target.value))}
                            error={!!mcpPortError} helperText={mcpPortError || undefined}
                            inputProps={{ min: 1, max: 65535, step: 1 }} />
                          <Button size="small" startIcon={<ContentCopyRoundedIcon />} disabled={!formData.token || !!mcpPortError}
                            onClick={() => navigator.clipboard.writeText(mcpConnectionText).then(
                              () => messageApi.success("已复制 MCP 配置"), () => messageApi.error("复制失败")
                            )}>复制配置</Button>
                        </Stack>
                        <TextField size="small" label="MCP 连接配置" multiline fullWidth minRows={3} maxRows={8}
                          sx={{ "& .MuiInputBase-root": { fontFamily: "monospace", fontSize: 13, lineHeight: 1.6 } }}
                          value={mcpConnectionText} slotProps={{ input: { readOnly: true } }} />
                      </>}
                    </Stack>
                  </Stack>
                </CardContent>
              </Card>
            </SettingsPanel>
            <SettingsPanel id="advanced" active={activeSection}>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
                  <Stack spacing={2.5}>
                    <Box>
                      <Typography variant="h5">高级选项</Typography>

                    </Box>
                    <TextField size="small" fullWidth
                      label="播放代理端口"
                      name="proxy_port"
                      type="number"
                      inputRef={proxyPortFieldRef}
                      value={formData?.proxy_port === 0 ? "" : formData?.proxy_port ?? DEFAULT_PROXY_PORT}
                      onChange={(event) => updateField("proxy_port", Number(event.target.value))}
                      error={Boolean(proxyPortError)}
                      helperText={proxyPortError || "默认 3030。更换端口后，请重新打开视频或重新连接直播。"}
                      inputProps={{ min: 1, max: 65535, step: 1 }}
                    />
                    <SettingToggle name="debug_mode" label="启用 Debug 模式" checked={formData?.debug_mode ?? false}
                      onChange={checked => updateField("debug_mode", checked)}>
                      在帮助菜单中显示 Debug 控制台。
                    </SettingToggle>

                  </Stack>
                </CardContent>
              </Card>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
                  <Stack spacing={2.5}>
                    <Box>
                      <Typography variant="h5">实验性功能</Typography>
                    </Box>
                    <Box>
                    <SettingToggle name="experimental_attendance" label="直播签到助手" checked={formData?.experimental_attendance ?? false}
                      onChange={checked => updateField("experimental_attendance", checked)}>
                      在直播中开启检测后，仅在本机识别当前机位的交大签到码，发现时发送系统通知。
                    </SettingToggle>
                    <SettingToggle name="experimental_campus_schedule" label="日程管理中显示课表和考试" checked={formData?.experimental_campus_schedule ?? false}
                      onChange={checked => updateField("experimental_campus_schedule", checked)}>
                      通过额外的 jAccount 登录读取交大日历和教务系统的安排。请先在“账号与连接”中扫码登录。
                    </SettingToggle>
                    <SettingToggle name="experimental_video_topics" label="生成课堂主题" checked={formData?.experimental_video_topics ?? true}
                      onChange={checked => updateField("experimental_video_topics", checked)}>
                      精校字幕或从视频中心发起课堂总结时，自动生成或更新主题。
                    </SettingToggle>
                    <SettingToggle name="experimental_ppt_cleanup" label="导出 PPT 时去除无用页面" checked={formData?.experimental_ppt_cleanup ?? false}
                      onChange={checked => updateField("experimental_ppt_cleanup", checked)}>
                      导出 PDF 时通过 OCR 排除桌面、签到和登录页，精简重复的动画切片。图形变化可能无法识别，关闭后可重新导出完整版本。
                    </SettingToggle>
                    </Box>
                  </Stack>
                </CardContent>
              </Card>
            </SettingsPanel>
            <SettingsPanel id="tools" active={activeSection}>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
                  <Stack spacing={2}>
                    <Typography variant="subtitle1" fontWeight={650}>诊断与反馈</Typography>
                    <Stack direction="row" gap={1} flexWrap="wrap">
                      <Button variant="outlined" onClick={() => setShowLogModal(true)} startIcon={<VisibilityOutlinedIcon />}>日志与反馈</Button>
                      <Button variant="outlined" onClick={handleOpenConfigDir} startIcon={<FolderOpenRoundedIcon />}>打开配置目录</Button>
                      {formData?.debug_mode && <Button component={Link} to="/debug" variant="outlined">Debug 控制台</Button>}
                    </Stack>
                    <Divider />
                    <Typography variant="subtitle1" fontWeight={650}>界面预览</Typography>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                      <Button component={Link} to="/setup" variant="outlined" disabled={dirty} startIcon={<AutoAwesomeRoundedIcon />}>
                        预览配置向导
                      </Button>
                      <Button id="setting-changelog" variant="outlined" onClick={() => setShowUpdatePreview(true)} startIcon={<NewReleasesOutlinedIcon />}>
                        预览更新提示
                      </Button>
                      {simulation && <Button variant="outlined" onClick={() => simulation.setMode(simulation.mode ? null : "prompt")}>
                        {simulation.mode ? "结束新版模拟" : "模拟发现新版本"}
                      </Button>}
                    </Box>
                    {simulation?.mode && <Alert severity="info">正在模拟新版。点击功能栏的「检查更新」可重新查看提示。模拟期间不会安装更新或保存提醒偏好，重启后自动退出。</Alert>}
                  </Stack>
                </CardContent>
              </Card>
              <Card sx={cardSx}>
                <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
                  <Stack spacing={2}>
                    <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ xs: "stretch", sm: "center" }} justifyContent="space-between">
                    <Box>
                      <Typography id="setting-config" variant="h5">配置预览</Typography>

                    </Box>

                    <Button
                      variant="outlined"
                      disabled={rawConfigLoading}
                      onClick={() => (rawConfig ? setRawConfig("") : void getRawConfig())}
                      startIcon={rawConfigLoading ? <CircularProgress size={16} color="inherit" /> : <VisibilityOutlinedIcon />}
                      sx={{ flexShrink: 0 }}
                    >
                      {rawConfigLoading ? "加载中…" : rawConfig ? "隐藏原始配置" : rawConfigError ? "重试加载" : "加载原始配置"}
                    </Button>
                    </Stack>

                    {rawConfigError && <Alert severity="error">{rawConfigError}</Alert>}

                    {rawConfig && parsedRawConfig && (
                      <Box
                        sx={{
                          p: 1,
                          borderRadius: "12px",
                          border: "1px solid",
                          borderColor: "divider",
                          bgcolor: alpha(theme.palette.background.default, 0.72),
                          maxHeight: 420,
                          overflow: "auto",
                        }}
                      >
                        <ReactJson
                          style={{ background: "transparent" }}
                          src={parsedRawConfig}
                          collapsed={1}
                        />
                      </Box>
                    )}

                    {rawConfig && !parsedRawConfig && (
                      <Alert severity="warning" sx={{ borderRadius: "10px" }}>
                        当前配置不是合法 JSON，无法渲染结构化预览。
                      </Alert>
                    )}
                  </Stack>
                </CardContent>
              </Card>
            </SettingsPanel>
        </SettingsShell>

        {showUpdatePreview && <UpdateSuccessDialog onClose={() => setShowUpdatePreview(false)} />}
        {showLogModal && <LogModal onClose={() => setShowLogModal(false)} />}
        <CanvasTokenGuideDialog open={showTokenGuide} accountType={formData?.account_type}
          onClose={() => setShowTokenGuide(false)}
          onExited={() => tokenFieldRef.current?.querySelector("input")?.focus()} />
      </Box>
      )}
    </BasicLayout>
  );
}
