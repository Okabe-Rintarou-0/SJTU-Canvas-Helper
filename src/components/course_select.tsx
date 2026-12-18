import SchoolRoundedIcon from "@mui/icons-material/SchoolRounded";
import StarBorderRoundedIcon from "@mui/icons-material/StarBorderRounded";
import StarRoundedIcon from "@mui/icons-material/StarRounded";
import {
  Autocomplete,
  Box,
  Chip,
  IconButton,
  InputAdornment,
  TextField,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { memo, useContext, useMemo, useRef, type HTMLAttributes } from "react";

import { COURSE_FAVORITE_LIMIT, CourseFavoritesContext, EMPTY_COURSE_FAVORITES } from "../lib/course_favorites";
import { translateCourseTermSeasons } from "../lib/course_terms";
import { Course } from "../lib/model";
import { useWorkspacePopup } from "../lib/workspace_activity";

const canvasCourseKeys = (course: Course) => [`canvas:${course.id}`];
const byNewestTerm = (a: Course, b: Course) => b.term.id - a.term.id;

export default memo(function CourseSelect({
  courses,
  disabled,
  onChange,
  value,
  getSourceLabel,
  compareCourses = byNewestTerm,
  getCourseKeys = canvasCourseKeys,
}: {
  courses: Course[];
  disabled?: boolean;
  onChange?: (courseId: number) => void;
  value?: number;
  getSourceLabel?: (course: Course) => string | undefined;
  compareCourses?: (a: Course, b: Course) => number;
  getCourseKeys?: (course: Course) => readonly string[];
}) {
  const favoriteStore = useContext(CourseFavoritesContext);
  const favorites = favoriteStore?.entries ?? EMPTY_COURSE_FAVORITES;
  const saveFavorites = favoriteStore?.save;
  const favoritesFull = favorites.length >= COURSE_FAVORITE_LIMIT;
  const inputRef = useRef<HTMLInputElement>(null);
  const popup = useWorkspacePopup();

  const favoritePositions = useMemo(() => {
    const positions = new Map<number, number>();
    if (!favorites.length) return positions;
    const ids = new Map(courses.flatMap((course) => getCourseKeys(course).map((key) => [key, course.id] as const)));
    favorites.forEach(({ key }, index) => {
      const id = ids.get(key);
      if (id !== undefined && !positions.has(id)) positions.set(id, index);
    });
    return positions;
  }, [courses, favorites, getCourseKeys]);

  // Keep the selected option stable while favorites reorder the filtered list.
  const formattedCourses = useMemo(() => courses.map((course) => {
    const termLabel = translateCourseTermSeasons(course.term.name);
    const teacherLabel = course.teachers
      ?.filter((teacher) => teacher?.display_name)
      .map((teacher) => teacher.display_name)
      .slice(0, 2)
      .join("、") || "未知教师";
    const sourceLabel = getSourceLabel?.(course);
    const label = [course.name, termLabel, teacherLabel].join(" | ");
    return {
      ...course,
      termLabel,
      teacherLabel,
      sourceLabel,
      label: sourceLabel ? `${label} | ${sourceLabel}` : label,
    };
  }), [courses, getSourceLabel]);

  const orderedCourses = useMemo(() => {
    const position = (course: Course) => favoritePositions.get(course.id) ?? COURSE_FAVORITE_LIMIT;
    return [...formattedCourses].sort((a, b) => position(a) - position(b) || compareCourses(a, b));
  }, [formattedCourses, compareCourses, favoritePositions]);

  const selectedCourse =
    formattedCourses.find((course) => course.id === value) ?? null;

  const hasCourses = courses.length > 0;
  const theme = useTheme();

  return (
    <Autocomplete
      {...popup}
      fullWidth
      sx={{ minWidth: 0 }}
      disableClearable={Boolean(selectedCourse)}
      disabled={disabled || !hasCourses}
      options={orderedCourses}
      value={selectedCourse}
      onChange={(_, nextValue) => { if (nextValue) onChange?.(nextValue.id); }}
      onKeyDown={(event) => {
        if (!popup.open) return;
        if (event.key !== "Enter" || !event.shiftKey || event.altKey || event.ctrlKey
          || event.metaKey || event.nativeEvent.isComposing) return;
        const activeId = inputRef.current?.getAttribute("aria-activedescendant");
        const option = activeId && document.getElementById(activeId);
        const star = option && option.closest("li")?.querySelector<HTMLButtonElement>("[data-course-favorite]");
        if (!star) return;
        event.preventDefault();
        event.defaultMuiPrevented = true;
        if (!event.repeat) star.click();
      }}
      getOptionLabel={(option) => option.label}
      getOptionKey={(option) => option.id}
      isOptionEqualToValue={(option, currentValue) => option.id === currentValue.id}
      noOptionsText="暂无可用课程"
      slotProps={{
        paper: {
          sx: {
            mt: 1,
            borderRadius: "14px",
            border: "1px solid",
            borderColor: "divider",
            boxShadow: "0 12px 32px rgba(15, 23, 42, 0.1)",
            overflow: "hidden",
          },
        },
      }}
      renderOption={({ key, ...props }, option) => {
        const isTA = option.enrollments?.some(
          (enrollment) => enrollment.role === "TaEnrollment"
        );
        const isFavorite = favoritePositions.has(option.id);
        const isAtLimit = !isFavorite && favoritesFull;
        const favoriteAction = isFavorite ? "取消收藏" : "收藏";
        const favoriteHint = favoriteStore?.loadError
          ?? (isAtLimit ? `最多收藏 ${COURSE_FAVORITE_LIMIT} 门课程` : `${favoriteAction}（Shift+Enter）`);
        const courseKeys = favoriteStore ? getCourseKeys(option) : [];

        return (
          <Box component="li" key={key} role="presentation" sx={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            "@media (hover: hover)": {
              '&:hover > [role="option"]:not([aria-selected="true"], .Mui-focused, .Mui-focusVisible)': {
                bgcolor: "action.hover",
              },
            },
          }}>
            <Box
              {...(props as HTMLAttributes<HTMLElement>)}
              sx={{
                gridArea: "1 / 1",
                minWidth: 0,
                "&.MuiAutocomplete-option": { pl: 2, pr: courseKeys.length ? 6 : 2, py: 0.75 },
              }}
            >
              <Box sx={{ minWidth: 0, width: "100%" }}>
                <Box sx={{ display: "flex", alignItems: "center", columnGap: 0.75, rowGap: 0.25, flexWrap: "wrap" }}>
                  <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.4, overflowWrap: "anywhere" }}>
                    {option.name}
                  </Typography>
                  {isTA && <Chip size="small" color="error" label="助教" sx={{ height: 18, fontSize: 11 }} />}
                  {option.sourceLabel && (
                    <Chip size="small" color="primary" variant="outlined" label={option.sourceLabel} sx={{ height: 18, fontSize: 11 }} />
                  )}
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25, lineHeight: 1.4, overflowWrap: "anywhere" }}>
                  {option.termLabel} · {option.teacherLabel}
                </Typography>
              </Box>
            </Box>
            {courseKeys.length > 0 && (
              <Box
                component="span"
                title={favoriteHint}
                sx={{
                  gridArea: "1 / 1",
                  justifySelf: "end",
                  alignSelf: "center",
                  display: "inline-flex",
                  mr: 1,
                }}
              >
                <IconButton
                  size="small"
                  tabIndex={-1}
                  data-course-favorite
                  aria-label={`${favoriteAction} ${option.label}`}
                  aria-pressed={isFavorite}
                  color={isFavorite ? "primary" : "default"}
                  disabled={!saveFavorites || favoriteStore?.saving || isAtLimit}
                  onClick={() => {
                    const next = isFavorite
                      ? favorites.filter(({ key }) => !courseKeys.includes(key))
                      : [...favorites, { key: courseKeys[0], label: option.label }];
                    saveFavorites?.(next);
                  }}
                >
                  {isFavorite ? <StarRoundedIcon fontSize="small" /> : <StarBorderRoundedIcon fontSize="small" />}
                </IconButton>
              </Box>
            )}
          </Box>
        );
      }}
      filterOptions={(options, state) => {
        const keyword = state.inputValue.trim().toLowerCase();
        if (!keyword) {
          return options;
        }

        return options.filter((course) => {
          const nameMatch = course.label.toLowerCase().includes(keyword);
          const termMatch = course.term.name.toLowerCase().includes(keyword);
          const teacherMatch =
            course.teachers?.some((teacher) =>
              teacher?.display_name?.toLowerCase().includes(keyword)
            ) || false;

          return nameMatch || termMatch || teacherMatch;
        });
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          inputRef={inputRef}
          placeholder={hasCourses ? "请选择或搜索课程…" : "暂无可用课程"}
          inputProps={{ ...params.inputProps, "aria-label": "课程", "aria-keyshortcuts": favoriteStore ? "Shift+Enter" : undefined }}
          sx={{
            "& .MuiOutlinedInput-root": {
              minHeight: 56,
              borderRadius: "14px",
              bgcolor: alpha(theme.palette.background.paper, 0.72),
            },
          }}
          InputProps={{
            ...params.InputProps,
            startAdornment: (
              <>
                <InputAdornment position="start">
                  <SchoolRoundedIcon color="action" />
                </InputAdornment>
                {params.InputProps.startAdornment}
              </>
            ),
          }}
        />
      )}
    />
  );
});
