import { useEffect, useState } from "react";
import { previewMime, type PreviewDocument } from "../lib/preview_format";

// Remote media can stream. Only buffered sources (cache, archive, authenticated
// fallback) need an object URL, which belongs to this renderer's lifetime.
export function usePreviewUrl({ fileData, fileType, uri }: PreviewDocument) {
  const [local, setLocal] = useState<{ bytes: ArrayBuffer; url: string }>();
  useEffect(() => {
    if (!fileData) return;
    const url = URL.createObjectURL(new Blob([fileData], { type: previewMime(fileType) }));
    setLocal({ bytes: fileData, url });
    return () => URL.revokeObjectURL(url);
  }, [fileData, fileType]);
  return fileData ? local?.bytes === fileData ? local.url : undefined : uri;
}
