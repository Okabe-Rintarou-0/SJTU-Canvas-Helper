import { useContext, useLayoutEffect, useState } from "react";
import { FilePreviewContext } from "./preview_pdf_question";

export type PreviewZoom = ReturnType<typeof usePreviewZoom>;

export function usePreviewZoom(min = 0.4, max = 3) {
  const position = useContext(FilePreviewContext)?.position;
  const [scale, setScale] = useState(() => position?.current.scale ?? 1);
  useLayoutEffect(() => {
    if (position) position.current.scale = scale;
  }, [position, scale]);
  return {
    scale, min, max,
    change: (next: number) => setScale(Math.min(max, Math.max(min, Number(next.toFixed(2))))),
  };
}
