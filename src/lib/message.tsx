import { Box, Button, CircularProgress, IconButton, Paper, Portal, Stack } from "@mui/material";
import { X } from "lucide-react";
import { floatingNoticeSx, noticeIcons } from "./feedback";
import { createContext, ReactNode, useContext, useEffect, useMemo, useState } from "react";

type MessageType = "success" | "error" | "warning" | "info" | "loading";

interface MessageOptions {
  key?: string;
  type?: MessageType;
  action?: { label: string; onClick: () => void };
  content: ReactNode;
  duration?: number;
}

interface MessageRecord extends Omit<MessageOptions, "key" | "type"> {
  id: string;
  type: MessageType;
}

export interface AppMessageApi {
  open: (options: MessageOptions) => void;
  destroy: (key?: string) => void;
  success: (content: ReactNode, duration?: number) => void;
  error: (content: ReactNode, duration?: number) => void;
  warning: (content: ReactNode, duration?: number) => void;
  info: (content: ReactNode, duration?: number) => void;
}

const noop = () => {};

const defaultApi: AppMessageApi = {
  open: noop,
  destroy: noop,
  success: noop,
  error: noop,
  warning: noop,
  info: noop,
};

const MessageContext = createContext<AppMessageApi>(defaultApi);

let globalMessageApi: AppMessageApi = defaultApi;


function Notice({ item, dismiss }: { item: MessageRecord; dismiss: AppMessageApi["destroy"] }) {
  const { id, type, content, action, duration = 3 } = item;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (duration === 0 || hovered || focused) return;
    const timer = window.setTimeout(() => dismiss(id), duration * 1000);
    return () => window.clearTimeout(timer);
  }, [item, id, duration, dismiss, hovered, focused]);

  const Icon = type === "loading" ? null : noticeIcons[type];
  return <Paper elevation={0} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    sx={{ pointerEvents: "auto", display: "flex", alignItems: "center", gap: 1, width: "fit-content", maxWidth: "100%",
      ...floatingNoticeSx, pl: 1.5, pr: 0.75, py: 0.75 }}>
    <Box sx={{ display: "flex", flexShrink: 0, color: type === "loading" ? "primary.main" : type + ".main" }}>
      {Icon ? <Icon size={18} aria-hidden /> : <CircularProgress color="inherit" size={16} aria-label="正在处理" />}
    </Box>
    <Box role={type === "error" || type === "warning" ? "alert" : "status"} sx={{
      typography: "body2", lineHeight: 1.5, fontWeight: 500, minWidth: 0, overflowWrap: "anywhere",
      maxHeight: "35vh", overflowY: "auto",
    }}>{content}</Box>
    {action && <Button size="small" onClick={() => { dismiss(id); action.onClick(); }}
      sx={{ typography: "body2", fontWeight: 600, lineHeight: 1.5, minWidth: 0, flexShrink: 0, px: 0.75, py: 0.5 }}>
      {action.label}
    </Button>}
    <IconButton aria-label="关闭提示" size="small" onClick={() => dismiss(id)} sx={{ color: "text.secondary", p: 0.75 }}>
      <X size={16} />
    </IconButton>
  </Paper>;
}

export function AppMessageProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const api = useMemo<AppMessageApi>(() => {
    const remove = (id?: string) => {
      if (!id) {
        setMessages([]);
        return;
      }
      setMessages((prev) => prev.filter((message) => message.id !== id));
    };

    return {
      open: ({ key, type = "info", ...options }) => {
        const id = key ?? `${Date.now()}-${Math.random()}`;
        setMessages((prev) => {
          const next = prev.filter((message) => message.id !== id);
          return [...next, { id, type, ...options }];
        });
      },
      destroy: remove,
      success: (content, duration) =>
        api.open({ type: "success", content, duration }),
      error: (content, duration) =>
        api.open({ type: "error", content, duration }),
      warning: (content, duration) =>
        api.open({ type: "warning", content, duration }),
      info: (content, duration) =>
        api.open({ type: "info", content, duration }),
    };
  }, []);

  globalMessageApi = api;

  return (
    <MessageContext.Provider value={api}>
      {children}
      <Portal>
        <Stack spacing={1} sx={{
          position: "fixed", top: "calc(var(--bar-height, 56px) + 10px)", left: "50%", transform: "translateX(-50%)",
          zIndex: 1600, width: "min(480px, calc(100vw - 24px))", alignItems: "center", pointerEvents: "none",
        }}>
          {messages.map(item => <Notice key={item.id} item={item} dismiss={api.destroy} />)}
        </Stack>
      </Portal>
    </MessageContext.Provider>
  );
}

export function useAppMessage(): [AppMessageApi, null] {
  return [useContext(MessageContext), null];
}

export function appMessage() {
  return globalMessageApi;
}
