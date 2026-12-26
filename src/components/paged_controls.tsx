import { Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { CopyButton, FindControls, PageControls, PreviewToolbar, ZoomControls } from "./preview_controls";
import type { PreviewZoom } from "./use_preview_zoom";

type Match = { page: number; snippet: string };

function findOnPage(text: string, query: string) {
  const normalized = text.replace(/\s+/g, " ");
  const index = normalized.toLowerCase().indexOf(query);
  if (index < 0) return;
  const start = Math.max(0, index - 26);
  const end = index + query.length + 38;
  return (start ? "…" : "") + normalized.slice(start, end) + (end < normalized.length ? "…" : "");
}

export default function PagedControls({ page, count, onJump, zoom, read, onSearch }: {
  page: number; count: number; onJump: (page: number) => void; zoom: PreviewZoom;
  read: (page: number) => Promise<string>; onSearch?: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [index, setIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const jump = useRef(onJump);
  useEffect(() => { jump.current = onJump; });
  const cache = useRef(new Map<number, string>());
  const size = useRef(0);
  useEffect(() => {
    cache.current.clear();
    size.current = 0;
  }, [read]);
  const term = query.trim().toLowerCase().replace(/\s+/g, " ");
  useEffect(() => {
    setIndex(0);
    setMatches([]);
    setSkipped(0);
    setSearching(!!term && count > 0);
    if (!term || !count) return;
    let active = true;
    // Do not mount pages to find text. Publish the first hit immediately and
    // yield between batches, including when all the text is already cached.
    const search = async () => {
      const found: Match[] = [];
      let missed = 0;
      for (let current = 1; current <= count && active; current++) {
        let text = cache.current.get(current);
        if (text === undefined) {
          try {
            text = await read(current);
            if (!active) return;
            if (size.current + text.length <= 4_000_000) {
              size.current += text.length;
              cache.current.set(current, text);
            }
          } catch { missed++; }
        }
        if (!active) return;
        const snippet = text && findOnPage(text, term);
        if (snippet) {
          found.push({ page: current, snippet });
          if (found.length === 1) {
            setMatches([...found]);
            jump.current(current);
          }
        }
        if (current % 32 === 0) {
          setMatches([...found]);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (active) {
        setMatches(found);
        setSkipped(missed);
        setSearching(false);
      }
    };
    const timer = window.setTimeout(() => void search(), 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [count, read, term]);

  const result = matches[index];
  return <PreviewToolbar>
    <PageControls page={page} count={count} onJump={onJump} />
    <ZoomControls zoom={zoom} />
    <CopyButton label="复制本页文字" read={() => cache.current.get(page) ?? read(page)} />
    <FindControls query={query} onChange={value => { setQuery(value); onSearch?.(value.trim()); }}
      index={index} count={matches.length} searching={searching} unit=" 页" onMove={step => {
        if (!matches.length) return;
        const next = (index + step + matches.length) % matches.length;
        setIndex(next);
        onJump(matches[next].page);
      }} />
    {result && <Typography variant="caption" color="text.secondary" title={result.snippet} noWrap
      sx={{ flexBasis: "100%", textAlign: "center", px: 1, userSelect: "text" }}>
      第 {result.page} 页 · {result.snippet}
    </Typography>}
    {skipped > 0 && <Typography variant="caption" color="text.secondary">{skipped} 页文字无法读取</Typography>}
  </PreviewToolbar>;
}
