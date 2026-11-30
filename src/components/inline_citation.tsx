import { Box } from "@mui/material";
import { alpha } from "@mui/material/styles";
import type { ReactNode } from "react";

export default function InlineCitation({ children, title, ariaLabel, nowrap, onClick }: {
  children: ReactNode;
  title: string;
  ariaLabel?: string;
  nowrap?: boolean;
  onClick: () => void;
}) {
  return <Box component="button" type="button" title={title} aria-label={ariaLabel} onClick={onClick}
    sx={{
      display: "inline", maxWidth: "100%", font: "inherit", fontSize: "0.9em", fontVariantNumeric: "tabular-nums",
      lineHeight: 1.4, whiteSpace: nowrap ? "nowrap" : "normal", overflowWrap: "anywhere", textAlign: "inherit",
      px: 0.6, py: 0.1, border: "1px solid", borderRadius: "4px",
      borderColor: (theme) => alpha(theme.palette.primary.main, 0.28),
      bgcolor: "transparent", color: "primary.main", cursor: "pointer",
      "& code": { font: "inherit", bgcolor: "transparent", p: 0, border: 0 },
      "&:hover, &:focus-visible": { bgcolor: "action.hover", borderColor: "primary.main" },
    }}>
    {children}
  </Box>;
}
