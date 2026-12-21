import { Box, Link } from "@mui/material";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import Markdown from "react-markdown";
import { copyFeedbackQQGroup, feedbackQQGroup } from "../lib/community";
import { useAppMessage } from "../lib/message";

/** Keep release-note formatting inline within the surrounding list item. */
export function ChangeLogText({ children }: { children: string }) {
  const [message] = useAppMessage();
  return (
    <Box component="span" sx={{
      "& strong": { color: "text.primary", fontWeight: 700 },
      "& code": {
        fontFamily: "monospace", fontSize: "0.95em",
        bgcolor: "action.hover", borderRadius: 0.5, px: 0.5,
      },
    }}>
      <Markdown
        allowedElements={["p", "strong", "em", "code", "a", "br"]}
        unwrapDisallowed
        skipHtml
        components={{
          p: ({ children }) => <>{children}</>,
          a: ({ href, children }) => href === "#feedback-qq" ? (
            <Link component="button" type="button" variant="inherit" title="点击复制群号"
              sx={{ verticalAlign: "baseline", fontWeight: 600 }} onClick={() => void copyFeedbackQQGroup(message)}>
              {feedbackQQGroup}
            </Link>
          ) : (
            <Link href={href} target="_blank" rel="noreferrer" onClick={(event) => {
              if (!href?.startsWith("mailto:") || !("__TAURI_INTERNALS__" in window)) return;
              event.preventDefault();
              void openExternal(href).catch(() => message.error("未能打开邮件客户端，请复制邮箱地址后手动发送。"));
            }}>{children}</Link>
          ),
        }}
      >
        {children}
      </Markdown>
    </Box>
  );
}
