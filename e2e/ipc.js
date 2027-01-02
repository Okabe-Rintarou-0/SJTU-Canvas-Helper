// Offline Tauri boundary. Only model the commands these journeys exercise.
const folder = {
  id: 10,
  name: "课堂讲义",
  parent_folder_id: 2,
  full_name: "course files/课堂讲义",
};
const submission = (id) =>
  id < 4
    ? { workflow_state: "unsubmitted", attachments: [] }
    : {
        workflow_state: "graded",
        grade: "95",
        submitted_at: "2026-11-02T03:00:00Z",
      };
window.isTauri = true;
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };

window.__TAURI_INTERNALS__ = {
  callbacks: [],
  transformCallback(fn) {
    return this.callbacks.push(fn);
  },
  metadata: {
    currentWebview: { label: "main" },
    currentWindow: { label: "main" },
  },
  async invoke(command, a = {}) {
    // Let React commit pending state before delivering IPC responses.
    await new Promise((resolve) => setTimeout(resolve, 0));
    switch (command) {
      case "plugin:dialog|open":
        return ["D:/demo/report.pdf"];
      case "plugin:path|basename":
        return a.path.split("/").pop();
      case "submit_assignment":
        window.submission = a;
        throw new Error("模拟拒绝");
      // Replay the native drop result with browser coordinates. Real OLE transfer
      // and the Windows folder target are exercised by system_drag::tests.
      case "start_canvas_drag":
        return new Promise((resolve) =>
          window.addEventListener(
            "pointerup",
            (e) => resolve([e.clientX / innerWidth, e.clientY / innerHeight]),
            { once: true }
          )
        );
      case "get_me":
        return { id: 7, name: "测试用户" };
      case "login_canvas_website":
        return true;
      case "list_video_space_courses":
      case "get_legacy_videos":
      case "get_video_sync_status":
      case "conversation_files":
        return [];
      case "console_log":
      case "plugin:window|set_badge_count":
        return;
      case "native_unread_badge":
        return true;
      case "inspect_files_local_status":
        return [];
      case "plugin:event|listen":
        return 1;
      case "plugin:event|unlisten":
        return;
      case "plugin:window|is_maximized":
        return true;
      case "get_video_live_sessions":
        return { sessions: [] };
      case "get_video_live_info":
        return null;
      case "downloaded_files":
        return {
          directory: "D:/demo",
          busy: false,
          warnings: [],
          totalBytes: 20,
          files: ["Lecture_10.pdf", "Lecture_2.pdf"].map((name) => ({
            name,
            path: "D:/demo/" + name,
            relativePath: name,
            size: 10,
            modifiedAt: Date.now(),
          })),
        };

      case "plugin:app|version":
        return "3.0.15";
      case "get_academic_calendar":
        return {
          semesters: [
            {
              slug: "test",
              firstDay: "2026-09-14",
              lastDay: "2027-01-17",
              name: "秋季",
              teachingWeeks: 16,
              examWeeks: 2,
            },
          ],
          holidays: [{ name: "元旦", start: "2027-01-01", end: "2027-01-01" }],
          teachingSwaps: [],
        };
      case "get_colors":
        return { custom_colors: {} };
      case "list_calendar_assignments_with_only_lock_dates":
        return { events: [], incomplete: false };
      case "plugin:updater|check":
        return null;
      case "list_accounts":
        return ["demo"];
      case "check_extra_login_status":
        return true;
      case "download_directory":
        return "D:/demo";
      case "get_campus_schedule": {
        const dates = [
          "2026-12-01",
          "2026-12-08",
          "2026-12-15",
          "2026-12-22",
          "2027-01-01",
        ];
        let inScope = (d) => d >= a.startDate && d <= a.endDate;
        const event = (day, i, kind) => ({
          key: day + i,
          kind,
          title: (kind === "exam" ? "期末考试" : "跨月课程") + i,
          start: day + "T10:00:00+08:00",
          end: day + "T11:30:00+08:00",
          location: "演示教室",
        });
        return {
          courses: {
            events: dates
              .filter(inScope)
              .flatMap((day) => [1, 2, 3].map((i) => event(day, i, "course"))),
          },
          exams: {
            events: inScope("2027-01-05")
              ? [event("2027-01-05", 1, "exam")]
              : [],
          },
        };
      }
      case "get_video_sync_settings":
        return {
          localDir: "D:/Documents/Canvas/2026-2027 秋/数字信号处理/视频",
          cloudDir: "Canvas/数字信号处理",
          conflict: "rename",
        };
      case "get_video_subtitle_versions":
        return {
          tracks: [
            {
              source: "canvas",
              srt: "1\n00:00:00,000 --> 00:00:06,000\n数字信号处理",
              fullSrt: "",
              chatterCount: 0,
            },
          ],
        };
      case "list_calendar_events":
        return ["作业说明", "作业提交入口"].map((tail, i) => ({
          title: "操作系统课程第三次综合项目设计与分析讨论报告-" + tail,
          context_code: "course_1",
          assignment: {
            id: i + 1,
            due_at: "2026-12-26T23:59:00+08:00",
            submission_types: ["online_upload"],
            needs_grading_count: i,
            all_dates: [],
            submission: {
              workflow_state: i === 0 ? "submitted" : "unsubmitted",
            },
          },
        }));
      case "get_config":
        return {
          file_preview_mode: "inline",
          token: "test",
          theme: "light",
          show_alert_map: {},
          llm_model: "test",
          llm_api_keys: [],
          save_path: "D:/demo",
          base_url: "https://example.com",
          llm_base_url: "",
          llm_api_key: "",
          video_cookies: "",
          experimental_campus_schedule: true,
          course_assignment_file_bindings: {},
          experimental_video_topics: true,
          video_summary_prompt:
            "整理课堂重点，用小节标题和时间戳区分不同主题。",
        };
      case "read_synced_file_preview":
      case "read_canvas_preview_file":
        return new TextEncoder().encode("const last = 42;").buffer;
      case "list_courses":
        return [
          {
            id: 1,
            name: "数字信号处理",
            course_code: "本-(2026-2027-1)-CS3601-01-数字信号处理",
            term: {
              id: 2,
              name: "2026 Fall",
              start_at: "2026-09-01",
              end_at: "2027-01-31",
            },
            teachers: [{ display_name: "李老师" }],
            enrollments: [{ role: "StudentEnrollment" }],
          },
          {
            id: 2,
            name: "大学物理",
            course_code: "PH1201",
            term: {
              id: 1,
              name: "2026 Spring",
              start_at: "2026-02-01",
              end_at: "2026-07-01",
            },
            teachers: [],
            enrollments: [{ role: "StudentEnrollment" }],
          },
        ];
      case "list_course_folders":
        return [
          {
            id: 2,
            name: "course files",
            parent_folder_id: null,
            full_name: "course files",
          },
          folder,
        ];
      case "list_folder_folders":
        return a.folderId === 2 ? [folder] : [];
      case "get_canvas_videos":
        return Array.from({ length: 3 }, (_, i) => {
          const day = "2026-09-17";
          return {
            videoId: String(i + 1),
            source: "canvas",
            weekNumber: 1,
            courseBeginTime: day + [" 12:50", " 13:55", " 14:50", " 15:45"][i],
            courseEndTime: day + [" 13:35", " 14:40", " 15:35", " 16:30"][i],
            videoName: "数字信号处理 第1周 周四 第" + (i + 1) + "节",
            userName: "李老师",
            classroomName: "东上院 201",
            playable: true,
            availability: "ready",
            availabilityLabel: "可播放",
          };
        });
      case "get_my_single_submission":
        return submission(a.assignmentId);
      case "list_course_assignments":
        return [
          "实验一 · 采样与重建",
          "第二章 习题",
          "离散傅里叶变换与快速算法上机实验",
          "第一次随堂练习",
          "绪论",
        ].map((name, i) => ({
          id: i + 1,
          course_id: 1,
          name,
          all_dates: [],
          allowed_extensions: [],
          needs_grading_count: 5 - i,
          submission_types: ["online_upload"],
          points_possible: 100,
          grading_type: "points",
          description: "<p>提交实验报告。</p>",
          due_at: new Date(
            new Date().setHours(23, 59, 0, 0) +
              (i < 3 ? [0, 1, 3][i] : -i) * 86400000
          ).toISOString(),
          submission: submission(i + 1),
        }));
      case "list_folder_files":
        return a.folderId !== 2
          ? []
          : ["Demo.js", "Log.txt", "Doc.md", "讲义10.pdf", "讲义2.pdf"].map(
              (name, i) => ({
                id: i + 1,
                uuid: String(i),
                display_name: name,
                filename: name,
                url: location.origin + "/notes.pdf",
                size: 123456,
                updated_at: "2026-09-07T10:35:00Z",
                folder_id: 2,
              })
            );
      case "get_file_sync_targets":
        return { localDir: "D:/demo", cloudDir: "demo", settings: {} };
      case "read_account_info":
        return { current_account: "demo", accounts: ["demo"] };
      case "list_external_agents":
        return [];
      case "app_data":
        if (
          a.request.collection === "canvas-agent" &&
          a.request.category === "history"
        ) {
          const chats = JSON.parse(localStorage.qaChats || "null") ?? [
            {
              key: "example",
              version: 1,
              value: {
                id: "example",
                title: "如何阅读课件",
                provider: "canvas",
                courseId: 1,
                updatedAt: new Date().toISOString(),
                messages: [
                  {
                    id: "q",
                    role: "user",
                    content: "有什么作业",
                    createdAt: new Date().toISOString(),
                  },
                ],
              },
            },
          ];
          if (a.request.op === "put") {
            localStorage.qaChats = JSON.stringify([
              a.request,
              ...chats.filter((x) => x.key !== a.request.key),
            ]);
            return a.request;
          }
          if (a.request.op === "list") return chats;
          if (a.request.op === "get")
            return chats.find((x) => x.key === a.request.key) ?? null;
        }
        if (a.request.op === "overview")
          return {
            directory: "D:/demo/data",
            totalBytes: 59200000,
            categories: [{ category: "cache", bytes: 18900000 }],
          };
        if (a.request.collection === "video-recording-topics")
          return [1, 2, 3, 4].map((i) => ({
            key: "canvas:" + i,
            version: 1,
            value: {
              topic: i === 1 ? "开卷考试安排" : "采样定理",
              policy: "manual",
            },
          }));
        return a.request.op === "get" ? null : [];
      case "get_base_url":
        return "https://example.org";
      default:
        console.error("Missing mock: " + command);
        throw new Error("Missing mock: " + command);
    }
  },
};
