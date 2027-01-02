import { RefreshIcon } from "../lib/action_icons";

import ClearAllRoundedIcon from "@mui/icons-material/ClearAllRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import SubjectRoundedIcon from "@mui/icons-material/SubjectRounded";
import ExpandLessRoundedIcon from "@mui/icons-material/ExpandLessRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Tooltip,
  Divider,
  IconButton,
  InputAdornment,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { useCallback, useEffect, useMemo, useState } from "react";

import BasicLayout from "../components/layout";

import { clearNetworkLogs, listNetworkLogs } from "../lib/config";

import { useAppMessage } from "../lib/message";
import { DebugHttpHeader, NetworkRequestLog } from "../lib/model";
import ReactJson from "react-json-view-ts";

function JsonBlock({ value }: { value: unknown }) {
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1.5,
        overflow: "auto",
        borderRadius: "16px",
        bgcolor: "rgba(15, 23, 42, 0.92)",
        color: "#dbeafe",
        fontSize: "0.78rem",
        lineHeight: 1.65,
        fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
      }}
    >
      {JSON.stringify(value, null, 2)}
    </Box>
  );
}

function formatDuration(duration?: number | null) {
  if (duration == null) return "--";
  return `${duration} ms`;
}

function formatStatus(log: NetworkRequestLog) {
  if (log.error) return "失败";
  if (log.status == null) return "进行中";
  return `${log.status}`;
}

function hasJsonContentType(headers: DebugHttpHeader[]): boolean {
  return headers.some(
    (h) => h.name.toLowerCase() === "content-type" && h.value.toLowerCase().includes("application/json"),
  );
}

function QueryParamsTable({ url: urlProp }: { url: string }) {
  const params = useMemo(() => {
    const idx = urlProp.indexOf("?");
    if (idx === -1) return null;
    const search = urlProp.slice(idx + 1);
    const result: { name: string; value: string }[] = [];
    for (const part of search.split("&")) {
      const eq = part.indexOf("=");
      if (eq === -1) { result.push({ name: decodeURIComponent(part), value: "" }); continue; }
      result.push({
        name: decodeURIComponent(part.slice(0, eq)),
        value: decodeURIComponent(part.slice(eq + 1)),
      });
    }
    return result;
  }, [urlProp]);

  if (!params || params.length === 0) return null;

  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
        Query Parameters
      </Typography>
      <TableContainer sx={{ borderRadius: '16px', border: '1px solid', borderColor: 'divider', overflow: 'auto' }}>
        <Table size="small" sx={{ minWidth: 360 }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ fontWeight: 700, fontSize: "0.78rem", fontFamily: '"JetBrains Mono", "Cascadia Code", monospace', bgcolor: "action.hover", borderBottom: 2, width: "35%" }}>Name</TableCell>
              <TableCell sx={{ fontWeight: 700, fontSize: "0.78rem", fontFamily: '"JetBrains Mono", "Cascadia Code", monospace', bgcolor: "action.hover", borderBottom: 2 }}>Value</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {params.map((p) => (
              <TableRow key={p.name} sx={{ '&:hover': { bgcolor: 'action.hover' }, '&:last-child td': { border: 0 } }}>
                <TableCell sx={{ fontFamily: '"JetBrains Mono", "Cascadia Code", monospace', fontSize: "0.75rem", whiteSpace: "nowrap", color: "primary.main", fontWeight: 600 }}>{p.name}</TableCell>
                <TableCell sx={{ fontFamily: '"JetBrains Mono", "Cascadia Code", monospace', fontSize: "0.75rem", wordBreak: "break-all" }}>{p.value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  );
}

function HeadersTable({ headers }: { headers: DebugHttpHeader[] }) {
  const theme = useTheme();
  if (headers.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
        无
      </Typography>
    );
  }
  return (
    <TableContainer
      sx={{
        borderRadius: "16px",
        border: "1px solid",
        borderColor: alpha(theme.palette.divider, 0.2),
        overflow: "auto",
      }}
    >
      <Table size="small" sx={{ minWidth: 420 }}>
        <TableHead>
          <TableRow>
            <TableCell
              sx={{
                fontWeight: 700,
                fontSize: "0.78rem",
                fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
                bgcolor: alpha(theme.palette.background.default, 0.86),
                borderBottom: `2px solid ${alpha(theme.palette.divider, 0.3)}`,
                width: "30%",
              }}
            >
              Name
            </TableCell>
            <TableCell
              sx={{
                fontWeight: 700,
                fontSize: "0.78rem",
                fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
                bgcolor: alpha(theme.palette.background.default, 0.86),
                borderBottom: `2px solid ${alpha(theme.palette.divider, 0.3)}`,
              }}
            >
              Value
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {headers.map((header) => (
            <TableRow
              key={header.name}
              sx={{
                "&:hover": { bgcolor: alpha(theme.palette.primary.main, 0.04) },
                "&:last-child td": { border: 0 },
              }}
            >
              <TableCell
                sx={{
                  fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
                  fontSize: "0.75rem",
                  whiteSpace: "nowrap",
                  color: "primary.main",
                  fontWeight: 600,
                  borderColor: alpha(theme.palette.divider, 0.12),
                }}
              >
                {header.name}
              </TableCell>
              <TableCell
                sx={{
                  fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
                  fontSize: "0.75rem",
                  wordBreak: "break-all",
                  borderColor: alpha(theme.palette.divider, 0.12),
                }}
              >
                {header.value}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}


function formatRequestSummary(log: NetworkRequestLog) {
  return [
    `请求 ID：${log.id}`,
    `时间：${new Date(log.timestamp).toISOString()}`,
    `方法：${log.method}`,
    `地址：${log.url}`,
    `状态：${formatStatus(log)}`,
    `耗时：${formatDuration(log.duration_ms)}`,
    "已去敏，仅用于排查，不能直接重放请求。",
  ].join("\n");
}
export default function DebugPage() {
  const theme = useTheme();

  const [messageApi, contextHolder] = useAppMessage();
  const [logs, setLogs] = useState<NetworkRequestLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const toggleExpand = useCallback((id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: prev[id] === undefined ? false : !prev[id] }));
  }, []);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const nextLogs = await listNetworkLogs();
      setLogs(nextLogs);
      setCollapsed((prev) => {
        const ids = new Set(nextLogs.map((l) => l.id));
        const next = { ...prev };
        for (const key of Object.keys(next)) {
          if (!ids.has(key)) delete next[key];
        }
        return next;
      });
    } catch (error) {
      messageApi.error(`加载请求日志失败：${error}`);
    } finally {
      setLoading(false);
    }
  }, [messageApi]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const filteredLogs = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) {
      return logs;
    }
    return logs.filter((log) =>
      [
        log.method,
        log.url,
        log.source,
        formatStatus(log),
        log.error ?? "",
        log.request_body ?? "",
        ...log.request_headers.map((item) => `${item.name}:${item.value}`),
        ...log.response_headers.map((item) => `${item.name}:${item.value}`),
      ]
        .join("\n")
        .toLowerCase()
        .includes(query)
    );
  }, [keyword, logs]);

  const handleClear = useCallback(async () => {
    try {
      await clearNetworkLogs();
      setLogs([]);
      messageApi.success("已清空请求日志");
    } catch (error) {
      messageApi.error(`清空失败：${error}`);
    }
  }, [messageApi]);

  const handleCopySummary = useCallback(
    async (log: NetworkRequestLog) => {
      try {
        await navigator.clipboard.writeText(formatRequestSummary(log));
        messageApi.success("已复制脱敏请求摘要");
      } catch {
        messageApi.error("复制失败");
      }
    },
    [messageApi]
  );

  const handleCopy = useCallback(
    async (log: NetworkRequestLog) => {
      try {
        await navigator.clipboard.writeText(log.url);
        messageApi.success("已复制脱敏 URL，地址中的占位符不能直接用于请求");
      } catch {
        messageApi.error("复制失败");
      }
    },
    [messageApi]
  );

  return (
    <BasicLayout>
      {contextHolder}
      <Box sx={{ containerType: "inline-size" }}>
        <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap" sx={{
          position: "sticky", top: 0, bgcolor: "background.default", zIndex: 2, py: 1, borderBottom: 1, borderColor: "divider",
        }}>
          <Typography variant="subtitle1" fontWeight={700}>Debug 控制台</Typography>
          <Typography variant="caption" color="text.secondary">{filteredLogs.length} / {logs.length}</Typography>
          <TextField size="small" sx={{ flex: "1 1 210px" }} placeholder="搜索地址、状态、来源、错误信息"
            value={keyword} onChange={event => setKeyword(event.target.value)}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> }} />
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => void loadLogs()} disabled={loading}>刷新</Button>
          <Button size="small" color="inherit" startIcon={<ClearAllRoundedIcon />} onClick={() => void handleClear()} disabled={loading || !logs.length}>清空</Button>
        </Stack>
        <Typography variant="caption" color="text.secondary">请求元数据默认记录，仅保留最近 1000 条。复制摘要时不包含请求正文。</Typography>
        {!filteredLogs.length && <Typography py={4} textAlign="center" color="text.secondary">
          {loading ? "正在读取请求…" : logs.length ? "没有匹配的请求" : "暂无请求记录"}
        </Typography>}
        <Box sx={{
          "& .request": { display: "grid", alignItems: "center", gridTemplateColumns: "72px 58px minmax(0,1fr) 58px 80px 110px", columnGap: 1,
            textAlign: "left", flex: 1, minWidth: 0, fontFamily: "Consolas, monospace", fontSize: 12.5, minHeight: 34,
            "& > span": { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
          "@container (max-width: 740px)": { "& .request": { gridTemplateColumns: "65px 48px minmax(0,1fr) 48px 66px" }, "& .origin": { display: "none" } },
          "@container (max-width: 500px)": { "& .request": { gridTemplateColumns: "45px minmax(0,1fr) 44px" }, "& .time": { display: "none" } },
        }}>
          {filteredLogs.map(log => (
            <Box key={log.id} sx={{ borderBottom: 1, borderColor: "divider", contentVisibility: "auto", containIntrinsicSize: "auto 35px" }}>
              <Stack direction="row" alignItems="center" sx={{ "&:hover": { bgcolor: "action.hover" } }}>
                <ButtonBase className="request" onClick={() => toggleExpand(log.id)} aria-expanded={collapsed[log.id] === false}>
                  <Box component="span" className="time" color="text.secondary" title={new Date(log.timestamp).toLocaleString()}>{new Date(log.timestamp).toLocaleTimeString("zh-CN", { hour12: false })}</Box>
                  <Box component="span" fontWeight={700}>{log.method}</Box>
                  <span title={log.url}>{log.url}</span>
                  <Box component="span" textAlign="right" color={log.error || (log.status ?? 0) >= 400 ? "error.main" : log.ok ? "success.main" : "text.secondary"}>{formatStatus(log)}</Box>
                  <Box component="span" className="time" textAlign="right">{formatDuration(log.duration_ms)}</Box>
                  <Box component="span" className="origin" color="text.secondary" title={log.source}>{log.source}</Box>
                </ButtonBase>
                <Tooltip title="复制地址"><IconButton size="small" onClick={() => void handleCopy(log)}><ContentCopyRoundedIcon sx={{ fontSize: 16 }} /></IconButton></Tooltip>
                <Tooltip title="复制请求摘要"><IconButton size="small" onClick={() => void handleCopySummary(log)}><SubjectRoundedIcon sx={{ fontSize: 16 }} /></IconButton></Tooltip>
                <IconButton size="small" onClick={() => toggleExpand(log.id)} aria-label={collapsed[log.id] !== false ? "展开请求详情" : "收起请求详情"}>
                  {collapsed[log.id] !== false ? <ExpandMoreRoundedIcon fontSize="small" /> : <ExpandLessRoundedIcon fontSize="small" />}
                </IconButton>
              </Stack>
              {collapsed[log.id] === false && <Stack spacing={1.5} p={1.5} sx={{ bgcolor: "action.hover" }}>
                  {log.error ? (
                    <Alert severity="error" sx={{ borderRadius: "16px" }}>
                      {log.error}
                    </Alert>
                  ) : null}

                  <Divider />

                  <Box
                    sx={{
                      display: "grid",
                      gap: 2,
                      gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" },
                    }}
                  >
                    <Stack spacing={1}>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        Request Headers
                      </Typography>
                      <HeadersTable headers={log.request_headers} />
                      <Box sx={{ mt: 1 }}>
                        <QueryParamsTable url={log.url} />
                      </Box>
                    </Stack>

                    <Stack spacing={1}>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        Response Headers
                      </Typography>
                      <HeadersTable headers={log.response_headers} />
                    </Stack>
                  </Box>

                  <Stack spacing={1}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                      Request Body
                    </Typography>
                    {log.request_body ? (
                      <>
                       <JsonBlock value={log.request_body} />
                       {log.request_body_truncated ? (
                         <Typography variant="caption" color="warning.main">
                           仅展示脱敏摘要，原始请求正文不记录。
                         </Typography>
                       ) : null}
                     </>
                   ) : (
                     <Typography variant="body2" color="text.secondary">
                       不记录请求正文
                     </Typography>
                   )}
                 </Stack>
                  <Stack spacing={1}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                      Response Body
                    </Typography>
                    {log.response_body ? (
                      <>
                        {(() => {
                          try {
                            const parsed = JSON.parse(log.response_body!);
                            if (hasJsonContentType(log.response_headers)) {
                              return (
                                <Box
                                  sx={{
                                    p: 1.5,
                                    borderRadius: "16px",
                                    bgcolor: "transparent",
                                  }}
                                >
                                  <ReactJson
                                    style={{ fontSize: "0.78rem" }}
                                    src={parsed}
                                    collapsed={2}
                                  />
                                </Box>
                              );
                            }
                          } catch { /* noop */ }
                          return <JsonBlock value={log.response_body} />;
                        })()}
                        {log.response_body_truncated ? (
                          <Typography variant="caption" color="warning.main">
                            仅展示脱敏摘要，原始响应正文不记录。
                          </Typography>
                        ) : null}
                      </>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        不记录响应正文
                      </Typography>
                    )}
                  </Stack>
                  <Divider />

                  <Stack spacing={1}>
                    <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        请求摘要
                      </Typography>
                      <IconButton
                        size="small"
                        onClick={() => void handleCopySummary(log)}
                        aria-label="复制请求摘要"
                        sx={{
                          color: theme.palette.mode === "dark" ? alpha("#e2e8f0", 0.7) : "text.secondary",
                          bgcolor: alpha(theme.palette.primary.main, 0.08),
                          width: 26,
                          height: 26,
                          borderRadius: "8px",
                          "&:hover": { bgcolor: alpha(theme.palette.primary.main, 0.18) },
                        }}
                      >
                        <ContentCopyRoundedIcon sx={{ fontSize: 13 }} />
                      </IconButton>
                    </Stack>
                    <Box
                      sx={{
                        p: 1.5,
                        borderRadius: "14px",
                        bgcolor: "rgba(15, 23, 42, 0.92)",
                        color: "#dbeafe",
                        fontSize: "0.78rem",
                        lineHeight: 1.65,
                        fontFamily: '"JetBrains Mono", "Cascadia Code", monospace',
                        overflow: "auto",
                        maxHeight: 200,
                      }}
                    >
                      <Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                        {formatRequestSummary(log)}
                      </Box>
                    </Box>
                  </Stack>
              </Stack>}
            </Box>
          ))}
        </Box>
      </Box>
    </BasicLayout>
  );
}
