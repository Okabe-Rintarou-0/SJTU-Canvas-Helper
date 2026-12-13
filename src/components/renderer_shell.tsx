import DescriptionRoundedIcon from "@mui/icons-material/DescriptionRounded";
import {
  Box,
  Card,
  CardContent,
  Chip,
  Stack,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { ReactNode } from "react";

export default function RendererShell({
  title,
  subtitle,
  fileType,
  icon,
  actions,
  children,
  contentSx,
  headerMode = "full",
}: {
  title: string;
  subtitle?: string;
  fileType?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  contentSx?: object;
  headerMode?: "full" | "compact" | "none";
}) {
  const theme = useTheme();
  const hasHeader = headerMode !== "none";

  return (
    <Card data-preview-surface
      sx={{
        width: "100%",
        height: "100%",
        borderRadius: "24px",
        border: "1px solid",
        borderColor: "divider",
        backgroundImage: "none",
        boxShadow: "none",
        overflow: "hidden",
      }}
    >
      <CardContent sx={{ p: 0, "&:last-child": { pb: 0 }, height: "100%", display: "flex", flexDirection: "column" }}>
        {hasHeader ? (
          <Box
            sx={{
              px: headerMode === "compact" ? 1.5 : 2.25,
              py: headerMode === "compact" ? 0.625 : 1.75,
              borderBottom: "1px solid",
              flexShrink: 0,
              borderColor: "divider",
              ...(headerMode === "compact"
                ? { bgcolor: "background.default" }
                : {
                    background: `linear-gradient(135deg, ${alpha(
                      theme.palette.primary.main,
                      theme.palette.mode === "dark" ? 0.1 : 0.06
                    )}, ${theme.palette.background.paper})`,
                  }),
            }}
          >
            {headerMode === "full" ? (
              <Stack
                direction={{ xs: "column", sm: "row" }}
                justifyContent="space-between"
                spacing={1.5}
              >
                <Stack direction="row" spacing={1.25} alignItems="center" minWidth={0}>
                  <Box
                    sx={{
                      width: 42,
                      height: 42,
                      borderRadius: "14px",
                      display: "grid",
                      placeItems: "center",
                      bgcolor: alpha(theme.palette.primary.main, 0.12),
                      color: "primary.main",
                      flexShrink: 0,
                    }}
                  >
                    {icon ?? <DescriptionRoundedIcon />}
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography
                      variant="subtitle1"
                      sx={{
                        fontWeight: 800,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {title}
                    </Typography>
                    {subtitle ? (
                      <Typography variant="caption" color="text.secondary">
                        {subtitle}
                      </Typography>
                    ) : null}
                  </Box>
                </Stack>

                <Stack
                  direction="row"
                  spacing={1}
                  alignItems="center"
                  flexWrap="wrap"
                  useFlexGap
                  justifyContent={{ xs: "flex-start", sm: "flex-end" }}
                >
                  {fileType ? (
                    <Chip
                      size="small"
                      label={fileType.toUpperCase()}
                      color="primary"
                      variant="outlined"
                    />
                  ) : null}
                  {actions}
                </Stack>
              </Stack>
            ) : (
              <Stack
                direction="row"
                spacing={1}
                alignItems="center"
                justifyContent="flex-end"
                flexWrap="wrap"
                useFlexGap
              >
                {fileType ? (
                  <Chip
                    size="small"
                    label={fileType.toUpperCase()}
                    color="primary"
                    variant="outlined"
                  />
                ) : null}
                {actions}
              </Stack>
            )}
          </Box>
        ) : null}

        <Box
          sx={{
            p: 2,
            flex: 1,
            minHeight: 0,
            overflow: "auto",
            ...contentSx,
          }}
        >
          {children}
        </Box>
      </CardContent>
    </Card>
  );
}
