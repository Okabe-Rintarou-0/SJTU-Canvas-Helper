import { useEffect, useRef, useState, type RefObject } from "react";
import { Box, Button, Stack, Tooltip, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useAppMessage } from "../lib/message";
import { ScanQrCode, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import CodeWorker from "../lib/live_code.worker?worker";

export function useLiveCode(media: RefObject<HTMLVideoElement>, source: string, active: boolean) {
  const [message] = useAppMessage();
  const lastSeen = useRef(0);
  const [enabled, enable] = useState(false);
  const [value, setValue] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setValue(""); setFailed(false);
    const video = media.current;
    if (!video || !enabled || !active) return;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) { setFailed(true); return; }
    let worker: Worker;
    try { worker = new CodeWorker(); } catch { setFailed(true); return; }
    let timer = 0;
    let misses = 0;
    let fast = false;
    let pending = false;
    let epoch = 0;
    let sent = 0;
    const reset = () => { epoch++; fast = false; misses = 0; setValue(""); };
    const stop = () => { clearTimeout(timer); reset(); worker.terminate(); };
    const fail = () => { stop(); setFailed(true); };
    const scan = () => {
      if (video.paused || video.ended || video.readyState < 3 || !video.videoWidth) {
        reset();
      } else if (!pending) {
        try {
          const scale = Math.min(1, 1440 / video.videoWidth, 1080 / video.videoHeight);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
          pending = true; sent = epoch;
          worker.postMessage(image, [image.data.buffer]);
          return;
        } catch { fail(); return; }
      }
      timer = window.setTimeout(scan, 1000);
    };
    worker.onmessage = ({ data }: MessageEvent<string>) => {
      pending = false;
      if (sent === epoch && data) {
        // A rotating QR and brief camera cuts are still the same attendance prompt.
        const now = Date.now();
        if (!fast && now - lastSeen.current > 15000) {
          void invoke("notify_live_attendance").catch(() => message.error("检测到签到码，系统通知发送失败"));
        }
        lastSeen.current = now;
        fast = true;
        misses = 0;
        setValue(data);
      } else if (++misses >= 3) reset();
      timer = window.setTimeout(scan, fast ? 450 : 4000);
    };
    worker.onerror = fail;
    video.addEventListener("pause", reset);
    video.addEventListener("waiting", reset);
    scan();
    return () => {
      video.removeEventListener("pause", reset);
      video.removeEventListener("waiting", reset);
      stop();
    };
  }, [active, enabled, media, source, message]);

  const toggle = <Tooltip describeChild title={failed ? "" : "仅在本机检测当前机位的交大签到码，发现时发送系统通知"}>
      <Button size="small" color={failed ? "warning" : enabled ? "primary" : "inherit"}
        aria-pressed={enabled} onClick={() => enable(!enabled)} startIcon={<ScanQrCode size={16} />}>
        {failed ? "画面不可读，请切换机位重试" : enabled ? "检测中" : "检测签到"}
      </Button>
    </Tooltip>;
  const panel = enabled && active && value && <Stack component="aside" aria-label="签到二维码" gap={1.5} alignItems="center"
    sx={{ flex: "0 0 auto", alignSelf: "center", width: "min(220px, 100%)", py: 1, px: 1 }}>
    <Stack direction="row" alignItems="center" gap={1} width="100%">
      <ScanQrCode size={18} />
      <Typography fontWeight={600} variant="body2" flex={1}>签到二维码</Typography>
      <Button color="inherit" size="small" sx={{ minWidth: 28 }} aria-label="停止检测" onClick={() => enable(false)}><X size={16} /></Button>
    </Stack>
    <Box sx={{ bgcolor: "white", border: 1, borderColor: "divider", borderRadius: 2, overflow: "hidden", width: "100%" }}>
      <QRCodeSVG value={value} includeMargin size={220} style={{ width: "100%", height: "auto", display: "block" }} />
    </Box>
  </Stack>;
  return { toggle, panel };
}
