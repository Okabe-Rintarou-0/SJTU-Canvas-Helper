import WorkspaceHints, { hintStyle } from "./components/workspace_hints";
import { CssBaseline, GlobalStyles } from "@mui/material";
import { alpha, createTheme, darken, getContrastRatio, lighten, ThemeProvider } from "@mui/material/styles";
import { lazy, Suspense, useLayoutEffect, useMemo } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import AppRouter from "./components/router";
import "./css/global.css";
import { useConfigSelector } from "./lib/hooks";
import { noticeIcons } from "./lib/feedback";
import { AppMessageProvider } from "./lib/message";
import { UpdateNoticeProvider } from "./lib/update_notice";
import { useAppZoom } from "./lib/app_zoom";

import { DEFAULT_PRIMARY } from "./components/primary_color_field";

const FONT_BODY = "var(--font-body)";
const LocalPreviewWindow = lazy(() => import("./components/local_preview_window"));

function App() {
  useAppZoom();
  const standalone = "__TAURI_INTERNALS__" in window && getCurrentWebviewWindow().label.startsWith("local-preview-");
  const config = useConfigSelector((state) => state.config.data);

  const mode = (config?.theme ?? document.documentElement.dataset.theme) === "dark" ? "dark" : "light";
  // The fixed workspace exposes the root canvas, including during unsaved previews.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);

  const muiTheme = useMemo(() => {
    const accent = config?.color_primary ?? DEFAULT_PRIMARY;
    const dark = mode === "dark";
    // Keep custom hues readable on the page, including the default bright green.
    const canvas = dark ? "#17191d" : "#ffffff";
    let primary = accent;
    for (let step = 1; step <= 10 && getContrastRatio(primary, canvas) < 4.5; step++) {
      primary = (dark ? lighten : darken)(accent, step / 10);
    }

    const divider =
      mode === "dark" ? "rgba(223, 228, 240, 0.1)" : "rgba(38, 48, 60, 0.09)";
    const textPrimary = mode === "dark" ? "#eceef1" : "#1d232d";
    const textSecondary = mode === "dark" ? "#a7afb9" : "#5e6876";
    const hoverFill =
      mode === "dark" ? "rgba(232, 244, 237, 0.06)" : "rgba(38, 48, 60, 0.045)";

    return createTheme({
      transitions: { duration: { enteringScreen: 140, leavingScreen: 100 } },
      palette: {
        mode,
        primary: {
          main: primary,
          contrastText: dark ? "#111418" : "#fff",
        },
        secondary: {
          main: "#3f8f6b",
        },
        success: {
          main: "#2f9e6f",
        },
        warning: {
          main: "#d99a3d",
        },
        error: {
          main: "#d96a5a",
        },
        info: {
          main: "#4a8fbf",
        },
        background: { default: canvas, paper: canvas },
        text: {
          primary: textPrimary,
          secondary: textSecondary,
        },
        divider,
        action: {
          hover: hoverFill,
          selected: mode === "dark" ? alpha(primary, 0.2) : alpha(primary, 0.1),
        },
      },
      shape: {
        borderRadius: 7,
      },
      typography: {
        fontFamily: FONT_BODY,
        h1: {
          fontSize: 40,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          lineHeight: 1.12,
        },
        h2: {
          fontSize: 32,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          lineHeight: 1.15,
        },
        h3: {
          fontSize: 27,
          fontWeight: 700,
          letterSpacing: "-0.015em",
          lineHeight: 1.18,
        },
        h4: {
          fontSize: 22,
          fontWeight: 700,
          letterSpacing: "-0.01em",
          lineHeight: 1.2,
        },
        h5: {
          fontSize: 19,
          fontWeight: 700,
          letterSpacing: "-0.01em",
          lineHeight: 1.25,
        },
        h6: {
          fontSize: 16.5,
          fontWeight: 700,
          letterSpacing: "-0.005em",
          lineHeight: 1.3,
        },
        subtitle1: {
          fontSize: 16,
          fontWeight: 600,
          lineHeight: 1.45,
        },
        subtitle2: {
          fontSize: 14.5,
          fontWeight: 600,
          lineHeight: 1.45,
        },
        body1: {
          fontSize: 15,
          lineHeight: 1.6,
        },
        body2: {
          fontSize: 13.5,
          lineHeight: 1.55,
        },
        caption: {
          fontSize: 12,
          letterSpacing: "0.02em",
          lineHeight: 1.4,
        },
        overline: {
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          lineHeight: 1.5,
        },
        button: {
          fontWeight: 600,
          letterSpacing: "0.01em",
        },
      },
      components: {
        MuiCssBaseline: {
          styleOverrides: {
            body: {
              backgroundColor: canvas,
              "--focus-color": primary,
              color: textPrimary,
              WebkitFontSmoothing: "antialiased",
              MozOsxFontSmoothing: "grayscale",
            },
          },
        },
        MuiPaper: {
          styleOverrides: {
            root: {
              backgroundImage: "none",
            },
          },
        },
        MuiCard: {
          styleOverrides: {
            root: {
              backgroundImage: "none",
              borderRadius: 8,
              boxShadow: "none",
            },
          },
        },
        MuiButtonBase: {
          defaultProps: { disableRipple: true },
          styleOverrides: { root: { "&.Mui-focusVisible": { outline: `2px solid ${primary}`, outlineOffset: -2 } } },
        },
        MuiButton: {
          styleOverrides: {
            root: {
              borderRadius: 7,
              textTransform: "none",
              fontWeight: 600,
            },
            contained: {
              boxShadow: "none",
              "&.Mui-focusVisible": { outlineColor: "currentColor", outlineOffset: -4 },
              "&:hover": {
                boxShadow: "none",
              },
            },
            containedPrimary: {
              backgroundColor: primary,
              "&:hover": {
                backgroundColor: alpha(primary, 0.82),
              },
            },
          },
        },
        MuiChip: {
          styleOverrides: {
            root: {
              borderRadius: 8,
              fontWeight: 500,
            },
          },
        },
        MuiListItemButton: {
          styleOverrides: {
            root: {
              borderRadius: 7,
              "&:hover": {
                backgroundColor: hoverFill,
              },
            },
          },
        },
        MuiTableCell: {
          styleOverrides: {
            root: {
              borderBottom: `1px solid ${divider}`,
              paddingTop: 10,
              paddingBottom: 10,
            },
            head: {
              fontWeight: 700,
              color: textSecondary,
              fontSize: 12,
              letterSpacing: "0.04em",
              backgroundColor:
                mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(38,40,46,0.015)",
            },
          },
        },
        MuiTableRow: {
          styleOverrides: {
            root: {
              "&.MuiTableRow-hover:hover": {
                backgroundColor:
                  mode === "dark" ? "rgba(255,255,255,0.025)" : "rgba(38,40,46,0.02)",
              },
            },
          },
        },
        MuiTabs: {
          styleOverrides: {
            indicator: {
              height: 2,
              borderRadius: 7,
            },
          },
        },
        MuiTab: {
          styleOverrides: {
            root: {
              textTransform: "none",
              fontWeight: 600,
              minHeight: 44,
            },
          },
        },
        MuiOutlinedInput: {
          styleOverrides: {
            root: {
              borderRadius: 8,
            },
          },
        },
        MuiDialog: {
          styleOverrides: {
            paper: {
              borderRadius: 12,
              border: `1px solid ${divider}`,
              backgroundImage: "none",
            },
          },
        },
        MuiMenu: {
          styleOverrides: {
            paper: {
              borderRadius: 8,
              backgroundImage: "none",
            },
          },
        },
        MuiMenuItem: {
          styleOverrides: {
            root: {
              fontSize: 14.5,
              letterSpacing: "0.02em",
              lineHeight: 1.4,
              minHeight: 40,
            },
          },
        },
        MuiAutocomplete: {
          styleOverrides: {
            option: {
              fontSize: 14.5,
              letterSpacing: "0.02em",
            },
          },
        },
        MuiTooltip: {
          defaultProps: { enterDelay: 420, enterNextDelay: 220, leaveDelay: 100 },
          styleOverrides: {
            tooltip: hintStyle(dark),
            arrow: { color: dark ? "#353a43" : "#282e37" },
          },
        },
        MuiAlert: {
          defaultProps: {
            closeText: "关闭提示",
            iconMapping: {
              info: <noticeIcons.info size={18} />, success: <noticeIcons.success size={18} />,
              warning: <noticeIcons.warning size={18} />, error: <noticeIcons.error size={18} />,
            },
          },
          styleOverrides: {
            root: ({ theme, ownerState }) => {
              const tone = theme.palette[ownerState.color ?? ownerState.severity ?? "success"].main;
              return {
                borderRadius: 10, padding: "6px 12px", gap: 9, alignItems: "center",
                ...(ownerState.variant === "standard" && {
                  backgroundColor: alpha(tone, dark ? 0.09 : 0.045), color: textPrimary,
                  border: "1px solid " + alpha(tone, dark ? 0.26 : 0.19),
                  "& .MuiAlert-icon": { color: dark ? lighten(tone, 0.18) : darken(tone, 0.18) },
                }),
              };
            },
            icon: { margin: 0, padding: 0, opacity: 1, flexShrink: 0, alignItems: "center" },
            message: { padding: "3px 0", minWidth: 0, lineHeight: 1.55, overflowWrap: "anywhere" },
            action: {
              padding: 0, marginRight: -5, alignItems: "center", flexShrink: 0, gap: 4,
              "& .MuiButton-root": { minWidth: 0, fontSize: 13, padding: "4px 8px", color: primary },
              "& .MuiIconButton-root": { color: textSecondary, padding: 6 },
            },
          },
        },
        MuiAlertTitle: { styleOverrides: { root: { fontSize: 14, fontWeight: 600, marginBottom: 2 } } },
        MuiSkeleton: {
          styleOverrides: {
            root: {
              borderRadius: 8,
            },
          },
        },
      },
    });
  }, [config?.color_primary, mode]);

  return (
    <ThemeProvider theme={muiTheme}>
      <CssBaseline enableColorScheme />
      <WorkspaceHints />
      <GlobalStyles
        styles={{
          "::selection": {
            backgroundColor: alpha(muiTheme.palette.primary.main, 0.24),
          },
        }}
      />
      <AppMessageProvider>
        {standalone ? <Suspense fallback={null}><LocalPreviewWindow /></Suspense> :
          <UpdateNoticeProvider><AppRouter /></UpdateNoticeProvider>}
      </AppMessageProvider>
    </ThemeProvider>
  );
}

export default App;
