import MemoryRoundedIcon from "@mui/icons-material/MemoryRounded";
import google from "@lobehub/icons-static-svg/icons/google.svg?url";
import kimi from "@lobehub/icons-static-svg/icons/kimi.svg?url";
import meta from "@lobehub/icons-static-svg/icons/meta.svg?url";
import stepfun from "@lobehub/icons-static-svg/icons/stepfun.svg?url";
import zai from "@lobehub/icons-static-svg/icons/zai.svg?url";
import gemini from "@lobehub/icons-static-svg/icons/gemini.svg?url";
import { Box } from "@mui/material";
import anthropic from "@lobehub/icons-static-svg/icons/anthropic.svg?url";
import baidu from "@lobehub/icons-static-svg/icons/baidu.svg?url";
import claude from "@lobehub/icons-static-svg/icons/claude.svg?url";
import codex from "@lobehub/icons-static-svg/icons/codex.svg?url";
import cohere from "@lobehub/icons-static-svg/icons/cohere.svg?url";
import deepseek from "@lobehub/icons-static-svg/icons/deepseek.svg?url";
import doubao from "@lobehub/icons-static-svg/icons/doubao.svg?url";
import fireworksai from "@lobehub/icons-static-svg/icons/fireworks.svg?url";
import grok from "@lobehub/icons-static-svg/icons/grok.svg?url";
import groq from "@lobehub/icons-static-svg/icons/groq.svg?url";
import minimax from "@lobehub/icons-static-svg/icons/minimax.svg?url";
import mistral from "@lobehub/icons-static-svg/icons/mistral.svg?url";
import moonshot from "@lobehub/icons-static-svg/icons/moonshot.svg?url";
import ollama from "@lobehub/icons-static-svg/icons/ollama.svg?url";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg?url";
import openai from "@lobehub/icons-static-svg/icons/openai.svg?url";
import perplexity from "@lobehub/icons-static-svg/icons/perplexity.svg?url";
import qwen from "@lobehub/icons-static-svg/icons/qwen.svg?url";
import tencent from "@lobehub/icons-static-svg/icons/tencent.svg?url";
import togetherai from "@lobehub/icons-static-svg/icons/together.svg?url";
import xai from "@lobehub/icons-static-svg/icons/xai.svg?url";
import xiaomimimo from "@lobehub/icons-static-svg/icons/xiaomimimo.svg?url";
import zhipu from "@lobehub/icons-static-svg/icons/zhipu.svg?url";

const providerIcons = new Map(Object.entries({
  anthropic, baidu, claude, codex, cohere, deepseek, doubao, dsh: deepseek, fireworksai,
  google, kimi, meta, stepfun, zai, gemini, grok, groq, minimax, mistral, moonshot, ollama, opencode, openai, perplexity,
  qwen, tencent, togetherai, xai, xiaomimimo, zhipu,
}));

export default function LlmBrandIcon({ provider, size }: { provider: string; size: number }) {
  const url = providerIcons.get(provider);
  if (!url) return null;
  return <Box component="span" aria-hidden sx={{
    display: "inline-block", width: size, height: size, flexShrink: 0, bgcolor: "currentColor",
    mask: `url("${url}") center / contain no-repeat`,
  }} />;
}

const modelFamilies: [RegExp, string][] = [
  [/deepseek/i, "deepseek"], [/kimi|moonshot/i, "kimi"], [/glm|zhipu|z\.ai/i, "zai"],
  [/gemini|gemma|google/i, "google"], [/llama|(?:^|[ /_-])meta(?:$|[ /_-])/i, "meta"],
  [/(?:^|[ /_-])muse(?=$|[ /_.:\d-])|\bember[- ]?1\./i, "meta"],
  [/hunyuan|tencent|混元|(?:^|[ /_-])hy[- ]?\d/i, "tencent"], [/stepfun|(?:^|[ /])step[- .]?\d|阶跃/i, "stepfun"],
  [/qwen|qwq/i, "qwen"], [/grok/i, "grok"], [/mistral|codestral/i, "mistral"],
  [/doubao/i, "doubao"], [/minimax/i, "minimax"], [/codex/i, "codex"],
  [/openai|gpt|(?:^|[ /])o[134](?:$|[- ])/i, "openai"],
  [/claude|sonnet|haiku|opus|anthropic|fable/i, "claude"],
];

function modelFamily(name: string, id = "") {
  // ACP aliases (e.g. opus) can point to an entirely different model.
  for (const candidate of [name.split(/\s+[（(]/)[0], id, name]) {
    const family = modelFamilies.find(([pattern]) => pattern.test(candidate))?.[1];
    if (family) return family;
  }
}

export function ModelIcon({ name, id, size = 18 }: { name: string; id?: string; size?: number }) {
  const family = modelFamily(name, id);
  return family ? <LlmBrandIcon provider={family} size={size} /> : <MemoryRoundedIcon sx={{ fontSize: size, flexShrink: 0 }} />;
}
