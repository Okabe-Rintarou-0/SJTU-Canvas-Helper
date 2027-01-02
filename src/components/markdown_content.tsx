import type { Root } from "hast";
import type { PhrasingContent, Root as MarkdownRoot } from "mdast";
import { Box } from "@mui/material";
import { createElement, lazy, Suspense, useMemo } from "react";
import Markdown from "react-markdown";
import type { Components, Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { SKIP, visit } from "unist-util-visit";
import "katex/dist/katex.min.css";

import MermaidDiagram from "./mermaid_diagram";
import styles from "../css/markdown.module.css";

// Some CLIs emit LaTeX delimiters that CommonMark consumes as escapes.
// Normalize only prose, leaving fenced snippets, inline code and Mermaid intact.
function normalizeAgentMath(source: string) {
  if (!/\\[[(]/.test(source)) return source;
  let fence: string | undefined;
  const lines = source.split("\n");
  const delimiter = /^([ \t>]*)(\x60{3,}|~{3,})(.*)$/;
  const prose = /(\x60+)[^\n]*?\1|\\\\|\\\((.+?)\\\)|\\\[(.+?)\\\]/g;
  let block = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = delimiter.exec(line);
    if (fence) {
      if (match && match[2].startsWith(fence) && !match[3].trim()) fence = undefined;
      continue;
    }
    if (match) { fence = match[2]; block = -1; continue; }
    if (line.trim() === "\\[") { block = i; continue; }
    if (block !== -1 && line.trim() === "\\]") {
      lines[block] = lines[block].replace("\\[", () => "$");
      lines[i] = line.replace("\\]", () => "$");
      block = -1;
      continue;
    }
    lines[i] = line.replace(prose, (raw, code, inline, display) => {
      if (code || !(inline || display)) return raw;
      if (display && line.trim() === raw) return "$\n" + display + "\n$";
      return "$" + (inline ?? display) + "$";
    });
  }
  return lines.join("\n");
}

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins: Options["rehypePlugins"] = [[rehypeKatex, { errorColor: "inherit" }]];
const inlineFormula = /^\$((?:\\.|[^\\$\r\n])+)\$$/;

function rehypeRecoverWrappedMath() {
  return (tree: Root) => {
    visit(tree, "element", (node, _, parent) => {
      if (node.tagName !== "code" || node.properties.className || (parent?.type === "element" && parent.tagName === "pre")) return;
      const [child] = node.children;
      if (node.children.length !== 1 || child.type !== "text") return;
      const formula = inlineFormula.exec(child.value)?.[1];
      if (!formula?.trim()) return;
      node.properties.className = ["math-inline"];
      child.value = formula;
    });
  };
}

function remarkRecoverCjkStrong() {
  return (tree: MarkdownRoot, file: { value: unknown }) => {
    const source = String(file.value);
    visit(tree, "text", (node, index, parent) => {
      if (!parent || index === undefined || parent.type === "link" || parent.type === "linkReference") return;
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined || source.slice(start, end) !== node.value) return;

      // CommonMark treats the closing delimiter as an opener when punctuation
      // inside the bold span touches the following word in compact CJK prose.
      const pattern = /(?<!\*)\*\*([^*\r\n]+?[。！？：；，、])[ \t]*\*\*(?=[\p{L}\p{N}])/gu;
      const parts: PhrasingContent[] = [];
      let offset = 0;
      for (const match of node.value.matchAll(pattern)) {
        if (match.index > offset) parts.push({ type: "text", value: node.value.slice(offset, match.index) });
        parts.push({ type: "strong", children: [{ type: "text", value: match[1] }] });
        offset = match.index + match[0].length;
      }
      if (parts.length === 0) return;
      if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
      (parent.children as PhrasingContent[]).splice(index, 1, ...parts);
      return [SKIP, index + parts.length];
    });
  };
}

// Markdown parsers accept unclosed fences at EOF. Only defer that final block.
function deferOpenDiagram() {
  return (tree: MarkdownRoot, file: { value: unknown }) => {
    visit(tree, "code", node => {
      if (node.lang !== "mermaid" || !node.position) return;
      const raw = String(file.value).slice(node.position.start.offset, node.position.end.offset);
      const fence = /^(`{3,}|~{3,})/.exec(raw)?.[1];
      const last = raw.slice(raw.lastIndexOf("\n") + 1).replace(/^[> \t]*/, "").trimEnd();
      if (fence && (!last.startsWith(fence) || [...last].some(ch => ch !== fence[0]))) node.lang = "text";
    });
  };
}

const remarkFilePlugins = [...remarkPlugins, remarkRecoverCjkStrong];

const rehypeAssistantPlugins = [rehypeRecoverWrappedMath, ...rehypePlugins];

function PlainCode({ source, language }: { source: string; language: string }) {
  return <code className={`language-${language}`}>{source}</code>;
}

const HighlightedCode = lazy(() => import("./highlighted_agent_code").catch(() => ({ default: PlainCode })));

export default function MarkdownContent({ children, components, recoverWrappedMath = false, recoverCjkStrong = false,
  streaming = false, renderMermaid = false, highlightCode = false }: {
  children: string;
  components?: Components;
  recoverWrappedMath?: boolean;
  recoverCjkStrong?: boolean;
  renderMermaid?: boolean;
  streaming?: boolean;
  highlightCode?: boolean;
}) {
  const plugins = useMemo(() => {
    const base = recoverCjkStrong ? remarkFilePlugins : remarkPlugins;
    return streaming ? [...base, deferOpenDiagram] : base;
  }, [recoverCjkStrong, streaming]);
  const markdownComponents = useMemo<Components | undefined>(() => {
    if (!renderMermaid && !highlightCode) return components;
    const DefaultPre = components?.pre ?? "pre";
    return {
      ...components,
      pre: ({ node, ...props }) => {
        const code = node?.children[0];
        if (code?.type === "element" && code.tagName === "code" && Array.isArray(code.properties.className)) {
          const name = code.properties.className.find((className): className is string =>
            typeof className === "string" && className.startsWith("language-"));
          const language = name?.slice("language-".length).toLowerCase();
          if (language && code.children.every((child) => child.type === "text")) {
            const source = code.children.map((child) => child.value).join("");
            if (language === "mermaid" && renderMermaid) return <MermaidDiagram source={source} />;
            // Skip autodetection and avoid blocking the UI on very large blocks.
            if (highlightCode && language !== "mermaid" && source.length <= 20_000) {
              props.children = <Suspense fallback={props.children}>
                <HighlightedCode source={source} language={language} />
              </Suspense>;
            }
          }
        }
        return typeof DefaultPre === "string" ? createElement(DefaultPre, props) : <DefaultPre node={node} {...props} />;
      },
    };
  }, [components, highlightCode, renderMermaid]);
  return (
    <Box className={styles.content} sx={{
      "& :where(:not(pre, button) > code)": {
        fontSize: "0.9em", px: 0.5, py: 0.15, borderRadius: "4px", overflowWrap: "anywhere",
        bgcolor: "color-mix(in srgb, currentColor 9%, transparent)",
      },
      "& blockquote": {
        mx: 0, my: 1.25, paddingInlineStart: 1.25,
        borderInlineStart: "3px solid color-mix(in srgb, currentColor 24%, transparent)",
        "& > :first-child": { mt: 0 }, "& > :last-child": { mb: 0 },
      },
    }}>
      <Markdown remarkPlugins={plugins} rehypePlugins={recoverWrappedMath ? rehypeAssistantPlugins : rehypePlugins} components={markdownComponents}>
        {recoverWrappedMath ? normalizeAgentMath(children) : children}
      </Markdown>
    </Box>
  );
}
