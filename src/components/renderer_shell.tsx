import { Box, Stack, type SxProps, type Theme } from "@mui/material";
import type { ReactNode } from "react";

export default function RendererShell({ toolbar, children, contentSx }: {
  toolbar?: ReactNode;
  children: ReactNode;
  contentSx?: SxProps<Theme>;
}) {
  return <Stack data-preview-surface sx={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, overflow: "hidden" }}>
    {toolbar}
    <Box sx={[
      { flex: 1, minHeight: 0, minWidth: 0, overflow: "auto", overscrollBehavior: "contain", bgcolor: "background.default" },
      ...(Array.isArray(contentSx) ? contentSx : [contentSx]),
    ]}>
      {children}
    </Box>
  </Stack>;
}
