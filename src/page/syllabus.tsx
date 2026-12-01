import AutoStoriesRoundedIcon from "@mui/icons-material/AutoStoriesRounded";
import { Box } from "@mui/material";
import { useEffect, useRef } from "react";

import CourseSelect from "../components/course_select";
import BasicLayout from "../components/layout";
import { ReferencedConversationDock } from "../components/canvas_agent_dock";
import { WorkspaceHero } from "../components/workspace_hero";
import SyllabusContent from "../components/syllabus_content";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { positiveReferenceId } from "../lib/agent_references";
import { useCourses, useSelectedCourse } from "../lib/hooks";

export default function SyllabusPage() {
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const { data: courses } = useCourses();
  const { params, locationKey } = useReferenceLocation();
  const referencedCourseId = positiveReferenceId(params.get("courseId"));
  const appliedLink = useRef<string>();
  const syllabusCourseId = referencedCourseId && appliedLink.current !== locationKey
    ? referencedCourseId : selectedCourseId > 0 ? selectedCourseId : undefined;
  useEffect(() => {
    if (!referencedCourseId || appliedLink.current === locationKey) return;
    appliedLink.current = locationKey;
    setSelectedCourseId(referencedCourseId);
  }, [referencedCourseId, locationKey, setSelectedCourseId]);

  return (
    <BasicLayout><ReferencedConversationDock courses={courses} priorityCourseId={syllabusCourseId}>
      <Box sx={{ minHeight: "100%", color: "text.primary" }}>
        <WorkspaceHero
          chipLabel="教学大纲"
          chipIcon={<AutoStoriesRoundedIcon />}
          title="教学大纲"
          description="查看课程发布的 HTML 教学大纲，了解考核方式与授课安排。"
          aside={
            <Box
              sx={{
                width: { xs: "100%", lg: 680 },
                alignSelf: { xs: "stretch", lg: "flex-start" },
              }}
            >
              <CourseSelect
                courses={courses}
                value={syllabusCourseId}
                onChange={setSelectedCourseId}
              />
            </Box>
          }
        />

        <SyllabusContent courseId={syllabusCourseId} />
      </Box>
    </ReferencedConversationDock></BasicLayout>
  );
}
