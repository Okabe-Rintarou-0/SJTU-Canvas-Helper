import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Typography } from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import type { PreviewRendererProps } from "../lib/preview_format";
import { decodePreviewText } from "../lib/preview_bytes";
import { CopyButton, FindControls, PreviewToolbar, WrapButton, ZoomControls } from "./preview_controls";
import { FilePreviewContext } from "./preview_pdf_question";
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, EditorView, lineNumbers } from "@codemirror/view";
import { usePreviewWrap } from "./use_preview_wrap";
import { usePreviewZoom } from "./use_preview_zoom";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-async-light";
import createSyntaxElement from "react-syntax-highlighter/dist/esm/create-element";
import coy from "react-syntax-highlighter/dist/esm/styles/prism/coy";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";
import RendererShell from "./renderer_shell";

const LAZY_THRESHOLD_LINES = 5_000;
const LAZY_THRESHOLD_CHARS = 500_000;

type SyntaxRenderer = NonNullable<SyntaxHighlighterProps["renderer"]>;
type SyntaxNode = Parameters<SyntaxRenderer>[0]["rows"][number];

const languageAliases: Record<string, string> = {
  py: "python", js: "javascript", ts: "typescript", md: "markdown", rb: "ruby",
  sh: "bash", zsh: "bash", html: "markup", xml: "markup", cs: "csharp",
  h: "c", hpp: "cpp", cc: "cpp", cxx: "cpp", rs: "rust", yml: "yaml",
};

const syntaxStyle = {
  margin: 0, minHeight: "100%", borderRadius: 0, padding: "20px", background: "transparent",
};

function renderSearchMatches(matches: number[], length: number): SyntaxRenderer {
  return ({ rows, stylesheet, useInlineStyles }) => {
    let offset = 0;
    let matchIndex = 0;
    const annotate = (node: SyntaxNode): SyntaxNode[] => {
      if (node.type === "element") {
        // A wrapped line owns its number, but the number is not part of the source.
        if (node.properties?.className?.includes("linenumber")) return [node];
        return [{ ...node, children: node.children?.flatMap(annotate) }];
      }

      const text = String(node.value ?? "");
      const tokenStart = offset;
      let position = tokenStart;
      offset += text.length;
      const parts: SyntaxNode[] = [];
      const appendText = (end: number) => {
        if (end > position) parts.push({ type: "text", value: text.slice(position - tokenStart, end - tokenStart) });
        position = end;
      };
      while (matchIndex < matches.length && matches[matchIndex] < offset) {
        const start = Math.max(position, matches[matchIndex]);
        const end = Math.min(offset, matches[matchIndex] + length);
        appendText(start);
        parts.push({
          type: "element", tagName: "mark",
          properties: { className: [], "data-code-match": matchIndex },
          children: [{ type: "text", value: text.slice(start - tokenStart, end - tokenStart) }],
        });
        position = end;
        if (end < matches[matchIndex] + length) break;
        matchIndex++;
      }
      appendText(offset);
      return parts;
    };
    return rows.flatMap(annotate).map((node, key) =>
      createSyntaxElement({ node, key, stylesheet, useInlineStyles }));
  };
}

// Read-only CodeMirror virtualizes variable-height lines, including when the pane
// is resized. Keep the same document and scroll anchor across search and wrap changes.
function LargeText({ text, wrap, matches, current, length }: {
  text: string; wrap: boolean; matches: number[]; current: number; length: number;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>();
  const position = useContext(FilePreviewContext)?.position;
  const wrapping = useMemo(() => new Compartment(), []);
  const highlights = useMemo(() => new Compartment(), []);
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: parent.current!,
      doc: text,
      extensions: [
        EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(),
        EditorView.contentAttributes.of({ role: "document", "aria-label": "文件内容", tabindex: "0" }),
        wrapping.of([]), highlights.of([]),
        EditorView.domEventHandlers({ scroll: (_, v) => {
          if (position) position.current.scrollTop = v.scrollDOM.scrollTop;
        } }),
      ],
    });
    editor.current = view;
    view.scrollDOM.scrollTop = position?.current.scrollTop ?? 0;
    return () => { editor.current = undefined; view.destroy(); };
  }, [text, position, wrapping, highlights]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [text, position, wrapping, wrap]);

  useLayoutEffect(() => {
    const marks = matches.map((from, index) => Decoration.mark({ tagName: "mark",
      attributes: { "data-code-match": String(index), ...(index === current && { "data-active-match": "" }) },
    }).range(from, from + length));
    const effects = [highlights.reconfigure(EditorView.decorations.of(Decoration.set(marks)))];
    const target = matches[current];
    if (target !== undefined) effects.push(EditorView.scrollIntoView(target, { y: "center" }));
    editor.current?.dispatch({ effects });
  }, [text, position, highlights, matches, current, length]);

  return <Box ref={parent} sx={{ height: "100%",
    "& .cm-editor": { height: "100%" },
    "& .cm-scroller": { fontFamily: "Consolas, Monaco, monospace", lineHeight: "inherit", overscrollBehavior: "contain" },
    "& .cm-gutters": { bgcolor: "background.paper", color: "text.secondary", borderColor: "divider" },
  }} />;
}

const MAX_MATCHES = 10_000;

export default function CodeRenderer({ document: { fileData, fileType: language } }: PreviewRendererProps) {
  const theme = useTheme();
  const syntaxRef = useRef<HTMLDivElement>(null);
  const matchesByIndex = useRef(new Map<number, HTMLElement[]>());
  const activeMarks = useRef<HTMLElement[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentMatch, setCurrentMatch] = useState(0);
  const [showHighlight, setShowHighlight] = useState(false);
  const position = useContext(FilePreviewContext)?.position;
  const wrapping = usePreviewWrap();
  const zoom = usePreviewZoom(0.7, 2.5);
  const lineHeight = Math.round(21 * zoom.scale);
  const fontSize = Math.round(14 * zoom.scale);
  const original = useMemo(() => fileData ? decodePreviewText(fileData) : "", [fileData]);
  const data = useMemo(() => original.replace(/\r\n?/g, "\n"), [original]);
  const lines = useMemo(() => {
    let count = 1;
    for (let i = data.indexOf("\n"); i !== -1; i = data.indexOf("\n", i + 1)) count++;
    return count;
  }, [data]);
  const isLarge = lines > LAZY_THRESHOLD_LINES || data.length > LAZY_THRESHOLD_CHARS;
  const shownAsSyntax = !isLarge || showHighlight;

  const matches = useMemo(() => {
    if (!searchQuery.trim()) return [];
    // Case folding the entire document can shift offsets (e.g. dotted I).
    const literal = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const indices: number[] = [];
    for (let match = literal.exec(data); match && indices.length < MAX_MATCHES; match = literal.exec(data)) {
      indices.push(match.index);
    }
    return indices;
  }, [data, searchQuery]);

  const code = useMemo(() => shownAsSyntax && (
    <SyntaxHighlighter
      language={languageAliases[language] ?? language}
      codeTagProps={{ className: "language-" + language }}
      style={theme.palette.mode === "dark" ? oneDark : coy}
      showLineNumbers
      wrapLines
      lineProps={{ className: "preview-code-line" }}
      lineNumberStyle={{ position: "absolute", left: 0, width: "6ch" }}
      customStyle={syntaxStyle}
      renderer={matches.length ? renderSearchMatches(matches, searchQuery.length) : undefined}
    >
      {data}
    </SyntaxHighlighter>
  ), [data, language, matches, searchQuery.length, shownAsSyntax, theme.palette.mode]);

  const activateMatch = useCallback((index: number) => {
    activeMarks.current.forEach((mark) => mark.removeAttribute("data-active-match"));
    const marks = matchesByIndex.current.get(index) ?? [];
    marks.forEach((mark) => mark.setAttribute("data-active-match", ""));
    activeMarks.current = marks;
    marks[0]?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, []);

  const matchIndex = useRef(currentMatch);
  useEffect(() => {
    const container = syntaxRef.current;
    if (!shownAsSyntax || !container || !matches.length) return;
    const indexMarks = () => {
      const indexed = new Map<number, HTMLElement[]>();
      container.querySelectorAll<HTMLElement>("mark[data-code-match]").forEach((mark) => {
        const index = Number(mark.dataset.codeMatch);
        const fragments = indexed.get(index) ?? [];
        fragments.push(mark);
        indexed.set(index, fragments);
      });
      matchesByIndex.current = indexed;
      activateMatch(matchIndex.current);
    };
    indexMarks();
    // Prism replaces its plaintext tree once the selected language arrives.
    const observer = new MutationObserver(indexMarks);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      matchesByIndex.current.clear();
      activeMarks.current = [];
    };
  }, [activateMatch, code, matches.length, shownAsSyntax]);

  useEffect(() => {
    matchIndex.current = currentMatch;
    activateMatch(currentMatch);
  }, [activateMatch, currentMatch]);

  useLayoutEffect(() => {
    if (shownAsSyntax && syntaxRef.current) syntaxRef.current.scrollTop = position?.current.scrollTop ?? 0;
  }, [position, shownAsSyntax]);

  return <RendererShell toolbar={<PreviewToolbar>
    <Typography variant="caption" color="text.secondary">{lines} 行</Typography>
    <ZoomControls zoom={zoom} resetLabel="重置字号" />
    <WrapButton {...wrapping} />
    <CopyButton read={() => original} />
    <FindControls query={searchQuery} onChange={value => { setSearchQuery(value); setCurrentMatch(0); }}
      index={currentMatch} count={matches.length} unit={matches.length === MAX_MATCHES ? "+" : ""}
      onMove={step => { if (matches.length) setCurrentMatch((currentMatch + step + matches.length) % matches.length); }} />
  </PreviewToolbar>} contentSx={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
    {!shownAsSyntax && <Box sx={{ px: 2, py: 0.75, display: "flex", alignItems: "center", gap: 1,
      bgcolor: alpha(theme.palette.warning.main, 0.08), borderBottom: 1, borderColor: "divider" }}>
      <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
        文件较大，已跳过语法高亮。
      </Typography>
      {data.length < 2_000_000 && lines < 30_000 &&
        <Button size="small" onClick={() => setShowHighlight(true)}>显示语法高亮</Button>}
    </Box>}
    <Box ref={syntaxRef} onScroll={event => {
      if (position && shownAsSyntax) position.current.scrollTop = event.currentTarget.scrollTop;
    }} sx={{
      flex: 1, minHeight: 0, overflow: shownAsSyntax ? "auto" : "hidden", fontSize, lineHeight: lineHeight + "px",
      "& pre, & code": { fontSize: "inherit !important", lineHeight: "inherit !important", overflow: "visible !important" },
      "& .preview-code-line": { display: "block", position: "relative", pl: "6ch", minHeight: lineHeight + "px",
        whiteSpace: wrapping.wrap ? "pre-wrap" : "pre", overflowWrap: "anywhere" },
      "& mark[data-code-match]": { backgroundColor: alpha("#f59e0b", 0.28), color: "inherit", borderRadius: "2px" },
      "& mark[data-active-match]": { backgroundColor: alpha("#f59e0b", 0.65) },
    }}>
      {!data ? <Typography color="text.secondary" sx={{ p: 2 }}>文件为空。</Typography> : shownAsSyntax ? code :
        <LargeText text={data} wrap={wrapping.wrap} matches={matches} current={currentMatch} length={searchQuery.length} />}
    </Box>
  </RendererShell>;
}
