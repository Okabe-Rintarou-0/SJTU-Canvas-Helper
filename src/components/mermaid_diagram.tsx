import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import OpenInFullRoundedIcon from "@mui/icons-material/OpenInFullRounded";
import ZoomInRoundedIcon from "@mui/icons-material/ZoomInRounded";
import ZoomOutRoundedIcon from "@mui/icons-material/ZoomOutRounded";
import { Box, Button, Dialog, DialogContent, DialogTitle, IconButton, Stack, Tooltip, Typography, useTheme } from "@mui/material";
import { useEffect, useId, useState } from "react";
import { renderMermaid } from "../lib/mermaid";

export default function MermaidDiagram({ source }: { source: string }) {
  const dark = useTheme().palette.mode === "dark";
  const previewTitle = useId();
  const [result, setResult] = useState<{ source: string; dark: boolean; image: string | null }>();
  const [zoom, setZoom] = useState<number | null>(null);
  const [size, setSize] = useState<{ image: string; width: number; height: number }>();
  const current = result?.source === source && result.dark === dark ? result : undefined;
  useEffect(() => {
    let active = true;
    const finish = (image: string | null) => { if (active) setResult({ source, dark, image }); };
    void renderMermaid(source, dark).then(finish, () => finish(null));
    return () => { active = false; };
  }, [source, dark]);

  const code = <pre><code className="language-mermaid">{source}</code></pre>;
  const image = current?.image;
  if (!image) {
    return <>
      {current && <Typography variant="caption" color="text.secondary">无法渲染 Mermaid 图表</Typography>}
      {code}
    </>;
  }
  const scale = zoom ?? 100;
  const dimensions = size?.image === image ? size : undefined;
  const previewWidth = dimensions
    ? `min(${scale}cqw, ${scale * dimensions.width / dimensions.height}cqh, ${scale * dimensions.width / 100}px)`
    : "auto";
  return <Box component="figure" sx={{ mx: 0, my: 1.5, minWidth: 0 }}>
    <Box component="img" alt="Mermaid 图表" src={image} sx={{ display: "block", width: "auto", maxWidth: "100%", height: "auto" }}
      onError={() => setResult({ source, dark, image: null })} />
    <Stack direction="row" alignItems="flex-start" justifyContent="space-between" gap={1} sx={{ mt: 0.5 }}>
      <Box component="details" sx={{ minWidth: 0, pt: 0.5, color: "text.secondary", fontSize: "0.8em" }}>
        <summary>查看 Mermaid 源码</summary>
        {code}
      </Box>
      <Tooltip title="放大图表">
        <IconButton size="small" aria-label="放大图表" aria-haspopup="dialog" onClick={() => setZoom(100)}>
          <OpenInFullRoundedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
    <Dialog open={zoom !== null} maxWidth={false} aria-labelledby={previewTitle} onClose={() => setZoom(null)}
      slotProps={{ paper: { sx: { width: "92vw", maxWidth: 1400, height: "88dvh", maxHeight: "88dvh",
        m: 0, overflow: "hidden" } } }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}
        sx={{ px: { xs: 1.5, sm: 3 }, borderBottom: 1, borderColor: "divider" }}>
        <DialogTitle id={previewTitle} sx={{ px: 0, minWidth: 0, typography: "subtitle1", fontWeight: 600 }}>Mermaid 图表预览</DialogTitle>
        <Stack direction="row" alignItems="center" gap={0.5}>
          <IconButton size="small" aria-label="缩小预览" disabled={scale <= 25} onClick={() => setZoom(scale - 25)}>
            <ZoomOutRoundedIcon />
          </IconButton>
          <Button size="small" color="inherit" aria-label="适应窗口" title="适应窗口" onClick={() => setZoom(100)}
            sx={{ minWidth: "5ch", px: 0.5, fontVariantNumeric: "tabular-nums" }}>{scale}%</Button>
          <IconButton size="small" aria-label="放大预览" disabled={scale >= 300} onClick={() => setZoom(scale + 25)}>
            <ZoomInRoundedIcon />
          </IconButton>
          <IconButton size="small" aria-label="关闭图表" onClick={() => setZoom(null)}><CloseRoundedIcon /></IconButton>
        </Stack>
      </Stack>
      <DialogContent sx={{ display: "flex", flexDirection: "column", p: { xs: 1.5, sm: 3 }, minHeight: 0, overflow: "hidden" }}>
        <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", containerType: "size" }}>
          <Box sx={{ display: "flex", width: "max-content", minWidth: "100%", minHeight: "100%",
            alignItems: "center", justifyContent: "center" }}>
            <Box component="img" alt="Mermaid 图表" src={image}
              onLoad={(event) => {
                const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
                if (width && height) setSize({ image, width, height });
              }}
              sx={{ display: "block", width: previewWidth, height: "auto",
                ...(!dimensions && { maxWidth: `${scale}cqw`, maxHeight: `${scale}cqh` }) }} />
          </Box>
        </Box>
      </DialogContent>
    </Dialog>
  </Box>;
}
