import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import useWebSocket, { ReadyState } from "react-use-websocket";
import { getConfig, saveConfig } from "./config";
import { LOG_LEVEL_ERROR, type LoginMessage } from "./model";
import { consoleLog } from "./utils";

const UPDATE_QRCODE_MESSAGE = '{ "type": "UPDATE_QR_CODE" }';
const SEND_INTERVAL = 1000 * 25;
const QRCODE_BASE_URL = "https://jaccount.sjtu.edu.cn/jaccount/confirmscancode";
const WEBSOCKET_BASE_URL = "wss://jaccount.sjtu.edu.cn/jaccount/sub";
const QRCODE_TIMEOUT = 1000 * 8;

export function useQRCode({
  onScanSuccess,
  onSavingChange,
}: {
  onScanSuccess?: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const [uuid, setUuid] = useState<string>("");
  const [qrcode, setQrcode] = useState<string>("");
  const [wsURL, setWsURL] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const hasRetriedRef = useRef(false);
  const uuidRef = useRef("");
  const mountedRef = useRef(true);
  const loginPendingRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const { sendMessage, lastMessage, readyState } = useWebSocket(
    wsURL,
    undefined,
    wsURL.length > 0
  );

  const showQRCode = useCallback(async () => {
    setLoading(true);
    setError("");
    setQrcode("");
    hasRetriedRef.current = false;
    try {
      const nextUuid = await invoke<string | null>("get_uuid");
      if (!mountedRef.current) return;
      if (nextUuid) {
        uuidRef.current = nextUuid;
        setUuid(nextUuid);
        setWsURL(`${WEBSOCKET_BASE_URL}/${nextUuid}`);
        return;
      }
    } catch { /* Fall through to the retryable error. */ }
    if (mountedRef.current) {
      setLoading(false);
      setError("未能获取登录二维码，请检查网络后重试。");
    }
  }, []);

  const handleScanSuccess = async () => {
    if (!mountedRef.current || loginPendingRef.current) return;
    loginPendingRef.current = true;
    onSavingChange?.(true);
    try {
      const cookie = await invoke<string | null>("express_login", { uuid: uuidRef.current || uuid });
      if (!mountedRef.current) return;
      if (!cookie) {
        setError("扫码登录未完成，请重新扫码。");
        return;
      }
      const config = await getConfig(true);
      if (!mountedRef.current) return;
      await saveConfig({ ...config, ja_auth_cookie: cookie });
      if (mountedRef.current) onScanSuccess?.();
    } catch (e) {
      if (!mountedRef.current) return;
      setError("扫码登录未能保存，请重新扫码或稍后重试。");
      consoleLog(LOG_LEVEL_ERROR, e);
    } finally {
      loginPendingRef.current = false;
      if (mountedRef.current) onSavingChange?.(false);
    }
  };

  useEffect(() => {
    if (readyState == ReadyState.OPEN) {
      sendMessage(UPDATE_QRCODE_MESSAGE);
      const handle = setInterval(() => {
        refreshQRCode();
      }, SEND_INTERVAL);
      return () => {
        clearInterval(handle);
      };
    }
  }, [readyState]);

  useEffect(() => {
    if (!wsURL || readyState !== ReadyState.CLOSED || qrcode) {
      return;
    }
    setLoading(false);
    setError("二维码连接未建立成功，请重新获取。");
  }, [readyState, wsURL, qrcode]);

  useEffect(() => {
    if (lastMessage) {
      try {
        const loginMessage = JSON.parse(lastMessage.data) as LoginMessage;
        switch (loginMessage.type.toUpperCase()) {
          case "UPDATE_QR_CODE":
            handleUpdateQrcode(loginMessage);
            break;
          case "LOGIN":
            handleScanSuccess();
            break;
        }
      } catch (e) {
        consoleLog(LOG_LEVEL_ERROR, e);
      }
    }
  }, [lastMessage]);

  useEffect(() => {
    if (!loading || qrcode || !wsURL) {
      return;
    }

    const timeout = window.setTimeout(() => {
      if (!hasRetriedRef.current) {
        hasRetriedRef.current = true;
        refreshQRCode();
        return;
      }
      setLoading(false);
      setError("二维码获取超时，请重新获取。");
    }, QRCODE_TIMEOUT);

    return () => window.clearTimeout(timeout);
  }, [loading, qrcode, wsURL]);

  const handleUpdateQrcode = (loginMessage: LoginMessage) => {
    const payload = loginMessage.payload;
    const qrcode = `${QRCODE_BASE_URL}?uuid=${uuidRef.current || uuid}&ts=${payload.ts}&sig=${payload.sig}`;
    setQrcode(qrcode);
    setLoading(false);
    setError("");
  };

  const refreshQRCode = () => {
    setLoading(true);
    setError("");
    sendMessage(UPDATE_QRCODE_MESSAGE);
  };

  return { qrcode, showQRCode, refreshQRCode, loading, error };
}
