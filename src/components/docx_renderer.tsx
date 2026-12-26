import { Box } from "@mui/material";
import { renderAsync } from "docx-preview";
import { useContext, useEffect, useId, useRef, useState } from "react";
import type { PreviewRendererProps } from "../lib/preview_format";
import { PreviewErrorContext } from "./preview_error";
import { PreviewLoading } from "./renderers";
import TextDocument from "./text_document";

export default function DocxRenderer({ document: { fileData } }: PreviewRendererProps) {
  const container = useRef<HTMLDivElement>(null);
  const reportFailure = useContext(PreviewErrorContext);
  const [width, setWidth] = useState(0);
  const className = "docx" + useId().replace(/\W/g, "");

  useEffect(() => {
    const root = container.current;
    if (!root || !fileData) return;
    const content = document.createElement("div");
    let active = true;
    void renderAsync(fileData, content, undefined, {
      className, renderAltChunks: false, useBase64URL: true,
    }).then(() => {
      if (!active) return;
      root.replaceChildren(content);
      const sections = Array.from(content.querySelectorAll("section"));
      if (!sections.length) throw new Error("Empty document");
      setWidth(Math.max(1, ...sections.map(section => section.offsetWidth)));
    }).catch(() => {
      if (active) reportFailure?.("无法读取 Word 文档，请检查文件是否损坏或受密码保护。");
    });
    return () => { active = false; content.remove(); };
  }, [fileData, reportFailure, className]);

  return <TextDocument pageWidth={width}>
    {!width && <PreviewLoading label="正在排版 Word 文档…" />}
    <Box ref={container} sx={{ ["& ." + className + "-wrapper"]: {
      p: "0 !important", background: "transparent !important", width: "max-content", minWidth: "100%",
    } }} />
  </TextDocument>;
}
