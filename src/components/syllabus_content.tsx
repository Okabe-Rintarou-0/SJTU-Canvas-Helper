import AutoStoriesRoundedIcon from "@mui/icons-material/AutoStoriesRounded";
import { Box, Button, Card, CardContent, Typography } from "@mui/material";
import { useCourseSyllabus } from "../lib/course_syllabus";
import { ListSkeleton } from "./skeleton";

export default function SyllabusContent({ courseId, compact }: { courseId?: number; compact?: boolean }) {
  const { data: course, isLoading, error, mutate } = useCourseSyllabus(courseId);
  if (isLoading) return <Box sx={{ mt: compact ? 0 : 2 }}><ListSkeleton items={2} /></Box>;
  const html = course?.syllabus_body?.trim();
  return <Card component="section" sx={{
    mt: compact ? 0 : 2, borderRadius: compact ? 0 : "24px", boxShadow: "none",
    border: compact ? 0 : 1, borderColor: "divider", bgcolor: compact ? "transparent" : "background.paper",
  }}>
    {!courseId || (!html && error === undefined) ? (
      <CardContent sx={{ p: compact ? 1 : 4, display: "grid", placeItems: "center", minHeight: compact ? 0 : 200 }}>
        {courseId ? <Typography color="text.secondary">该课程暂无教学大纲</Typography> : (
          <Box sx={{ textAlign: "center" }}>
            <AutoStoriesRoundedIcon sx={{ fontSize: 48, color: "text.secondary", mb: 1 }} />
            <Typography variant="h6" color="text.secondary">请先选择课程</Typography>
          </Box>
        )}
      </CardContent>
    ) : error !== undefined ? (
      <CardContent role="alert" sx={{ p: compact ? 1 : 4, textAlign: "center" }}>
        <Typography variant={compact ? "subtitle2" : "h6"}>暂时无法加载教学大纲</Typography>
        {!compact && <Typography color="text.secondary">请稍后重试；若仍无法加载，可前往 Canvas 课程页面查看，并在系统设置中检查 Canvas Token 是否有效。</Typography>}
        <Button variant="outlined" onClick={mutate} sx={{ mt: 2 }}>重新加载</Button>
      </CardContent>
    ) : (
      <CardContent sx={{
        p: compact ? 0.5 : 3, overflowX: "auto", overflowWrap: "anywhere",
        "& img, & video": { maxWidth: "100%", height: "auto" },
      }} dangerouslySetInnerHTML={{ __html: html ?? "" }} />
    )}
  </Card>;
}
