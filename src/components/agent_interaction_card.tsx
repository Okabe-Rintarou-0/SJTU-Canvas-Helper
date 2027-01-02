import { Alert, Box, Button, Checkbox, FormControl, FormControlLabel, FormGroup, FormHelperText, FormLabel, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import type { AgentInteraction, AgentInteractionField, AgentInteractionResponse, AgentInteractionValue } from "../lib/model";

function initialValues(fields: Record<string, AgentInteractionField>) {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => field.default === undefined ? [] : [[key, field.default]]));
}

function displayAnswer(field: AgentInteractionField, value: AgentInteractionValue): string {
  if (Array.isArray(value)) return value.map((item) => field.items?.anyOf?.find((option) => option.const === item)?.title ?? item).join("、");
  if (typeof value === "boolean") return value ? "是" : "否";
  return field.oneOf?.find((option) => option.const === value)?.title ?? String(value);
}

export default function AgentInteractionCard({ request, agent, response }: { request: AgentInteraction; agent?: string; response?: AgentInteractionResponse }) {
  const fields = request.schema?.properties ?? {};
  const decisions = request.approval ? fields.decision?.oneOf : undefined;
  const [values, setValues] = useState<Record<string, AgentInteractionValue>>(() => initialValues(fields));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const required = new Set(request.schema?.required ?? []);
  if (response) {
    const status = response.reason === "request_ended" ? request.approval ? "请求中断，未完成授权" : "请求中断，未完成回答"
      : response.action === "accept" ? request.approval ? "已授权" : "已回答"
      : response.action === "decline" ? request.approval ? "已拒绝" : "已跳过" : "已取消";
    const answers = response.action === "accept" ? response.content ?? {} : {};
    return <Stack spacing={0.25} sx={{ ml: 3, py: .5, minWidth: 0 }}>
      <Typography variant="caption" fontWeight={600} color={request.approval && response.action === "accept" ? "success.main" : "text.secondary"}>{status}</Typography>
      <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflowY: "auto" }}>{request.message}</Typography>
      {Object.entries(fields).flatMap(([key, field]) => answers[key] === undefined ? [] : [
        <Box key={key} sx={{ minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary">{field.title || key}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{displayAnswer(field, answers[key]) || "无"}</Typography>
        </Box>,
      ])}
    </Stack>;
  }
  const respond = async (action: "accept" | "decline" | "cancel", decision?: string) => {
    setSubmitting(true);
    setError(undefined);
    try {
      const content = decision ? { decision } : request.approval || action !== "accept" ? null : Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => {
        const value = values[key];
        if (field.type === "array") return required.has(key) || Array.isArray(value) && value.length ? [[key, value ?? []]] : [];
        if (value === undefined || value === "" && (field.type !== "string" || !required.has(key))) return [];
        return [[key, field.type === "number" || field.type === "integer" ? Number(value) : field.type === "boolean" ? value === true || value === "true" : value]];
      }));
      await invoke("resolve_agent_interaction", { id: request.id, action, content });
    } catch (error) {
      setError(String(error));
      setSubmitting(false);
    }
  };
  return <Box component="form" onSubmit={(event) => { event.preventDefault(); if (!decisions) void respond("accept"); }}
    sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 1.5, minWidth: 0 }}>
    <Stack spacing={1.25}>
      <Typography variant="caption" color="text.secondary">{agent && `${agent} · `}{request.approval ? "等待授权" : "需要你的回复"}</Typography>
      <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere",
        ...(request.approval && { maxHeight: "min(34vh, 320px)", overflowY: "auto", userSelect: "text",
          fontFamily: "monospace", bgcolor: "action.hover", px: 1, py: .75, borderRadius: 1 }) }}>{request.message}</Typography>
      {!request.approval && Object.entries(fields).map(([key, field]) => {
        if (field.type === "array") {
          const selected = Array.isArray(values[key]) ? values[key] : [];
          const options = field.items?.anyOf?.map((option) => ({ value: option.const, label: option.title }))
            ?? field.items?.enum?.map((option) => ({ value: option, label: option })) ?? [];
          const hint = [field.description, field.minItems ? `至少选择 ${field.minItems} 项` : undefined,
            field.maxItems !== undefined ? `最多选择 ${field.maxItems} 项` : undefined].filter(Boolean).join(" · ");
          return <FormControl key={key} disabled={submitting} required={required.has(key)}>
            <FormLabel>{field.title || key}</FormLabel>
            <FormGroup>{options.map(({ value, label }) => <FormControlLabel key={value} label={label}
              control={<Checkbox size="small" checked={selected.includes(value)}
                disabled={submitting || (!selected.includes(value) && field.maxItems !== undefined && selected.length >= field.maxItems)}
                onChange={(_, checked) => setValues((previous) => ({ ...previous,
                  [key]: checked ? [...selected, value] : selected.filter((item) => item !== value) }))} />} />)}</FormGroup>
            {hint && <FormHelperText>{hint}</FormHelperText>}
          </FormControl>;
        }
        const options = field.type === "boolean" ? [{ value: "true", label: "是" }, { value: "false", label: "否" }]
          : field.oneOf?.map((option) => ({ value: option.const, label: option.title })) ?? field.enum?.map((option) => ({ value: option, label: option }));
        const value = values[key] ?? "";
        return <TextField key={key} label={field.title || key} helperText={field.description} size="small" fullWidth
          required={required.has(key)} select={!!options} disabled={submitting}
          type={field.type === "number" || field.type === "integer" ? "number" : field.format === "uri" ? "url" : field.format === "email" ? "email" : field.format === "date" ? "date" : "text"}
          slotProps={{ htmlInput: { minLength: field.minLength, maxLength: Math.min(field.maxLength ?? 4000, 4000),
            min: field.minimum, max: field.maximum, step: field.type === "integer" ? 1 : "any" },
            ...(field.format === "date" && { inputLabel: { shrink: true } }) }}
          value={String(value)} onChange={(event) => setValues((previous) => ({ ...previous, [key]: event.target.value }))}>
          {options && !required.has(key) && <MenuItem value="">未选择</MenuItem>}
          {options?.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
        </TextField>;
      })}
      {!request.approval && <Typography variant="caption" color="text.secondary">仅填写与当前任务有关的信息，请勿输入密码或 API Key。</Typography>}
      {error && <Alert severity="error">{error}</Alert>}
      <Stack direction="row" spacing={0.5} justifyContent="flex-end" flexWrap="wrap">
        <Button size="small" color="inherit" disabled={submitting} onClick={() => void respond("cancel")}>取消</Button>
        <Button size="small" color="inherit" disabled={submitting} onClick={() => void respond("decline")}>{request.approval ? "拒绝" : "跳过"}</Button>
        {decisions ? decisions.map(({ const: value, title }) =>
          <Button key={value} type="button" size="small" variant={value === "once" ? "contained" : "outlined"}
            disabled={submitting} onClick={() => void respond("accept", value)}>{title}</Button>)
          : <Button size="small" type="submit" variant="contained" disabled={submitting}>{request.approval ? "允许本次" : "提交"}</Button>}
      </Stack>
    </Stack>
  </Box>;
}
