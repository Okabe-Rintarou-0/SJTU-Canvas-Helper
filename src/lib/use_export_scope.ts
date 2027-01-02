import { useMemo, useState } from "react";
import { recordingKey, type VideoSession } from "./video_library";

export function useExportScope(source?: VideoSession[]) {
  const [excluded, setExcluded] = useState(new Set<string>());
  const scopes = useMemo(() => !excluded.size ? source : source?.flatMap(scope => {
    const videos = scope.videos.filter(video => !excluded.has(recordingKey(video)));
    if (!videos.length) return [];
    return videos.length === scope.videos.length ? [scope] : [{ ...scope, videos,
      title: scope.title.endsWith("（部分小节）") ? scope.title : scope.title + "（部分小节）" }];
  }), [source, excluded]);
  return { scopes, excluded, setExcluded };
}
