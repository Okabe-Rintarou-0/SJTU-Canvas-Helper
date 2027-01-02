import { useEffect, useRef, useState } from "react";
import { Autocomplete, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  InputAdornment, MenuItem, Radio, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { Eye, EyeOff, Pencil, Plus, Trash2, Wallet, Cable, KeyRound } from "lucide-react";
import LlmBrandIcon from "./llm_brand_icon";
import { DEFAULT_LLM_BASE_URL, DEFAULT_LLM_MODEL, ZHIYUAN_LLM_BASE_URL, ZHIYUAN_LLM_DEFAULT_MODEL } from "../lib/llm_config";
import type { AppConfig, LlmApiKeyEntry } from "../lib/model";

const URL_PROVIDER_MAP: [RegExp, string][] = [
  [/models\.sjtu\.edu\.cn/, "sjtu"],
  [/deepseek/, "deepseek"],
  [/moonshot/, "moonshot"],
  [/openai/, "openai"],
  [/anthropic/, "anthropic"],
  [/zhipu/, "zhipu"],
  [/glm/, "zhipu"],
  [/bigmodel/, "zhipu"],
  [/baidu/, "baidu"],
  [/qianfan/, "baidu"],
  [/qwen/, "qwen"],
  [/aliyun/, "qwen"],
  [/dashscope/, "qwen"],
  [/hunyuan/, "tencent"],
  [/tencent/, "tencent"],
  [/doubao/, "doubao"],
  [/ark/, "doubao"],
  [/xai/, "xai"],
  [/grok/, "xai"],
  [/groq/, "groq"],
  [/together/, "togetherai"],
  [/perplexity/, "perplexity"],
  [/mistral/, "mistral"],
  [/cohere/, "cohere"],
  [/fireworks/, "fireworksai"],
  [/ollama/, "ollama"],
  [/mimo/, "xiaomimimo"],
  [/xiaomi/, "xiaomimimo"],
  [/minimax/, "minimax"],
];

const PROVIDER_PRESETS: {
  key: string;
  name: string;
  baseUrl: string;
  defaultModel?: string;
}[] = [
  { key: "", name: "其他 (手动填写)", baseUrl: "" },
  {
    key: "sjtu",
    name: "交大致远一号",
    baseUrl: ZHIYUAN_LLM_BASE_URL,
    defaultModel: ZHIYUAN_LLM_DEFAULT_MODEL,
  },
  { key: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  { key: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { key: "moonshot", name: "Kimi (Moonshot)", baseUrl: "https://api.moonshot.cn/v1" },
  { key: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1" },
  { key: "zhipu", name: "智谱 (Zhipu)", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { key: "baidu", name: "百度千帆", baseUrl: "https://aip.baidubce.com/rpc/2.0/ai_custom/v1/wenxinworkshop/chat" },
  { key: "qwen", name: "阿里通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { key: "tencent", name: "腾讯混元", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1" },
  { key: "doubao", name: "字节豆包", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
  { key: "xai", name: "xAI (Grok)", baseUrl: "https://api.x.ai/v1" },
  { key: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { key: "perplexity", name: "Perplexity", baseUrl: "https://api.perplexity.ai" },
  { key: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { key: "cohere", name: "Cohere", baseUrl: "https://api.cohere.com/v1" },
  { key: "ollama", name: "Ollama (本地)", baseUrl: "http://localhost:11434/v1" },
  { key: "xiaomimimo", name: "小米 (Xiaomi MiMo)", baseUrl: "https://api.xiaomimimo.com/v1" },
  { key: "minimax", name: "MiniMax (海螺AI)", baseUrl: "https://api.minimax.chat/v1" },
];

function detectProviderKey(baseUrl: string): string | null {
  const url = baseUrl.toLowerCase();
  for (const [rx, key] of URL_PROVIDER_MAP) {
    if (rx.test(url)) return key;
  }
  return null;
}

function LlmProviderIcon({ provider, size }: { provider: string; size: number }) {
  if (provider === "sjtu") {
    return (
      <Box
        aria-hidden="true"
        sx={{
          width: size,
          height: size,
          flex: `0 0 ${size}px`,
          borderRadius: `${Math.max(5, Math.round(size / 4))}px`,
          bgcolor: "#9e1b32",
          color: "#fff",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: `${Math.round(size * 0.55)}px`,
          fontWeight: 800,
          lineHeight: 1,
        }}
      >
        交
      </Box>
    );
  }

  return <LlmBrandIcon provider={provider} size={size} />;
}


function KeyEditor({ entry, config, onApply, onClose }: {
  entry?: LlmApiKeyEntry;
  config: AppConfig;
  onApply: (draft: LlmApiKeyEntry) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<LlmApiKeyEntry>(() => ({
    name: entry?.name ?? "", key: entry?.key ?? "",
    base_url: (entry ? entry.base_url || config.llm_base_url : "") || DEFAULT_LLM_BASE_URL,
    model: (entry ? entry.model || config.llm_model : "") || DEFAULT_LLM_MODEL,
  }));
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const baseUrl = draft.base_url.trim().replace(/\/+$/, "");
  const apiKey = draft.key.trim();
  const duplicate = config.llm_api_keys.some(k => k !== entry && k.name === draft.name.trim());
  const preset = PROVIDER_PRESETS.find(p => p.baseUrl === baseUrl ||
    (p.key === "deepseek" && baseUrl === DEFAULT_LLM_BASE_URL));

  useEffect(() => {
    setModels([]);
    setLoading(false);
    return () => request.current?.abort();
  }, [baseUrl, apiKey]);

  async function fetchModels() {
    if (!apiKey || !/^https?:\/\//i.test(baseUrl) || loading || models.length) return;
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 6000);
    setLoading(true);
    try {
      const response = await fetch(baseUrl + "/models", {
        headers: { Accept: "application/json", Authorization: "Bearer " + apiKey }, signal: controller.signal,
      });
      if (!response.ok) return;
      const body = await response.json();
      const ids: string[] = (body.data ?? []).map((m: { id: string }) => m.id).filter(Boolean);
      const preferred = (id: string) => /chat|latest|instruct|turbo|plus|flash|pro|4o|reasoner/i.test(id) ? 0 : 1;
      if (!controller.signal.aborted) setModels(ids.sort((a, b) => preferred(a) - preferred(b) || a.localeCompare(b)).slice(0, 100));
    } catch {
      // The model list is optional. Manual entry remains available.
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) setLoading(false);
    }
  }

  return <Dialog open onClose={onClose} fullWidth maxWidth="xs">
    <DialogTitle>{entry ? "编辑 API Key" : "添加 API Key"}</DialogTitle>
    <DialogContent>
      <Stack spacing={2} sx={{ pt: 1 }}>
        <TextField select size="small" label="服务商" value={preset?.key || "custom"}
          onChange={event => {
            const next = PROVIDER_PRESETS.find(p => p.key === event.target.value);
            setDraft({ ...draft, base_url: next?.baseUrl ?? "", model: next?.defaultModel ?? (next?.key === "deepseek" ? DEFAULT_LLM_MODEL : "") });
          }}>
          {PROVIDER_PRESETS.map(p => <MenuItem key={p.key} value={p.key || "custom"}>
            <Stack direction="row" alignItems="center" gap={1}>
              {p.key && <LlmProviderIcon provider={p.key} size={18} />}
              <Typography variant="body2">{p.name}</Typography>
            </Stack>
          </MenuItem>)}
        </TextField>
        <TextField size="small" label="名称" value={draft.name} autoComplete="off"
          error={duplicate} helperText={duplicate ? "此名称已被使用" : undefined}
          onChange={e => setDraft({ ...draft, name: e.target.value })} />
        <TextField size="small" label="API Key" type={showKey ? "text" : "password"} value={draft.key}
          autoComplete="off" spellCheck={false} onChange={e => setDraft({ ...draft, key: e.target.value })}
          InputProps={{ endAdornment: <InputAdornment position="end">
            <IconButton size="small" edge="end" aria-label={showKey ? "隐藏 API Key" : "显示 API Key"} onClick={() => setShowKey(!showKey)}>
              {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
            </IconButton>
          </InputAdornment> }} />
        <TextField size="small" label="Base URL" value={draft.base_url} placeholder={DEFAULT_LLM_BASE_URL}
          autoComplete="off" spellCheck={false} onChange={e => setDraft({ ...draft, base_url: e.target.value })} />
        <Autocomplete size="small" freeSolo options={models} loading={loading} onOpen={fetchModels}
          inputValue={draft.model} onInputChange={(_, model, reason) => {
            if (reason !== "reset") setDraft({ ...draft, model });
          }}
          onChange={(_, model) => setDraft({ ...draft, model: model ?? "" })}
          renderInput={params => <TextField {...params} label="Model" placeholder={DEFAULT_LLM_MODEL} />} />
      </Stack>
    </DialogContent>
    <DialogActions sx={{ px: 3, pb: 2 }}>
      <Button onClick={onClose}>取消</Button>
      <Button variant="contained" disabled={duplicate || !draft.name.trim() || !apiKey || !baseUrl || !draft.model.trim()}
        onClick={() => onApply({ name: draft.name.trim(), key: apiKey, base_url: baseUrl, model: draft.model.trim() })}>
        {entry ? "完成" : "添加"}
      </Button>
    </DialogActions>
  </Dialog>;
}

export function CanvasModelSettings({ config, saved, onChange, onTest, onBalance }: {
  config: AppConfig;
  saved: AppConfig;
  onChange: (config: AppConfig) => void;
  onTest: () => void;
  onBalance: (provider: string, baseUrl: string, apiKey: string) => void;
}) {
  const [editor, setEditor] = useState<"add" | "edit">();
  const entries = config.llm_api_keys;
  const active = entries.find(k => k.name === config.llm_active_api_key);
  // The native chat command tests the persisted runtime, never a form draft.
  const persisted = saved.llm_api_keys.find(k => k.name === saved.llm_active_api_key);
  const baseUrl = active?.base_url || config.llm_base_url || DEFAULT_LLM_BASE_URL;
  const provider = detectProviderKey(baseUrl);
  const canTest = active && persisted && active.key === persisted.key &&
    baseUrl === (persisted.base_url || saved.llm_base_url || DEFAULT_LLM_BASE_URL) &&
    (active.model || config.llm_model) === (persisted.model || saved.llm_model) &&
    config.llm_temperature === saved.llm_temperature;
  function select(entry: LlmApiKeyEntry | undefined, keys = entries) {
    onChange({ ...config, llm_api_keys: keys, llm_active_api_key: entry?.name ?? "", llm_api_key: entry?.key ?? "",
      llm_base_url: entry?.base_url || config.llm_base_url, llm_model: entry?.model || config.llm_model });
  }
  return <Stack id="setting-keys" spacing={1}>
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography variant="subtitle1" component="h3" fontWeight={700}>Canvas Agent</Typography>
      <Button size="small" startIcon={<Plus size={16} />} onClick={() => setEditor("add")}>添加 Key</Button>
    </Stack>
    <Typography variant="body2" color="text.secondary">
      仅用于 Canvas Agent 的对话、总结和字幕精校。选中的 Key 为默认配置。
    </Typography>
    {!!entries.length && <Box role="radiogroup" aria-label="默认 API Key" sx={{ pt: 0.5 }}>
      {entries.map(entry => {
        const selected = entry === active;
        const brand = detectProviderKey(entry.base_url || config.llm_base_url || "");
        return <Stack direction="row" alignItems="center" key={entry.name} gap={0.5}
          sx={{ py: 0.75, pr: 0.5, pl: 1, borderRadius: 1, bgcolor: selected ? "action.selected" : undefined,
            "&:hover": { bgcolor: "action.hover" }, "& .MuiIconButton-root": { width: 32, height: 32 } }}>
          <Stack direction="row" component="label" alignItems="center" gap={1.25}
            sx={{ flex: 1, minWidth: 0, cursor: "pointer" }}>
            <Radio size="small" name="canvas-default-key" checked={selected} value={entry.name}
              inputProps={{ "aria-label": entry.name }} onChange={() => select(entry)} sx={{ p: 0.25 }} />
            {brand ? <LlmProviderIcon provider={brand} size={20} /> : <KeyRound size={18} />}
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" fontWeight={600} noWrap title={entry.name}>{entry.name}</Typography>
              <Typography variant="caption" display="block" color="text.secondary" noWrap>
                {entry.model || config.llm_model || DEFAULT_LLM_MODEL}
              </Typography>
            </Box>
          </Stack>
          {selected && <>
            <Tooltip title={canTest ? "测试连接" : "保存模型更改后即可测试连接"}>
              <span><IconButton aria-label="测试连接" disabled={!canTest} onClick={onTest}><Cable size={17} /></IconButton></span>
            </Tooltip>
            {provider && ["deepseek", "moonshot", "zhipu", "minimax"].includes(provider) &&
              <Tooltip title="查询余额"><IconButton aria-label="查询余额" onClick={() => onBalance(provider, baseUrl, entry.key)}>
                <Wallet size={17} />
              </IconButton></Tooltip>}
            <Tooltip title="编辑 API Key"><IconButton aria-label="编辑 API Key" onClick={() => setEditor("edit")}><Pencil size={16} /></IconButton></Tooltip>
            <Tooltip title="删除此 Key"><IconButton aria-label="删除此 Key" sx={{ "&:hover": { color: "error.main" } }} onClick={() => {
              const remaining = entries.filter(k => k !== active);
              select(remaining[0], remaining);
            }}><Trash2 size={16} /></IconButton></Tooltip>
          </>}
        </Stack>;
      })}
    </Box>}
    {editor && <KeyEditor config={config} entry={editor === "edit" ? active : undefined} onClose={() => setEditor(undefined)}
      onApply={draft => {
        select(draft, editor === "edit" ? entries.map(k => k === active ? draft : k) : [...entries, draft]);
        setEditor(undefined);
      }} />}
  </Stack>;
}
