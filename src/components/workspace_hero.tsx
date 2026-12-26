import CourseBack from "./course_back";
import { Box, Stack, Typography } from "@mui/material";
import type { ReactElement, ReactNode } from "react";

interface WorkspaceHeroStat {
  label: ReactNode;
  value: ReactNode;
  icon?: ReactNode;
}

interface WorkspaceHeroProps {
  chipLabel: string;
  chipIcon?: ReactElement;
  title: ReactNode;
  titleControl?: ReactNode;
  onBackToCourses?: () => void;
  description?: ReactNode;
  aside?: ReactNode;
  stats?: WorkspaceHeroStat[];
  footer?: ReactNode;
}

export function WorkspaceHero({
  chipLabel,
  onBackToCourses,
  chipIcon,
  title,
  titleControl,
  description,
  aside,
  stats,
  footer,
}: WorkspaceHeroProps) {
  return (
    <Stack component="header" aria-label={chipLabel} gap={2.25} sx={{ containerType: "inline-size" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <Stack gap={0.5} sx={{ flex: "1 1 280px", minWidth: 0 }}>
          <Stack direction="row" alignItems="center" gap={1.25}>
            {onBackToCourses && <CourseBack onClick={onBackToCourses} />}
            {!onBackToCourses && chipIcon && <Box sx={{ display: "flex", color: "primary.main", "& svg": { fontSize: 23 } }}>{chipIcon}</Box>}
            {titleControl
              ? <Box role="heading" aria-level={1} aria-label={String(title)} sx={{ minWidth: 0, flex: 1 }}>{titleControl}</Box>
              : <Typography component="h1" variant="h4" fontWeight={700}>{title}</Typography>}
          </Stack>
          {description && <Typography variant="body2" color="text.secondary">{description}</Typography>}
        </Stack>
        {aside && <Box sx={{ display: "flex", minWidth: 0, justifyContent: "flex-end",
          width: { xs: "100%", sm: "auto" }, maxWidth: { xs: "100%", sm: "50%" },
          "&:has(.MuiAutocomplete-root)": { width: { sm: "clamp(300px, 40%, 560px)" } },
          "&:has(.MuiAutocomplete-root) > *": { width: "100%" },
          "@container (max-width: 620px)": { "&&, &&:has(.MuiAutocomplete-root)": { width: "100%", maxWidth: "100%" } },
          "& > *": { minWidth: 0, maxWidth: "100%" } }}>{aside}</Box>}
      </Box>
      {!!stats?.length && <Stack direction="row" alignItems="center" flexWrap="wrap" columnGap={3} rowGap={1}>
        {stats.map(item => <Stack key={String(item.label)} direction="row" alignItems="center" gap={0.75}
          sx={{ color: "text.secondary", "& svg": { fontSize: 16 } }}>
          {item.icon}
          <Typography variant="body2">{item.label}</Typography>
          <Typography variant="subtitle1" color="text.primary" sx={{ fontVariantNumeric: "tabular-nums" }}>{item.value}</Typography>
        </Stack>)}
      </Stack>}
      {footer}
    </Stack>
  );
}
