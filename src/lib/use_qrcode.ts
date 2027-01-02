import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import useWebSocket, { ReadyState } from "react-use-websocket";
import { getConfig, saveConfig } from "./config";
import type { LoginMessage } from "./model";

const UPDATE_QRCODE_MESSAGE = '{ "type": "UPDATE_QR_CODE" }';
const SEND_INTERVAL = 1000 * 25;
const QRCODE_BASE_URL = "https://jaccount.sjtu.edu.cn/jaccount/confirmscancode";
const WEBSOCKET_BASE_URL = "wss://jaccount.sjtu.edu.cn/jaccount/sub";
const QRCODE_TIMEOUT = 1000 * 8;

export function useQRCode({
  onScanSuccess,
  onSavingChange,
}: {
  onScanSuccess?: (cookie: string) => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const [uuid, setUuid] = useState("");
  const [qrcode, setQrcode] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef(0);
  const loginPending = useRef(false);
  useEffect(() => () => { attempt.current++; }, []);

  const socketUrl = uuid ? WEBSOCKET_BASE_URL + "/" + uuid : null;
  const { sendMessage, lastMessage, readyState, getWebSocket } = useWebSocket(socketUrl);

  const fail = useCallback((message: string) => {
    setUuid("");
    setQrcode("");
    setLoading(false);
    setError(message);
  }, []);

  const showQRCode = useCallback(async () => {
    if (loginPending.current) return;
    const id = ++attempt.current;
    setUuid("");
    setLoading(true);
    setError("");
    setQrcode("");
    try {
      const nextUuid = await invoke<string | null>("get_uuid");
      if (attempt.current !== id) return;
      if (nextUuid) setUuid(nextUuid);
      else fail("jAccount 登录页没有返回扫码信息，请重新获取。");
    } catch {
      if (attempt.current === id) fail("暂时无法访问 jAccount 登录页，请稍后重试。");
    }
  }, [fail]);

  const handleScanSuccess = useCallback(async () => {
    if (!uuid || loginPending.current) return;
    const id = attempt.current;
    loginPending.current = true;
    setSaving(true);
    setLoading(false);
    setUuid("");
    setQrcode("");
    onSavingChange?.(true);
    try {
      const cookie = await invoke<string | null>("express_login", { uuid });
      if (attempt.current !== id) return;
      if (!cookie) {
        fail("扫码登录未完成，请重新扫码。");
        return;
      }
      const config = await getConfig(true);
      if (attempt.current !== id) return;
      await saveConfig({ ...config, ja_auth_cookie: cookie });
      if (attempt.current === id) onScanSuccess?.(cookie);
    } catch {
      if (attempt.current === id) fail("未能完成 jAccount 登录，请重新扫码。");
    } finally {
      loginPending.current = false;
      if (attempt.current === id) {
        setSaving(false);
        onSavingChange?.(false);
      }
    }
  }, [uuid, fail, onScanSuccess, onSavingChange]);

  const refreshQRCode = useCallback(() => {
    if (!uuid || readyState !== ReadyState.OPEN || loginPending.current) return;
    setLoading(true);
    sendMessage(UPDATE_QRCODE_MESSAGE);
  }, [uuid, readyState, sendMessage]);

  useEffect(() => {
    if (!uuid || readyState !== ReadyState.OPEN) return;
    refreshQRCode();
    const interval = window.setInterval(refreshQRCode, SEND_INTERVAL);
    return () => window.clearInterval(interval);
  }, [uuid, readyState, refreshQRCode]);

  // Updating the parent form changes its callbacks. Don't replay the last socket event.
  const processed = useRef<MessageEvent | null>(null);
  useEffect(() => {
    if (!uuid || !lastMessage || processed.current === lastMessage) return;
    processed.current = lastMessage;
    try {
      const message = JSON.parse(lastMessage.data) as LoginMessage;
      switch (message.type.toUpperCase()) {
        case "UPDATE_QR_CODE":
          if (!message.payload?.sig || message.payload.ts == null) {
            fail("二维码信息不完整，请重新获取。");
            return;
          }
          setQrcode(QRCODE_BASE_URL + "?uuid=" + uuid + "&ts=" + message.payload.ts + "&sig=" + message.payload.sig);
          setLoading(false);
          setError("");
          break;
        case "LOGIN":
          void handleScanSuccess();
          break;
      }
    } catch {
      fail("无法读取二维码信息，请重新获取。");
    }
  }, [lastMessage, uuid, fail, handleScanSuccess]);

  useEffect(() => {
    // On retry the library can still report CLOSED for the previous URL.
    if (socketUrl && readyState === ReadyState.CLOSED && getWebSocket()?.url === socketUrl && !loginPending.current) {
      fail("二维码连接已断开，请重新获取。");
    }
  }, [socketUrl, readyState, getWebSocket, fail]);

  useEffect(() => {
    if (!loading || !uuid) return;
    // Retrying an already pending request doesn't change the loading state.
    // Keep an independent deadline even when the socket never opens.
    const retry = window.setTimeout(refreshQRCode, QRCODE_TIMEOUT);
    const timeout = window.setTimeout(() => fail("二维码获取超时，请重新获取。"), QRCODE_TIMEOUT * 2);
    return () => {
      window.clearTimeout(retry);
      window.clearTimeout(timeout);
    };
  }, [loading, uuid, refreshQRCode, fail]);

  return { qrcode, showQRCode, refreshQRCode, loading, saving, error };
}
