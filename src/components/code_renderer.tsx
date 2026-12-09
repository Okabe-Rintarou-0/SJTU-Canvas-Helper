import { decodePreviewText } from "./preview_file_loader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import {
  Box,
  Button,
  IconButton,
  InputAdornment,
  TextField,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { DocRendererProps } from "@cyntler/react-doc-viewer";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-async-light";
import createSyntaxElement from "react-syntax-highlighter/dist/esm/create-element";
import coy from "react-syntax-highlighter/dist/esm/styles/prism/coy";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";
import { decodeBase64Data } from "../lib/utils";
import RendererShell from "./renderer_shell";

const LAZY_THRESHOLD_LINES = 5_000;
const LAZY_THRESHOLD_CHARS = 500_000;
const VISIBLE_BUFFER = 20;

type SyntaxRenderer = NonNullable<SyntaxHighlighterProps["renderer"]>;
type SyntaxNode = Parameters<SyntaxRenderer>[0]["rows"][number];

const languageAliases: Record<string, string> = {
  py: "python", js: "javascript", ts: "typescript", md: "markdown", rb: "ruby",
  sh: "bash", zsh: "bash", html: "markup", xml: "markup", cs: "csharp",
  h: "c", hpp: "cpp", cc: "cpp", cxx: "cpp", rs: "rust", yml: "yaml",
};

const syntaxStyle = {
  margin: 0, minHeight: "100%", borderRadius: 16, padding: "20px", background: "transparent",
};

function renderSearchMatches(matches: number[], length: number): SyntaxRenderer {
  return ({ rows, stylesheet, useInlineStyles }) => {
    let offset = 0;
    let matchIndex = 0;
    const annotate = (node: SyntaxNode): SyntaxNode[] => {
      if (node.type === "element") {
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

export default function CodeRenderer({
  mainState: { currentDocument },
}: DocRendererProps) {
  const theme = useTheme();
  const searchRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const syntaxRef = useRef<HTMLDivElement>(null);
  const matchesByIndex = useRef(new Map<number, HTMLElement[]>());
  const activeMarks = useRef<HTMLElement[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentMatch, setCurrentMatch] = useState(0);
  const [showHighlight, setShowHighlight] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const lineHeight = 21;

  const data = useMemo(
    () => {
      const data = currentDocument?.fileData;
      return data instanceof ArrayBuffer ? decodePreviewText(data) : decodeBase64Data(data as string);
    },
    [currentDocument?.fileData]
  );

  const lines = useMemo(() => data.split("\n"), [data]);
  const isLarge = lines.length > LAZY_THRESHOLD_LINES || data.length > LAZY_THRESHOLD_CHARS;

  const matches = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase();
    const text = data.toLowerCase();
    const indices: number[] = [];
    let pos = 0;
    while (true) {
      const idx = text.indexOf(q, pos);
      if (idx === -1) break;
      indices.push(idx);
      pos = idx + q.length;
    }
    return indices;
  }, [data, searchQuery]);

  useEffect(() => {
    if (currentMatch > 0 && currentMatch >= matches.length) {
      setCurrentMatch(Math.max(0, matches.length - 1));
    }
  }, [matches.length, currentMatch]);

  const language = currentDocument?.fileType;
  const code = useMemo(() => (
    <SyntaxHighlighter
      language={language && (languageAliases[language] ?? language)}
      codeTagProps={language ? { className: "language-" + language } : undefined}
      style={theme.palette.mode === "dark" ? oneDark : coy}
      showLineNumbers
      showInlineLineNumbers={matches.length === 0}
      customStyle={syntaxStyle}
      renderer={matches.length ? renderSearchMatches(matches, searchQuery.length) : undefined}
    >
      {data}
    </SyntaxHighlighter>
  ), [data, language, matches, searchQuery.length, theme.palette.mode]);

  const shownAsSyntax = !isLarge || showHighlight;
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

  // scroll to current match for virtual-scroll mode
  useEffect(() => {
    const idx = matches[currentMatch];
    if (idx === undefined || !containerRef.current) return;
    const textBefore = data.slice(0, idx);
    const lineBreaks = (textBefore.match(/\n/g) || []).length;
    containerRef.current.scrollTop = Math.max(0, lineBreaks * lineHeight - 200);
  }, [currentMatch, matches, data]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === "Escape" && (searchQuery.length > 0 || document.activeElement === searchRef.current)) {
        e.preventDefault();
        e.stopPropagation();
        setSearchQuery("");
        setCurrentMatch(0);
        searchRef.current?.blur();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [searchQuery]);

  const handleSearchNav = useCallback(
    (dir: "next" | "prev") => {
      if (matches.length === 0) return;
      setCurrentMatch((prev) => {
        if (dir === "next") return (prev + 1) % matches.length;
        return (prev - 1 + matches.length) % matches.length;
      });
    },
    [matches.length]
  );

  const searchBar = (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        px: 1.5,
        py: 0.5,
        borderBottom: "1px solid",
        borderColor: "divider",
        bgcolor: alpha(theme.palette.background.paper, 0.8),
        backdropFilter: "blur(6px)",
        flexShrink: 0,
      }}
    >
      <TextField
        inputRef={searchRef}
        size="small"
        placeholder="在文件中搜索…"
        value={searchQuery}
        onChange={(e) => {
          setSearchQuery(e.target.value);
          setCurrentMatch(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            handleSearchNav(e.shiftKey ? "prev" : "next");
          }
        }}
        slotProps={{
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchRoundedIcon sx={{ fontSize: 18, color: "text.secondary" }} />
              </InputAdornment>
            ),
            sx: { fontSize: 13, borderRadius: "10px" },
          },
        }}
        sx={{ width: 220 }}
      />
      {searchQuery.trim() && (
        <>
          <Typography variant="caption" color="text.secondary" sx={{ minWidth: 48, textAlign: "center" }}>
            {matches.length > 0 ? `${currentMatch + 1}/${matches.length}` : "0/0"}
          </Typography>
          <IconButton size="small" disabled={matches.length === 0} onClick={() => handleSearchNav("prev")}>
            <KeyboardArrowUpRoundedIcon fontSize="small" />
          </IconButton>
          <IconButton size="small" disabled={matches.length === 0} onClick={() => handleSearchNav("next")}>
            <KeyboardArrowDownRoundedIcon fontSize="small" />
          </IconButton>
          <IconButton size="small" onClick={() => { setSearchQuery(""); setCurrentMatch(0); searchRef.current?.blur(); }}>
            <Typography variant="caption" sx={{ lineHeight: 1 }}>✕</Typography>
          </IconButton>
        </>
      )}
    </Box>
  );

  const totalHeight = lines.length * lineHeight;
  const visibleLines = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / lineHeight) - VISIBLE_BUFFER);
    const end = Math.min(lines.length, Math.ceil((scrollTop + (containerRef.current?.clientHeight ?? 600)) / lineHeight) + VISIBLE_BUFFER);
    return lines.slice(start, end + 1);
  }, [lines, scrollTop]);
  const visibleOffset = useMemo(
    () => Math.max(0, Math.floor(scrollTop / lineHeight) - VISIBLE_BUFFER) * lineHeight,
    [scrollTop]
  );

  const handleScroll = useCallback(() => {
    if (containerRef.current) setScrollTop(containerRef.current.scrollTop);
  }, []);

  const isSearchActive = searchQuery.trim().length > 0;

  if (!currentDocument || currentDocument.fileData === undefined) return null;

  return (
    <RendererShell
      title={currentDocument.fileName ?? "Code"}
      subtitle="Source preview"
      fileType={currentDocument.fileType}
      icon={<CodeRoundedIcon />}
      headerMode="none"
      contentSx={{ p: 0 }}
    >
      <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
        {searchBar}

        {isLarge && !showHighlight ? (
          <>
            <Typography
              variant="caption"
              sx={{
                px: 2.5,
                py: 1,
                color: "text.secondary",
                bgcolor: alpha(theme.palette.warning.main, 0.08),
                borderBottom: "1px solid",
                borderColor: "divider",
                display: "flex",
                alignItems: "center",
                gap: 1.5,
              }}
            >
              <Box sx={{ flex: 1 }}>
                文件较大（{lines.length} 行），已跳过语法高亮以提升性能。
              </Box>
              <Button size="small" variant="outlined" onClick={() => setShowHighlight(true)}>
                显示语法高亮
              </Button>
            </Typography>
            <Box
              ref={containerRef}
              onScroll={handleScroll}
              component="pre"
              sx={{
                m: 0, p: 2.5, flex: 1, overflow: "auto",
                fontFamily: "Consolas, Monaco, 'Andale Mono', monospace",
                fontSize: 13, lineHeight: `${lineHeight}px`,
                whiteSpace: "pre", wordWrap: "normal",
              }}
            >
              <Box sx={{ height: totalHeight, position: "relative" }}>
                <Box sx={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${visibleOffset}px)` }}>
                  {visibleLines.map((line, i) => {
                    const lineNum = Math.max(1, Math.floor(scrollTop / lineHeight) - VISIBLE_BUFFER + i + 1);
                    const lineContent = line;
                    let content: React.ReactNode = lineContent;

                    // search highlight for virtual scroll mode
                    if (isSearchActive) {
                      const q = searchQuery.toLowerCase();
                      const lower = lineContent.toLowerCase();
                      const parts: React.ReactNode[] = [];
                      let pos = 0;
                      while (true) {
                        const idx = lower.indexOf(q, pos);
                        if (idx === -1) break;
                        if (idx > pos) parts.push(<span key={`t-${pos}`}>{lineContent.slice(pos, idx)}</span>);
                        parts.push(
                          <mark
                            key={`m-${idx}`}
                            style={{
                              backgroundColor: alpha("#f59e0b", 0.28),
                              color: "inherit", borderRadius: 2, padding: "0 1px",
                            }}
                          >
                            {lineContent.slice(idx, idx + searchQuery.length)}
                          </mark>
                        );
                        pos = idx + searchQuery.length;
                      }
                      if (pos < lineContent.length) parts.push(<span key={`t-${pos}`}>{lineContent.slice(pos)}</span>);
                      if (parts.length > 0) content = parts;
                    }

                    return (
                      <Box key={i} sx={{ display: "flex" }}>
                        <Typography component="span" variant="caption"
                          sx={{ minWidth: 48, textAlign: "right", pr: 1.5, color: "text.disabled", userSelect: "none", fontFamily: "inherit", fontSize: "inherit" }}
                        >
                          {lineNum}
                        </Typography>
                        <Typography component="code" variant="body2"
                          sx={{ fontFamily: "inherit", whiteSpace: "pre" }}
                        >
                          {content}
                        </Typography>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            </Box>
          </>
        ) : (
          <Box ref={syntaxRef} sx={{
            flex: 1, minHeight: 0, overflow: "auto",
            "& mark[data-code-match]": { backgroundColor: alpha("#f59e0b", 0.28), color: "inherit", borderRadius: "2px" },
            "& mark[data-active-match]": { backgroundColor: alpha("#f59e0b", 0.55) },
          }}>
            {code}
          </Box>
        )}
      </Box>
    </RendererShell>
  );
}
