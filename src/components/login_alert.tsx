import { Box, Button, CircularProgress, Stack, Typography } from "@mui/material";
import { QRCodeSVG } from "qrcode.react";
import { useEffect } from "react";
import { RefreshIcon } from "../lib/action_icons";
import { useQRCode } from "../lib/hooks";

export function LoginAlert({ onScanSuccess, onSavingChange }: {
  onScanSuccess?: (cookie: string) => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const { qrcode, showQRCode, refreshQRCode, loading, saving, error } = useQRCode({ onScanSuccess, onSavingChange });
  useEffect(() => { void showQRCode(); }, [showQRCode]);

  return <Stack direction="row" alignItems="center" flexWrap="wrap" gap={2} sx={{ py: 1 }}>
    {qrcode && <Box sx={{ width: 184, maxWidth: "100%", lineHeight: 0, overflow: "hidden", borderRadius: 1 }}>
      <QRCodeSVG value={qrcode} size={184} level="M" includeMargin role="img" aria-label="jAccount 登录二维码"
        style={{ width: "100%", height: "auto" }} />
    </Box>}
    <Stack gap={0.75} alignItems="flex-start" sx={{ flex: "1 1 178px" }}>
      {error && <Typography role="alert" variant="body2" color="error">{error}</Typography>}
      {qrcode ? <>
        <Typography variant="body2">使用微信扫码，在手机上确认登录</Typography>
        <Button size="small" startIcon={<RefreshIcon size={15} />} onClick={refreshQRCode}>刷新二维码</Button>
      </> : loading || saving ? <Stack direction="row" gap={1.5} alignItems="center" role="status">
        <CircularProgress size={17} />
        <Typography variant="body2" color="text.secondary">{saving ? "正在完成登录…" : "正在获取登录二维码…"}</Typography>
      </Stack> : <Button size="small" startIcon={<RefreshIcon size={15} />} onClick={() => void showQRCode()}>重新获取二维码</Button>}
    </Stack>
  </Stack>;
}
