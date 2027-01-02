import { usePageContext } from "../lib/page_agent_context";
import AutoStoriesRoundedIcon from "@mui/icons-material/AutoStoriesRounded";
import { Box } from "@mui/material";
import { useEffect, useRef } from "react";

import CourseDirectory from "../components/course_directory";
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
  usePageContext(syllabusCourseId ? { courseId: syllabusCourseId, references: [{
    kind: "syllabus", id: "syllabus:" + syllabusCourseId, label: "课程大纲", courseId: syllabusCourseId,
  }] } : undefined);
  useEffect(() => {
    if (!referencedCourseId || appliedLink.current === locationKey) return;
    appliedLink.current = locationKey;
    setSelectedCourseId(referencedCourseId);
  }, [referencedCourseId, locationKey, setSelectedCourseId]);

  return (
    <BasicLayout><ReferencedConversationDock courses={courses} priorityCourseId={syllabusCourseId}>
      <Box sx={{ minHeight: "100%", color: "text.primary" }}>
        <WorkspaceHero
          onBackToCourses={syllabusCourseId ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="教学大纲"
          chipIcon={<AutoStoriesRoundedIcon />}
          title="教学大纲"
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

        {!syllabusCourseId && courses.length > 0
          ? <CourseDirectory courses={courses} onSelect={setSelectedCourseId} />
          : <SyllabusContent courseId={syllabusCourseId} />}
      </Box>
    </ReferencedConversationDock></BasicLayout>
  );
}
