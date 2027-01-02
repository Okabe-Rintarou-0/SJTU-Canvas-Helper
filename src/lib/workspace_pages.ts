import { createElement, useEffect, useState } from "react";
import { type LucideProps, MoonStar, Sun, Sunset, Sunrise, FolderClosed, ClipboardCheck, CalendarDays, Video, Sparkles, GraduationCap, CheckCheck, BookOpen, MessagesSquare, Users, QrCode, ChartNoAxesCombined, Settings2 } from "lucide-react";

function TodayIcon(props: LucideProps) {
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setHour(now.getHours());
      const next = [5, 9, 17, 19, 29].find(h => h > now.getHours())!;
      const boundary = new Date(now);
      boundary.setHours(next, 0, 0, 0);
      timer = window.setTimeout(update, boundary.getTime() - now.getTime());
    };
    update();
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const Icon = hour < 5 || hour >= 19 ? MoonStar : hour < 9 ? Sunrise : hour < 17 ? Sun : Sunset;
  return createElement(Icon, props);
}

export const startupKey = "canvas-start-page";
export function startupPage() {
  try {
    const key = localStorage.getItem(startupKey);
    return pages.find(p => p.key === key && p.key !== "settings")?.key ?? "today";
  } catch { return "today"; }
}

export function reviewSeason(date = new Date()) {
  if (date.getMonth() === 11 && date.getDate() >= 25) return date.getFullYear();
  if (date.getMonth() === 0 && date.getDate() <= 7) return date.getFullYear() - 1;
}

export const pages = [
  { key: "today", aliases: ["首页", "今日"], label: "今天", short: "今天", icon: TodayIcon },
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
