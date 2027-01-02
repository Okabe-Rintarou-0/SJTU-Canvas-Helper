import { createContext, useContext } from "react";
import type { Components } from "react-markdown";
import { resolveReferenceLink, type AgentReference } from "../lib/agent_references";
import { formatVideoTimestamp, parseVideoCitation } from "../lib/video_library";
import InlineCitation from "./inline_citation";

export type FileLinks = ReadonlyMap<string, () => void>;

function localFile(links: FileLinks | undefined, value: string) {
  if (!links?.size || !value || /^(?:[a-z]+:|\/|#)/i.test(value)) return;
  const path = value.replace(/\\/g, "/").replace(/^\.\//, "");
  return links.get(path) ?? (path.startsWith("files/") ? links.get(path.slice(6)) : undefined);
}

export const workspaceLinks: Components = {
  code: function WorkspaceCode({ node: _node, children, ...props }) {
    const links = useContext(ReferenceContext)?.files;
    const open = typeof children === "string" && !props.className && localFile(links, children);
    return open ? <InlineCitation title="预览工作区文件" onClick={open}>{children}</InlineCitation>
      : <code {...props}>{children}</code>;
  },
};

export const ReferenceContext = createContext<{
  files?: FileLinks;
  references: ReadonlyMap<string, AgentReference>; open: (reference: AgentReference) => void;
} | null>(null);

export const citationLinks: Components = {
  a: function ReferenceLink({ node: _node, href, children, ...props }) {
    const context = useContext(ReferenceContext);
    if (context?.files && href && !href.startsWith("#")) {
      let path = href;
      try { path = decodeURIComponent(href); } catch { /* Preserve malformed relative URLs. */ }
      const open = localFile(context.files, path);
      if (open) return <InlineCitation title="预览工作区文件" onClick={open}>{children}</InlineCitation>;
    }
    const legacyVideo = parseVideoCitation(href);
    const recording = legacyVideo && [...(context?.references.values() ?? [])].find((ref): ref is Extract<AgentReference, { kind: "video" }> =>
      ref.kind === "video" && ref.recordingKey === legacyVideo.key);
    const reference = href && context && (recording && legacyVideo
      ? { ...recording, timeMs: legacyVideo.seconds * 1000 } : resolveReferenceLink(href, context.references));
    if (!context || !reference) {
      if (href?.startsWith("#ref=") || href?.startsWith("#video=") || /^r-[a-f0-9]{32}(?:&|$)/i.test(href ?? "")) return <>{children}</>;
      return <a href={href} {...props}>{children}</a>;
    }
    const video = reference.kind === "video";
    const time = video && reference.timeMs != null ? formatVideoTimestamp(reference.timeMs / 1000) : undefined;
    const title = !video ? reference.label : time ? `跳转到 ${reference.label} · ${time}` : `${reference.label} · 引用未指定时间点，打开整节录像`;
    return <InlineCitation title={title} ariaLabel={legacyVideo ? title : undefined}
      onClick={() => context.open(reference)}>{children}</InlineCitation>;
  },
};
