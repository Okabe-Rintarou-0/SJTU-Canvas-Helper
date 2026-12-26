import { Box, LinearProgress } from "@mui/material";

export function WorkspaceLoading() {
  return (
    <Box role="status" aria-label="正在加载页面" sx={{ position: "fixed", inset: "var(--bar-height) 0 auto" }}>
      <LinearProgress sx={{ height: 2 }} />
    </Box>
  );
}
