import type { Theme } from "@mui/material/styles";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";

export const noticeIcons = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, info: Info };

export const floatingNoticeSx = {
  border: 1, borderColor: "divider", borderRadius: "12px", bgcolor: "background.paper",
  boxShadow: (theme: Theme) => theme.palette.mode === "dark" ? "0 4px 20px #0005" : "0 3px 16px #14253c1a, 0 1px 3px #14253c0a",
};
