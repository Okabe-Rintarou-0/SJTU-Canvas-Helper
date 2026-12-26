import { FolderClosed, ClipboardCheck, CalendarDays, Video, Sparkles, GraduationCap, CheckCheck, BookOpen, MessagesSquare, Users, QrCode, ChartNoAxesCombined, Settings2 } from "lucide-react";

export const pages = [
  { key: "files", aliases: ["课程文件", "课件", "文件夹"], label: "文件管理", short: "文件", icon: FolderClosed },
  { key: "assignments", aliases: ["作业管理", "待办作业", "任务"], label: "作业列表", short: "作业", icon: ClipboardCheck },
  { key: "calendar", aliases: ["课程日历", "日程清单", "月历", "课表"], label: "日程管理", short: "日历", icon: CalendarDays },
  { key: "video", aliases: ["视频管理", "课堂录像", "录播", "回放", "直播"], label: "视频中心", short: "视频", icon: Video },
  { key: "agent", aliases: ["AI", "助手", "智能体", "会话"], label: "Agents", short: "Agents", icon: Sparkles },
  { key: "grades", aliases: ["评分册", "成绩单", "分数"], label: "成绩管理", short: "成绩", icon: GraduationCap },
  { key: "submissions", aliases: ["作业批改", "批改作业", "作业提交"], label: "提交批改", short: "批改", icon: CheckCheck },
  { key: "syllabus", aliases: ["课程大纲"], label: "教学大纲", short: "大纲", icon: BookOpen },
  { key: "discussions", aliases: ["课程讨论", "讨论区", "话题"], label: "讨论管理", short: "讨论", icon: MessagesSquare },
  { key: "users", aliases: ["课程成员", "成员管理", "花名册"], label: "成员导出", short: "成员", icon: Users },
  { key: "qrcode", aliases: ["二维码识别", "扫码"], label: "二维码管理", short: "二维码", icon: QrCode },
  { key: "annual", aliases: ["年度报告", "年终总结"], label: "年度总结", short: "年度总结", icon: ChartNoAxesCombined },
  { key: "settings", aliases: ["偏好设置"], label: "系统设置", short: "设置", icon: Settings2 },
];
