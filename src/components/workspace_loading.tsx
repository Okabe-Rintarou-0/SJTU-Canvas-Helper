import { Box, CircularProgress } from "@mui/material";

export function WorkspaceLoading() {
  return (
    <Box role="status" aria-label="正在加载页面" sx={{ minHeight: "min(50vh, 360px)", display: "grid", placeItems: "center" }}>
      <CircularProgress size={28} />
    </Box>
  );
}
