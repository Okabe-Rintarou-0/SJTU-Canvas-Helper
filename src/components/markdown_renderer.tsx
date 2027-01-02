import { memo, useContext, useMemo, useState } from "react";
import { Code2 } from "lucide-react";
import styles from "../css/markdown.module.css";
import { decodePreviewText } from "../lib/preview_bytes";
import type { PreviewRendererProps } from "../lib/preview_format";
import { ReferenceContext, citationLinks } from "./agent_citations";
import MarkdownContent from "./markdown_content";
import { PreviewButton } from "./preview_controls";
import TextDocument from "./text_document";

const RenderMarkdown = memo(MarkdownContent);

export default function MarkdownRenderer({ document: { fileData } }: PreviewRendererProps) {
  const references = useContext(ReferenceContext);
  const data = useMemo(() => fileData ? decodePreviewText(fileData) : "", [fileData]);
  const [source, setSource] = useState(false);
  return <TextDocument text={data} tools={
    <PreviewButton label={source ? "显示渲染结果" : "查看 Markdown 源码"} pressed={source}
      onClick={() => setSource(!source)}><Code2 /></PreviewButton>}>
    {!data ? "文件为空。" : source ? <pre>{data}</pre> : <div className={styles.markdown}>
      <RenderMarkdown components={references ? citationLinks : undefined} recoverCjkStrong renderMermaid highlightCode>
        {data}
      </RenderMarkdown>
    </div>}
  </TextDocument>;
}
