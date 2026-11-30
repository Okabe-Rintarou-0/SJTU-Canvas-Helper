import { Box } from "@mui/material";
import type { ComponentProps } from "react";
import InlineCitation from "./inline_citation";

import { formatVideoTimestamp, parseVideoCitation, recordingKey, type VideoSession } from "../lib/video_library";

const timestampSx = { fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" } as const;

export function videoSummaryMarkdownComponents(
  scopes: readonly VideoSession[],
  onSeek?: (session: VideoSession, key: string, seconds: number) => void,
) {
  const targets = new Map<string, { session: VideoSession; section: number }>();
  for (const session of scopes) {
    for (const video of session.videos) {
      const key = recordingKey(video);
      if (!targets.has(key)) targets.set(key, { session, section: targets.size + 1 });
    }
  }

  return {
    a({ href, children }: ComponentProps<"a">) {
      const citation = parseVideoCitation(href);
      if (!citation) return <span>{children}</span>;

      const timestamp = formatVideoTimestamp(citation.seconds);
      const target = targets.get(citation.key);
      const showSection = !!target && targets.size > 1;
      const text = showSection ? `节${target.section} · ${timestamp}` : timestamp;
      const title = target && `${target.session.title}${showSection ? ` · 第 ${target.section} 小节` : ""} · ${timestamp}`;
      if (!target || !onSeek) return <Box component="span" title={title} sx={timestampSx}>{text}</Box>;

      const label = `跳转到 ${title}`;
      return (
        <InlineCitation title={label} ariaLabel={label} nowrap onClick={() => onSeek(target.session, citation.key, citation.seconds)}>
          {text}
        </InlineCitation>
      );
    },
  };
}
