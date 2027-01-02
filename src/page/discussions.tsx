import { usePageContext } from "../lib/page_agent_context";
import { RefreshIcon } from "../lib/action_icons";
import PageActivity from "../components/page_activity";
import { usePageState } from "../lib/page_memory";
import { useWorkspace, splitColumns } from "../lib/workspace_preferences";
import ForumRoundedIcon from "@mui/icons-material/ForumRounded";
import { invoke } from "@tauri-apps/api/core";
import LaunchRoundedIcon from "@mui/icons-material/LaunchRounded";
import PushPinRoundedIcon from "@mui/icons-material/PushPinRounded";
import {
  Avatar,
  Box,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  Tooltip,
  Stack,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";

import CourseSelect from "../components/course_select";
import { WorkspaceHero } from "../components/workspace_hero";
import BasicLayout from "../components/layout";
import { ReferencedConversationDock } from "../components/canvas_agent_dock";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { positiveReferenceId } from "../lib/agent_references";
import { useCourses, useMe, useSelectedCourse, useAutoLoadCourse } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import {
  DiscussionTopic,
  DiscussionView,
  FullDiscussion,
  LOG_LEVEL_ERROR,
  Participant,
} from "../lib/model";
import { consoleLog, formatCompactDate } from "../lib/utils";

import CourseDirectory from "../components/course_directory";

function DiscussionReply({
  author,
  message,
  createdAt,
  mine,
  unread,
}: {
  author: string;
  message: string;
  createdAt?: string | null;
  mine: boolean;
  unread?: boolean;
}) {
  return (
    <Stack direction="row" spacing={1.25} alignItems="flex-start" sx={{ py: 1.25 }}>
      <Avatar sx={{ width: 28, height: 28, fontSize: 13 }}>
        {author.slice(0, 1).toUpperCase()}
      </Avatar>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" gap={1} alignItems="baseline" flexWrap="wrap">
          <Typography variant="subtitle2">{author}{mine ? "（我）" : ""}</Typography>
          <Typography variant="caption" color="text.secondary">{formatCompactDate(createdAt)}</Typography>
          {unread && <Typography variant="caption" color="primary.main">未读</Typography>}
        </Stack>
        <Box
          sx={{
            fontSize: 14,
            lineHeight: 1.65,
            overflowWrap: "anywhere",
            "& a": { color: "primary.main" },
            "& img": { maxWidth: "100%" },
            "& p": { my: 0.5 },
          }}
          dangerouslySetInnerHTML={{ __html: message || "<p>无内容</p>" }}
        />
      </Box>
    </Stack>
  );
}

export default function DiscussionsPage() {
  const { layout } = useWorkspace();
  const [messageApi, contextHolder] = useAppMessage();
  const [topics, setTopics] = useState<DiscussionTopic[]>([]);
  const [operating, setOperating] = useState(false);
  const [selectedTopicId, setSelectedTopicId] = useState<number | "">("");
  const [fullDiscussion, setFullDiscussion] = useState<FullDiscussion>();
  const [loadingTopic, setLoadingTopic] = useState(false);
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const [lastTopic, rememberTopic] = usePageState<number | undefined>("topic:" + selectedCourseId, undefined);
  const courses = useCourses();
  const me = useMe();
  const { params, locationKey } = useReferenceLocation();
  const linkedCourseId = positiveReferenceId(params.get("courseId"));
  const linkedTopicId = positiveReferenceId(params.get("topicId"));
  const appliedLink = useRef<string>();
  const topicRequest = useRef(0);
  const discussionRequest = useRef(0);
  const discussionDetail = useRef<HTMLDivElement>(null);
  const [topicsCourseId, setTopicsCourseId] = useState<number>();

  useEffect(() => {
    if (linkedCourseId) setSelectedCourseId(linkedCourseId);
  }, [linkedCourseId, locationKey, setSelectedCourseId]);

  const selectedTopic = useMemo(
    () => topics.find((topic) => topic.id === selectedTopicId),
    [selectedTopicId, topics]
  );

  usePageContext(selectedCourseId > 0 ? {
    courseId: selectedCourseId,
    references: selectedTopic && topicsCourseId === selectedCourseId ? [{
      kind: "discussion", id: "discussion:" + selectedTopic.id, label: selectedTopic.title,
      courseId: selectedCourseId, topicId: selectedTopic.id,
    }] : [],
  } : undefined);
  const participantMap = useMemo(() => {
    const map = new Map<number, Participant>();
    fullDiscussion?.participants.forEach((participant) =>
      map.set(participant.id, participant)
    );
    return map;
  }, [fullDiscussion]);

  const discussionMessages = useMemo(() => {
    if (!fullDiscussion) {
      return [];
    }

    const flattenReplies = (view: DiscussionView) => {
      const entries = [view];
      view.replies.forEach((reply) => {
        entries.push({
          ...reply,
          replies: [],
        } as unknown as DiscussionView);
      });
      return entries;
    };

    return fullDiscussion.view.flatMap(flattenReplies);
  }, [fullDiscussion]);

  const handleGetDiscussionTopics = async (courseId: number) => {
    const request = ++topicRequest.current;
    setOperating(true);
    try {
      const nextTopics = (await invoke("list_discussion_topics", {
        courseId,
      })) as DiscussionTopic[];
      if (topicRequest.current !== request) return;
      setTopics(nextTopics);
      setTopicsCourseId(courseId);
    } catch (error) {
      if (topicRequest.current === request) messageApi.error(`获取讨论话题失败：${error}`);
    } finally {
      if (topicRequest.current === request) setOperating(false);
    }
  };

  const loadCourse = (courseId: number) => {
    setOperating(true);
    discussionRequest.current += 1;
    setLoadingTopic(false);
    setTopics([]);
    setTopicsCourseId(undefined);
    setSelectedTopicId("");
    setFullDiscussion(undefined);
    if (courseId === linkedCourseId || courses.data.some((course) => course.id === courseId)) {
      void handleGetDiscussionTopics(courseId);
    } else {
      topicRequest.current++;
      setOperating(false);
    }
  };

  useAutoLoadCourse(
    loadCourse,
    courses.data.length > 0 || selectedCourseId === linkedCourseId
  );

  const handleTopicSelect = async (topicId: number) => {
    const request = ++discussionRequest.current;
    setSelectedTopicId(topicId);
    rememberTopic(topicId);
    setFullDiscussion(undefined);
    setLoadingTopic(true);
    try {
      const discussion = await invoke<FullDiscussion>("get_full_discussion", {
        courseId: selectedCourseId,
        topicId,
      });
      if (request === discussionRequest.current) setFullDiscussion(discussion);
    } catch (error) {
      if (request === discussionRequest.current) {
        consoleLog(LOG_LEVEL_ERROR, error);
        messageApi.error(`获取讨论内容失败：${error}`);
      }
    } finally {
      if (request === discussionRequest.current) setLoadingTopic(false);
    }
  };

  const refreshTopics = () => handleGetDiscussionTopics(selectedCourseId);

  useEffect(() => {
    if (!locationKey || appliedLink.current === locationKey || !linkedCourseId || selectedCourseId !== linkedCourseId) return;
    if (linkedTopicId && topicsCourseId !== linkedCourseId) return;
    appliedLink.current = locationKey;
    if (!linkedTopicId) return;
    if (topics.some(({ id }) => id === linkedTopicId)) void handleTopicSelect(linkedTopicId);
    else messageApi.error("该课程中找不到引用的讨论。");
    // Apply the route after the requested course's topics arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCourseId, linkedTopicId, locationKey, selectedCourseId, topics, topicsCourseId]);

  useEffect(() => {
    if (!selectedTopicId && !linkedTopicId && lastTopic && topicsCourseId === selectedCourseId &&
        topics.some(topic => topic.id === lastTopic)) void handleTopicSelect(lastTopic);
    // Reopen a topic only after the current course confirms it still exists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicsCourseId, selectedCourseId, lastTopic, selectedTopicId, linkedTopicId, topics]);

  useEffect(() => {
    if (fullDiscussion && linkedCourseId === selectedCourseId && linkedTopicId === selectedTopicId) {
      discussionDetail.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [fullDiscussion, linkedCourseId, linkedTopicId, selectedCourseId, selectedTopicId]);

  return (
    <BasicLayout><ReferencedConversationDock courses={courses.data} priorityCourseId={selectedCourseId > 0 ? selectedCourseId : undefined}>
      {contextHolder}
      <Stack spacing={2}>
        <WorkspaceHero
          onBackToCourses={selectedCourseId > 0 ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="讨论管理"
          chipIcon={<ForumRoundedIcon />}
          title="课程讨论"
          aside={
            <Box sx={{ width: { xs: "100%", lg: 640 } }}>
              <CourseSelect
                onChange={setSelectedCourseId}
                disabled={operating}
                courses={courses.data}
                value={selectedCourseId === -1 ? undefined : selectedCourseId}
              />
            </Box>
          }
        />

        {selectedCourseId <= 0 && courses.data.length > 0 ? (
          <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />
        ) : (
          <Box sx={{ containerType: "inline-size" }}>
            <Box sx={{
              display: "grid", gap: 3, alignItems: "start", gridTemplateColumns: "minmax(0, 1fr)",
              "@container (min-width: 760px)": {
                ...splitColumns(layout, "clamp(245px, 26%, 340px)", true),
                columnGap: "clamp(28px, 4cqw, 76px)",
                "& .discussion-topics": { position: "sticky", top: "16px" },
                "& .MuiList-root": { maxHeight: "calc(100dvh - var(--bar-height) - 84px)" },
              },
            }}>
              <Box className="discussion-topics" sx={{ minWidth: 0 }}>
                <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 1.5, py: 0.75 }}>
                  <Typography component="h2" variant="subtitle2">话题</Typography>
                  <Tooltip title="刷新话题" describeChild>
                    <span>
                      <IconButton size="small" aria-label="刷新话题" disabled={selectedCourseId <= 0 || operating} onClick={() => void refreshTopics()}>
                        <RefreshIcon size={16} />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Stack>
                <Divider />
                {(operating || loadingTopic) && <PageActivity label={operating ? "正在读取话题" : "正在读取讨论"} />}
                {topics.length ? (
                  <List disablePadding aria-label="讨论话题" sx={{ maxHeight: 230, overflow: "auto" }}>
                    {topics.map((topic) => {
                      const selected = topic.id === selectedTopicId;
                      const activity = formatCompactDate(topic.last_reply_at || topic.created_at);
                      return (
                        <ListItem key={topic.id} disablePadding>
                          <ListItemButton
                            component="button"
                            selected={selected}
                            aria-current={selected ? "true" : undefined}
                            onClick={() => void handleTopicSelect(topic.id)}
                            sx={{ display: "block", width: "100%", borderRadius: 1.5, textAlign: "left", px: 1.5, py: 1 }}
                          >
                            <Stack direction="row" gap={0.75} alignItems="baseline">
                              {topic.pinned && <PushPinRoundedIcon role="img" aria-label="置顶" sx={{ fontSize: 14, color: "text.secondary", alignSelf: "center" }} />}
                              <Typography variant="body2" fontWeight={selected || topic.unread_count > 0 ? 700 : 500} sx={{ overflowWrap: "anywhere" }}>
                                {topic.title}
                              </Typography>
                            </Stack>
                            <Typography component="div" variant="caption" color="text.secondary" sx={{ mt: 0.25 }}>
                              {topic.discussion_subentry_count} 条回复
                              {topic.unread_count > 0 && <Box component="span" sx={{ color: "primary.main" }}> · {topic.unread_count} 条未读</Box>}
                              {activity && ` · ${activity}`}
                            </Typography>
                          </ListItemButton>
                        </ListItem>
                      );
                    })}
                  </List>
                ) : !operating && (selectedCourseId <= 0 || topicsCourseId === selectedCourseId) && (
                  <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                    {selectedCourseId <= 0 ? "请选择课程" : "本课程暂无讨论"}
                  </Typography>
                )}
              </Box>
              <Box ref={discussionDetail} sx={{ minWidth: 0, py: 1.5, scrollMarginTop: "16px" }}>
                  {selectedTopic ? (
                    <Stack spacing={1.5}>
                      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" gap={1}>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography component="h2" variant="h6" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>
                            {selectedTopic.title}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {[
                              selectedTopic.user_name,
                              formatCompactDate(selectedTopic.created_at),
                              selectedTopic.subscribed && "已订阅",
                              selectedTopic.locked && "已锁定",
                            ].filter(Boolean).join(" · ")}
                          </Typography>
                        </Box>
                        <Tooltip title="在 Canvas 打开" describeChild>
                          <IconButton component="a" href={selectedTopic.html_url} target="_blank" rel="noreferrer" size="small" aria-label="在 Canvas 打开">
                            <LaunchRoundedIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Stack>
                      {selectedTopic.message && (
                        <Box
                          sx={{ fontSize: 14, lineHeight: 1.65, overflowWrap: "anywhere", "& a": { color: "primary.main" }, "& img": { maxWidth: "100%" } }}
                          dangerouslySetInnerHTML={{ __html: selectedTopic.message }}
                        />
                      )}
                      {fullDiscussion && (
                        <>
                          <Divider />
                          {discussionMessages.length ? (
                            <Stack divider={<Divider />}>
                              {discussionMessages.map((view) => {
                                const user = view.user_id == null ? undefined : participantMap.get(view.user_id);
                                return (
                                  <DiscussionReply
                                    key={view.id}
                                    author={user?.display_name ?? "未知用户"}
                                    message={view.message ?? ""}
                                    createdAt={view.created_at}
                                    mine={Boolean(user && user.id === me.data?.id)}
                                    unread={fullDiscussion.unread_entries.includes(view.id) || fullDiscussion.new_entries.includes(view.id)}
                                  />
                                );
                              })}
                            </Stack>
                          ) : <Typography variant="body2" color="text.secondary">暂无回复</Typography>}
                        </>
                      )}
                    </Stack>
                  ) : !operating && topics.length > 0 && (
                    <Typography align="center" variant="body2" color="text.secondary" sx={{ py: 5 }}>
                      请选择话题
                    </Typography>
                  )}
              </Box>
            </Box>
          </Box>
        )}
      </Stack>
    </ReferencedConversationDock></BasicLayout>
  );
}
