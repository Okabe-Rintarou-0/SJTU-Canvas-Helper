import { Box, type Theme } from "@mui/material";
import hljs from "highlight.js";

const tokenColors = (theme: Theme) => {
  const dark = theme.palette.mode === "dark";
  return {
    "& .hljs-comment, & .hljs-quote": { color: dark ? "#9faea6" : "#56675e" },
    "& .hljs-keyword, & .hljs-selector-tag, & .hljs-type, & .hljs-meta": { color: dark ? "#ff9c9b" : "#a62230" },
    "& .hljs-title, & .hljs-section, & .hljs-built_in": { color: dark ? "#d9b7ff" : "#6639a6" },
    "& .hljs-string, & .hljs-regexp, & .hljs-addition": { color: dark ? "#a9ddae" : "#1c633b" },
    "& .hljs-number, & .hljs-literal, & .hljs-variable, & .hljs-attr": { color: dark ? "#9fccff" : "#0753a0" },
    "& .hljs-deletion": { color: dark ? "#ff9c9b" : "#a62230" },
  };
};

export default function HighlightedAgentCode({ source, language }: { source: string; language: string }) {
  const className = `language-${language}`;
  if (!hljs.getLanguage(language)) return <code className={className}>{source}</code>;
  // highlight.js escapes source text and emits markup for tokens from its built-in grammars.
  const { value } = hljs.highlight(source, { language });
  return <Box component="code" className={`hljs ${className}`} sx={tokenColors} dangerouslySetInnerHTML={{ __html: value }} />;
}
