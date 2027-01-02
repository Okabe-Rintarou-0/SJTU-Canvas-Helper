import { ExportIcon, RefreshIcon } from "../lib/action_icons";
import { usePageState } from "../lib/page_memory";
import { courseTitle } from "../lib/course_terms";
import { Box, Button, ButtonBase, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { CalendarDays, ChevronDown, Sparkles } from "lucide-react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { reviewSeason } from "../lib/workspace_pages";
import { canvasAgentSession } from "../lib/canvas_agent_session";
import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { defaultDownloadPath } from "../lib/downloads";
import BasicLayout from "../components/layout";
import { useAnnualReport } from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import type { AnnualReport } from "../lib/model";

const monthKey = (date: Date) => date.getFullYear() * 12 + date.getMonth();
const monthName = (key: number) => Math.floor(key / 12) + " 年 " + (key % 12 + 1) + " 月";
const stamp = (date: Date) => date.toLocaleString("zh-CN", { year: "numeric", month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function summarize(report: AnnualReport) {
  const months = new Map(Array.from({ length: 12 }, (_, i) => [report.year * 12 + i, 0]));
  const courses = Object.values(report.courseToStatistic).map(course => {
    const dates = course.submitTimeList.map(time => new Date(time)).filter(date => date.getFullYear() === report.year);
    for (const date of dates) {
      const key = monthKey(date);
      months.set(key, (months.get(key) ?? 0) + 1);
    }
    return { ...course, courseName: courseTitle(course.courseName), dates };
  });
  const all = courses.flatMap(c => c.dates).sort((a, b) => +a - +b);
  const total = (key: "assignmentCount" | "gradedCount" | "lateCount" | "totalScore" | "totalPointsPossible") =>
    courses.reduce((sum, c) => sum + c[key], 0);
  return {
    activeDays: new Set(all.map(dayNumber)).size,
    courses, all, months: Array.from(months).sort(([a], [b]) => a - b),
    assigned: total("assignmentCount"), late: total("lateCount"), graded: total("gradedCount"),
    earned: total("totalScore"), possible: total("totalPointsPossible"),
  };
}

// Local calendar days, even when the submission timestamps use different offsets.
const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
const shortDay = (date: Date) => date.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "short" });

type Summary = ReturnType<typeof summarize>;
function milestones({ courses, all }: Pick<Summary, "courses" | "all">) {
  const days = new Map<number, Set<number>>();
  for (const course of courses) for (const date of course.dates) {
    const day = dayNumber(date);
    if (!days.has(day)) days.set(day, new Set());
    days.get(day)!.add(course.courseId);
  }
  let first = 0, busiest = 0, peakStart = 0;
  for (let i = 0; i < all.length; i++) {
    while (+all[i] - +all[first] >= 3600000) first++;
    if (i - first + 1 > busiest) { busiest = i - first + 1; peakStart = first; }
  }
  const cross = [...days.values()].filter(set => set.size > 1);
  const hour = all[peakStart];
  const late = all.filter(date => date.getHours() < 5);
  const peak = cross.reduce((max, day) => Math.max(max, day.size), 0);
  return [
    ...(busiest > 1 ? [{ title: "最忙的一小时", value: busiest + " 次",
      detail: shortDay(hour) + " " + hour.toTimeString().slice(0, 5) + " 起的 60 分钟内" }] : []),
    ...(cross.length ? [{ title: "同日提交多门课", value: cross.length + " 天", detail: "最多一天交了 " + peak + " 门课的作业" }] : []),
    ...(late.length ? [{ title: "凌晨 0–5 点提交", value: late.length + " 次", detail: "分布在 " + new Set(late.map(dayNumber)).size + " 个凌晨" }] : []),
  ];
}

function interval(seconds: number) {
  const min = Math.floor(seconds / 60);
  if (min < 1) return seconds + " 秒";
  if (min < 60) return min + " 分钟";
  if (min < 1440) return Math.floor(min / 60) + " 小时" + (min % 60 ? " " + min % 60 + " 分" : "");
  return Math.floor(min / 1440) + " 天" + (Math.floor(min / 60) % 24 ? " " + Math.floor(min / 60) % 24 + " 小时" : "");
}

function rhythm({ courses, all }: Pick<Summary, "courses" | "all">) {
  const deltas = courses.flatMap(course => course.deadlineDeltas ?? []).filter(Number.isFinite).sort((a,b) => a-b);
  const early = deltas.filter(n => n >= 86400).length;
  const lastHour = deltas.filter(n => n >= 0 && n < 3600).length;
  const closest = deltas.find(n => n >= 0);
  // Positive values mean an early submission. Include late work with its sign.
  const average = deltas.length ? Math.round(deltas.reduce((sum, n) => sum + n, 0) / deltas.length) : undefined;
  const night = all.filter(d => d.getHours() >= 22 || d.getHours() < 5).length;
  const weekend = all.filter(d => [0,6].includes(d.getDay())).length;

  const candidates: [string, string][] = [];
  const daily = new Map<number, Set<number>>();
  for (const [i, course] of courses.entries()) for (const date of course.dates) {
    const day = dayNumber(date);
    if (!daily.has(day)) daily.set(day, new Set());
    daily.get(day)!.add(i);
  }
  const parallel = [...daily.values()].filter(day => day.size >= 2).length;
  let run = 0, best = 0;
  for (const day of [...daily.keys()].sort((a,b) => a-b)) {
    run = daily.has(day - 1) ? run + 1 : 1;
    best = Math.max(best, run);
  }
  const morning = all.filter(d => d.getHours() >= 5 && d.getHours() < 10).length;
  const months = new Set(all.map(monthKey)).size;
  const weekdays = Array<number>(7).fill(0);
  for (const date of all) weekdays[date.getDay()]++;
  const peak = Math.max(...weekdays);
  if (daily.size >= 20 && all.length / daily.size < 1.15)
    candidates.push(["细水长流", "你在 " + daily.size + " 个不同的日子提交了 " + all.length + " 份作业。"]);
  if (parallel >= 3) candidates.push(["多线并进", "有 " + parallel + " 天，你完成了不止一门课的提交。"]);
  if (best >= 5) candidates.push(["接力赛", "最长连续 " + best + " 天，每天都有提交记录。"]);
  if (morning >= 3 && morning * 4 >= all.length) candidates.push(["晨光", morning + " 次提交发生在清晨五点到上午十点。"]);
  if (lastHour >= 3 && lastHour * 3 >= deltas.length) candidates.push(["压哨时刻", lastHour + " 次提交发生在截止前的最后一小时。"]);
  if (night >= 3 && night * 3 >= all.length) candidates.push(["夜航", night + " 次提交发生在晚上十点到清晨五点之间。"]);
  if (weekend >= 3 && weekend * 2 >= all.length) candidates.push(["周末主场", "周末留下了 " + weekend + " 次提交记录。"]);
  if (months >= 9) candidates.push(["四季常在", "这一年的 " + months + " 个月里，都有你提交作业的记录。"]);
  if (peak >= 5 && peak * 3 >= all.length) {
    const weekday = weekdays.indexOf(peak);
    candidates.push(["固定节拍", "周" + "日一二三四五六"[weekday] + "是你最常提交的日子，一共 " + peak + " 次。"]);
  }
  if (deltas.length >= 3 && early * 2 >= deltas.length)
    candidates.push(["提前量", early + " 次提交给自己留出了至少一天的余量。"]);
  // Rotate only among supported stories. Reopening and exporting the same year agree.
  const word = all.length && candidates.length ? candidates[all[0].getFullYear() % candidates.length]
    : all.length > 1 ? ["积少成多", "从 " + shortDay(all[0]) + " 到 " + shortDay(all[all.length - 1]) + "，每次提交都算数。"]
    : all.length ? ["第一步", "第一次提交，发生在 " + shortDay(all[0]) + "。"] : ["留白", "这一年没有带时间记录的提交。"];
  return { word, closest, average };
}

function landscapeFor(keyword: string) {
  const palettes = {
    dawn: ["#402239", "#ac4e4b", "#ffc177", "#ffdf93"],
    night: ["#131837", "#42387b", "#8879c5", "#e2e1ff"],
    forest: ["#0d3434", "#217361", "#98c9a3", "#fff2b8"],
    sea: ["#102945", "#246481", "#74c4cc", "#ffeac3"],
    autumn: ["#37243e", "#865177", "#e59971", "#ffe1c4"],
  };
  const mood = /夜航|压哨/.test(keyword) ? "night" : /晨光|第一步/.test(keyword) ? "dawn"
    : /周末|四季|积少/.test(keyword) ? "forest" : /多线|接力|节拍/.test(keyword) ? "autumn" : "sea";
  const [base, hill, sky, sun] = palettes[mood];
  return { base, hill, sky, sun, mood };
}

function AgentFootprint({ year }: { year: number }) {
  const chats = useSyncExternalStore(canvasAgentSession.subscribe, () => canvasAgentSession.getSnapshot().conversations);
  useEffect(() => { void canvasAgentSession.loadHistory(); }, []);
  const stats = useMemo(() => {
    let prompts = 0, sessions = 0, summaries = 0, files = 0;
    const days = new Set<number>();
    for (const chat of chats) {
      const before = prompts;
      for (const message of chat.messages) {
        if (message.role !== "user") continue;
        const date = new Date(message.createdAt);
        if (date.getFullYear() !== year) continue;
        days.add(dayNumber(date));
        prompts++;
      }
      if (prompts === before) continue;
      sessions++;
      if (chat.summaryKind === "videoSummary") summaries++;
      if (chat.fileSummary) files++;
    }
    return { sessions, prompts, summaries, files, days: days.size };
  }, [year, chats]);
  if (!stats.prompts) return null;
  return <Stack direction="row" alignItems="flex-start" gap={1.5} mt={3} py={2.5} sx={{ borderTop: 1, borderColor: "divider" }}>
    <Sparkles size={20} style={{ flexShrink: 0 }} />
    <Box>
      <Typography fontWeight={650}>这一年，有 {stats.days} 天你在 SJTU Canvas Helper 和 AI 一起学习</Typography>
      <Typography variant="body2" mt={.5} color="text.secondary">
        你在 {stats.sessions} 个会话里发出了 {stats.prompts} 条消息。
        {stats.summaries > 0 && "其中有 " + stats.summaries + " 个课堂总结会话。"}
        {stats.files > 0 && "还有 " + stats.files + " 个文件总结会话。"}
      </Typography>
    </Box>
  </Stack>;
}

// A fixed poster keeps text readable on phones regardless of the desktop window size.
// Never include course names, student information, grades or individual timestamps.
function sharePoster(report: AnnualReport) {
  const summary = summarize(report);
  const { courses, activeDays, months, all } = summary;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建分享图片。");
  const theme = landscapeFor(rhythm(summary).word[0]);
  const sky = ctx.createLinearGradient(0, 0, 1080, 940);
  sky.addColorStop(0, theme.base);
  sky.addColorStop(.66, theme.hill);
  sky.addColorStop(1, theme.sky);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1080, 1350);
  const text = (value: string, x: number, y: number, size: number, color = "#fff", weight = 600, width = 920) => {
    ctx.fillStyle = color;
    ctx.font = weight + " " + size + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(value, x, y, width);
  };
  for (const radius of [146, 115, 90]) {
    ctx.beginPath();
    ctx.arc(865, 237, radius, 0, 2 * Math.PI);
    ctx.fillStyle = radius === 90 ? theme.sun : theme.sun + "19";
    ctx.fill();
  }
  text(report.year + "   /   我的学习足迹", 76, 123, 48);
  text(rhythm(summary).word[0], 74, 320, 104, "#ffe0a3", 700, 635);
  text(all.length + " 次作业提交", 82, 437, 55);
  const series = months.filter(([key]) => Math.floor(key / 12) === report.year);
  const max = Math.max(1, ...series.map(([, n]) => n));
  series.forEach(([, count], i) => {
    const x = 85 + i * 78;
    const height = Math.max(6, count / max * 179);
    ctx.fillStyle = count === max ? "#ffe0a3" : "#addbf4";
    ctx.fillRect(x, 710 - height, 48, height);
    ctx.textAlign = "center";
    text(String(i + 1), x + 24, 762, 33);
    ctx.textAlign = "left";
  });
  for (const [color, top] of [[theme.hill, 871], [theme.base, 910]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, top);
    ctx.bezierCurveTo(380, top - 140, 705, top + 115, 1080, top - 76);
    ctx.lineTo(1080, 1350);
    ctx.lineTo(0, 1350);
    ctx.fill();
  }
  const highlight = milestones(summary)[0] ?? { title: "有提交的月份", value: months.filter(([,n]) => n).length + " 个月" };
  [["课程", courses.length + " 门"], ["活跃日", activeDays + " 天"]].forEach(([label, value], i) => {
    text(label, 80 + i * 480, 983, 38, "#b6d9ed");
    text(value, 80 + i * 480, 1075, 76, "#fff", 650, 405);
  });
  text(highlight.title + "   " + highlight.value, 80, 1188, 54, "#ffe0a3");
  text("SJTU Canvas Helper", 80, 1290, 35, "#b6d9ed");
  return canvas;
}

function Activity({ courses, months, all }: Pick<Summary, "courses" | "months" | "all">) {
  const [selected, setSelected] = useState<number>();
  const days = useMemo(() => {
    const result = new Map<number, { course: string; date: Date }[]>();
    for (const { courseName, dates } of courses) {
      for (const date of dates) {
        const key = dayNumber(date);
        const items = result.get(key) ?? [];
        items.push({ course: courseName, date });
        result.set(key, items);
      }
    }
    for (const items of result.values()) items.sort((a,b) => +a.date - +b.date);
    return result;
  }, [courses]);
  const keys = [...days.keys()].sort((a,b) => a-b);
  let best = 0, run = 0, peak = keys[0];
  keys.forEach((key, i) => {
    run = key === keys[i-1] + 1 ? run + 1 : 1;
    best = Math.max(run, best);
    if (days.get(key)!.length > days.get(peak)!.length) peak = key;
  });
  const active = selected !== undefined && days.has(selected) ? selected : peak;
  const records = days.get(active);
  if (!records) return null;
  const firstMonth = months[0][0], lastMonth = months[months.length - 1][0];
  const jan = dayNumber(new Date(Math.floor(firstMonth / 12), firstMonth % 12, 1));
  const start = jan - ((jan + 3) % 7 + 7) % 7;
  const end = dayNumber(new Date(Math.floor(lastMonth / 12), lastMonth % 12 + 1, 0));
  const weeks = Math.floor((end - start) / 7) + 1;
  const weekend = all.filter(date => [0, 6].includes(date.getDay())).length;
  return <Box sx={{ mt: 3, pt: 2.5, borderTop: 1, borderColor: "divider" }}>
    <Typography component="h2" variant="h5" fontWeight={700}>提交日历</Typography>
    <Typography color="text.secondary" variant="body2" mt={.8}>
      最长连续 {best} 天有提交，周末共提交 {weekend} 次。{shortDay(days.get(peak)![0].date)} 最忙，提交了 {days.get(peak)!.length} 次。
    </Typography>
    <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 3, mt: 2.5,
      "@container (min-width: 880px)": { gridTemplateColumns: "minmax(0, 3fr) minmax(190px, 1fr)" } }}>
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ overflowX: "auto", p: .5 }}>
          <Box role="group" aria-label="每日提交次数" sx={{ display: "grid", minWidth: 615, gap: "3px",
            gridTemplateColumns: "32px repeat(" + weeks + ", minmax(0,1fr))", gridTemplateRows: "20px repeat(7, auto)",
            fontSize: 11, alignItems: "center", color: "text.secondary" }}>
            {["一","三","五","日"].map((day, i) => <span key={day} style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>周{day}</span>)}
            {months.map(([m]) => {
              const first = dayNumber(new Date(Math.floor(m/12), m%12, 1));
              return <span key={m} style={{ gridColumn: (2 + Math.floor((first - start)/7)) + " / span 3", gridRow: 1 }}>{m%12 + 1} 月</span>;
            })}
            {Array.from({ length: end - jan + 1 }, (_, i) => {
              const key = jan + i, day = new Date(key * 86400000), n = days.get(key)?.length ?? 0;
              const cell = { gridRow: (key-start)%7 + 2, gridColumn: Math.floor((key-start)/7)+2,
                aspectRatio: "1", width: "100%", borderRadius: "3px" };
              const name = day.getUTCFullYear()+" 年 "+(day.getUTCMonth()+1)+" 月 "+day.getUTCDate()+" 日 · "+n+" 次";
              if (!n) return <Box key={key} sx={{ ...cell, bgcolor: "action.hover" }} title={name} />;
              return <ButtonBase key={key} aria-pressed={key === active} aria-label={name} title={name} onClick={() => setSelected(key)}
                sx={{ ...cell, bgcolor: theme => alpha(theme.palette.mode === "dark" ? "#42d392" : "#088249", Math.min(1, .2 + n * .21)),
                  "&:focus-visible, &:hover, &[aria-pressed=true]": { outline: "2px solid", outlineColor: "text.primary", outlineOffset: 1 } }} />;
            })}
          </Box>
        </Box>
        <Typography variant="caption" color="text.secondary" display="block" mt={1.25}>
          颜色越深，当天提交越多。
        </Typography>
      </Box>
      <Box aria-live="polite">
        <Typography variant="subtitle1" fontWeight={700}>{shortDay(records[0].date)} · {records.length} 次</Typography>
        {records.map(({ date, course }, i) => <Stack key={i} direction="row" gap={1.75} py={1} sx={{ "&:not(:last-child)": { borderBottom: 1, borderColor: "divider" } }}>
          <Typography color="text.secondary" variant="body2" sx={{ fontVariantNumeric: "tabular-nums" }}>
            {date.toTimeString().slice(0,5)}
          </Typography>
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{course}</Typography>
        </Stack>)}
      </Box>
    </Box>
  </Box>;
}

function YearStory({ report }: { report: AnnualReport }) {
  const { activeDays, courses, all, months, assigned, late, graded, earned, possible } = useMemo(() => summarize(report), [report]);
  const pace = useMemo(() => rhythm({ courses, all }), [courses, all]);
  const highlights = useMemo(() => {
    const stories = milestones({ courses, all });
    if (pace.average !== undefined) {
      const { average, closest } = pace;
      stories.unshift({
        title: "提交距 DDL 平均",
        value: average === 0 ? "刚好踩点" : (average > 0 ? "提前 " : "晚了 ") + interval(Math.abs(average)),
        detail: closest === undefined ? "仅统计有截止时间和提交时间的作业" :
          closest === 0 ? "有一次，刚好赶在截止那一秒" : "最惊险的一次，还剩 " + interval(closest),
      });
    }
    return stories;
  }, [courses, all, pace]);
  const [courseId, setCourse] = useState<number>();
  const [month, select] = useState<number | null>(null);
  const peak = Math.max(...months.map(([, count]) => count));
  const busiest = months.find(([, count]) => count === peak)?.[0];
  const included = (date: Date) => month === null || monthKey(date) === month;
  const hours: number[] = Array(24).fill(0);
  const dates = all.filter(included);
  for (const date of dates) hours[date.getHours()]++;
  const most = Math.max(...hours);
  const day = hours.slice(6, 18).reduce((n, v) => n + v, 0);
  const ranked = courses.map(c => ({ ...c, count: c.dates.filter(included).length }))
    .filter(c => month === null || c.count > 0).sort((a, b) => b.count - a.count || a.courseId - b.courseId);
  const [expanded, expand] = useState(false);
  const visibleCourses = expanded ? ranked : ranked.slice(0, 5);
  const theme = landscapeFor(pace.word[0]);
  const detail = visibleCourses.find(c => c.courseId === courseId);
  const label = month === null ? "全年" : monthName(month);
  const landscape = useId().replace(/:/g, "");
  return <>
    <Box sx={{ bgcolor: "#182a4a", color: "white", position: "relative", overflow: "hidden",
      borderRadius: "18px", px: "clamp(16px, 3.6cqw, 44px)", py: 3.5 }}>
      <svg aria-hidden="true" viewBox="0 0 1060 340" preserveAspectRatio="none"
        style={{ position: "absolute", width: "100%", height: "100%", inset: 0 }}>
        <defs><linearGradient id={landscape} x1="0" x2=".94" y1=".4" y2="0">
          <stop stopColor={theme.base}/><stop offset=".65" stopColor={theme.hill}/><stop offset="1" stopColor={theme.sky}/>
        </linearGradient></defs>
        <path fill={"url(#" + landscape + ")"} d="M0 0H1060V340H0Z"/>
        {theme.mood === "night" && Array.from({length: 36}, (_,i) => <circle key={i} cx={450 + i * 71 % 600} cy={12 + i * 47 % 124} r={.6 + i % 3 * .45} fill="white" opacity=".68"/>)}
        <path fill={theme.sky} opacity=".55" d="M320 236Q460 137 610 171T853 127T1060 85V340H320Z"/>
        <path fill={theme.hill} d="M0 185Q174 138 357 179T649 157T917 134L1060 115V340H0Z"/>
        <path fill={theme.base} opacity=".77" d="M0 163Q134 132 321 171T625 185T890 164T1060 132V340H0Z"/>
        <path fill={theme.base} d="M0 200Q167 154 370 195T695 202T1060 183V340H0Z"/>
      </svg>
      <Box aria-hidden sx={{ position: "absolute", top: theme.mood === "dawn" ? "19%" : "8%", right: theme.mood === "autumn" ? "24%" : "12%", width: "min(9cqw, 85px)",
        aspectRatio: "1", borderRadius: "50%", bgcolor: theme.sun, boxShadow: "0 0 0 14px #ffe7ad1c, 0 0 0 32px #ffe7ad10" }} />
      <Box sx={{ position: "relative" }}>
        <Typography fontWeight={600} fontSize={14} letterSpacing={2}>{report.year} / 年度关键词</Typography>
        <Typography component="h1" sx={{ fontWeight: 700, mt: 2, lineHeight: 1.15, fontSize: "clamp(38px, 6.5cqw, 76px)" }}>
          {pace.word[0]}
        </Typography>
        <Typography mt={1.5} fontSize={16}>{pace.word[1]}</Typography>
        <Typography mt={1} fontSize={14}>这一年，你在 {activeDays} 天里为 {courses.length} 门课提交了 {all.length} 次作业。
          {peak > 0 && busiest !== undefined && `最忙的是 ${busiest % 12 + 1} 月。`}</Typography>
        <Box role="group" aria-label="按提交月份查看" sx={{ display: "flex", mt: 3, gap: "min(1cqw, 12px)" }}>
          {months.map(([key, count]) => {
            const selected = month === key;
            const accent = selected || (month === null && count > 0 && count === peak);
            const title = monthName(key) + " · " + count + " 次提交";
            return <ButtonBase key={key} aria-label={title} aria-pressed={selected} title={title}
              onClick={() => select(selected ? null : key)}
              sx={{ flex: 1, minWidth: 0, height: 128, flexDirection: "column", gap: 0.6, justifyContent: "flex-end",
                borderRadius: 1, fontSize: 12, color: accent ? "#ffdc9f" : "#e6f5ff",
                bgcolor: selected ? "#ffffff17" : undefined, "&:hover, &:focus-visible": { bgcolor: "#ffffff21" } }}>
              <Box fontWeight={650}>{count || ""}</Box>
              <Box sx={{ width: "64%", maxWidth: 36, height: Math.max(3, count * 68 / (peak || 1)), borderRadius: "4px 4px 1px 1px",
                bgcolor: accent ? "#ffce8a" : count ? "#9bd6ed" : "#6082a9" }} />
              <Box sx={{ whiteSpace: "nowrap", "@container (max-width: 540px)": { fontSize: 10 } }}>{Math.floor(key / 12) !== report.year ? String(Math.floor(key / 12)).slice(-2) + "/" : ""}{key % 12 + 1}</Box>
            </ButtonBase>;
          })}
        </Box>
      </Box>
    </Box>
    {!!highlights.length && <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(220px,100%),1fr))",
      columnGap: 3, rowGap: 2, py: 3, borderBottom: 1, borderColor: "divider" }}>
      {highlights.map(item => <Box key={item.title}>
        <Typography variant="subtitle2">{item.title}</Typography>
        <Typography variant="h4" fontWeight={700} color="primary" my={.75}>{item.value}</Typography>
        <Typography variant="body2" color="text.secondary">{item.detail}</Typography>
      </Box>)}
    </Box>}
    <Stack direction="row" gap={1.5} flexWrap="wrap" alignItems="center" mt={3} mb={2}>
      <Typography component="h2" variant="h5" fontWeight={700}>{label} · {dates.length} 次提交</Typography>
      {month !== null && <Button size="small" data-html2canvas-ignore="" onClick={() => select(null)}>返回全年</Button>}
    </Stack>
    {dates.length > 0 ? <Box sx={{ display: "grid", gap: 4, gridTemplateColumns: "minmax(0,1fr)",
      "@container (min-width: 700px)": { gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)" } }}>
      <Box>
        <Typography variant="subtitle2">提交时段</Typography>
        <Typography variant="body2" color="text.secondary" mt={0.75}>
          {hours.indexOf(most)} 时提交最多，共 {most} 次。白天 {day} 次，夜间 {dates.length - day} 次。
        </Typography>
        <Box sx={{ display: "flex", alignItems: "end", gap: "1%", height: 87, mt: 1 }}>
          {hours.map((count, hour) => <Tooltip key={hour} title={hour + " 时 · " + count + " 次"} arrow>
            <Box tabIndex={0} sx={{ flex: 1, height: Math.max(4, count / most * 80), borderRadius: "3px",
              bgcolor: !count ? "action.disabledBackground" : hour >= 6 && hour < 18 ? "#d99638" : "#6089cd" }}/>
          </Tooltip>)}
        </Box>
        <Stack direction="row" justifyContent="space-between" color="text.secondary" fontSize={12} my={1}>
          {["00", "06", "12", "18", "24"].map(time => <span key={time}>{time}</span>)}
        </Stack>
        <Typography variant="body2" mt={2}>首次提交 · {stamp(dates[0])}</Typography>
        <Typography variant="body2" mt={0.5}>最近提交 · {stamp(dates[dates.length - 1])}</Typography>
      </Box>
      <Box>
        <Typography variant="subtitle2" mb={1.5}>各课提交次数</Typography>
        {visibleCourses.map(c => <ButtonBase key={c.courseId} aria-pressed={c.courseId === courseId}
          onClick={() => setCourse(c.courseId === courseId ? undefined : c.courseId)}
          sx={{ width: "100%", textAlign: "left", gap: 1.5, p: .85, borderRadius: 1,
            "&:hover, &:focus-visible": { bgcolor: "action.hover" }, "&[aria-pressed=true]": { bgcolor: "action.selected" } }}>
          <Typography title={c.courseName} variant="body2" noWrap sx={{ flex: 1 }}>{c.courseName}</Typography>
          <Box sx={{ width: "36%", height: 7, bgcolor: "action.hover", borderRadius: 3 }}>
            <Box sx={{ width: (100 * c.count / (ranked[0].count || 1)) + "%", height: 7, bgcolor: "primary.main", borderRadius: 3 }}/>
          </Box>
          <Typography variant="body2" fontWeight={600} minWidth={24} align="right">{c.count}</Typography>
        </ButtonBase>)}
        {ranked.length > 5 && <Stack direction="row" alignItems="center" gap={1} mt={.5} sx={{ "&::before,&::after": { content: '""', height: "1px", bgcolor: "divider", flex: 1 } }}>
          <Button size="small" aria-expanded={expanded} onClick={() => expand(!expanded)}
            endIcon={<ChevronDown size={14} style={{ transform: expanded ? "rotate(180deg)" : undefined }}/>}>
            {expanded ? "收起" : "其余 " + (ranked.length - 5) + " 门课程"}
          </Button>
        </Stack>}
        {detail && <Box mt={1.25} px={1} aria-live="polite">
          <Typography variant="subtitle2">{detail.courseName} · 全年</Typography>
          <Typography variant="body2" color="text.secondary" mt={.5}>
            {detail.dates.length} / {detail.assignmentCount} 份作业有提交记录，活跃 {new Set(detail.dates.map(dayNumber)).size} 天，迟交 {detail.lateCount} 次。
            已评分 {detail.gradedCount} 份，累计得分 {Number(detail.totalScore.toFixed(2))} / {Number(detail.totalPointsPossible.toFixed(2))}。
          </Typography>
        </Box>}

      </Box>
    </Box> : <Typography color="text.secondary">这段时间没有带时间戳的提交记录。</Typography>}
    <AgentFootprint year={report.year} />
    <Activity courses={courses} months={months} all={all} />
    <Box sx={{ mt: 3, pt: 2.5, borderTop: 1, borderColor: "divider" }}>
      <Typography variant="subtitle2" mb={1.5}>全年作业概况</Typography>
      <Stack direction="row" columnGap={5} rowGap={1.5} flexWrap="wrap" mb={2}>
        {Object.entries({ 作业数: assigned, 完成率: assigned ? Math.round(all.length * 100 / assigned) + "%" : "—",
          迟交: late, 已评分作业: graded, 累计得分: Number(earned.toFixed(2)) + " / " + Number(possible.toFixed(2)),
          得分率: possible ? Math.round(100 * earned / possible) + "%" : "—" }).map(([name, value]) =>
            <Box key={name}><Typography color="text.secondary" variant="caption">{name}</Typography>
              <Typography variant="h6" fontWeight={600}>{value}</Typography></Box>)}
      </Stack>
      <Box component="details" sx={{ typography: "caption", color: "text.secondary", mt: 1, "& summary": { cursor: "pointer" } }}>
        <summary>数据说明</summary>
        按本地时间统计 {report.year} 年的提交。缺少提交时间时按截止日期归入，两者都缺失时按学期开始时间归入。
      </Box>
    </Box>
  </>;
}

export default function AnnualPage() {
  const now = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = usePageState("annual:year", reviewSeason() ?? now);
  const [years, setYears] = useState<HTMLElement | null>(null);
  const [poster, setPoster] = useState<HTMLCanvasElement>();
  const [saving, setSaving] = useState(false);
  const report = useAnnualReport(selectedYear);
  const [messageApi] = useAppMessage();
  const ready = !report.isLoading && !report.error && report.data?.year === selectedYear;
  const canExport = ready && Object.keys(report.data?.courseToStatistic ?? {}).length > 0;
  const preview = () => {
    if (!report.data || !canExport) return;
    try { setPoster(sharePoster(report.data)); }
    catch (error) { messageApi.error(String(error)); }
  };
  const posterBlob = (image: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
    image.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法生成分享图")), "image/png"));
  const copyPoster = async () => {
    if (!poster || saving) return;
    setSaving(true);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": posterBlob(poster) })]);
      messageApi.success("分享图已复制");
    } catch { messageApi.error("无法写入剪贴板，请保存图片后分享。"); }
    finally { setSaving(false); }
  };
  const savePoster = async () => {
    if (!poster || saving) return;
    setSaving(true);
    try {
      const path = await save({ defaultPath: await defaultDownloadPath(selectedYear + "-annual-review.png"),
        filters: [{ name: "PNG 图片", extensions: ["png"] }] });
      if (!path) return;
      const blob = await posterBlob(poster);
      await invoke("save_path_file", { path, content: Array.from(new Uint8Array(await blob.arrayBuffer())) });
      messageApi.success("年度总结图片已保存。");
      setPoster(undefined);
    } catch (error) { messageApi.error("保存失败：" + error); }
    finally { setSaving(false); }
  };
  return <BasicLayout scrollKey={String(selectedYear)}>
    <Box sx={{ maxWidth: 1080, mx: "auto", containerType: "inline-size" }}>
      {canExport && <Box sx={{ textAlign: "right", mb: 1 }}>
        <Button startIcon={<ExportIcon size={16}/>} onClick={preview}>导出分享图</Button>
      </Box>}
      {report.isLoading ? <Stack alignItems="center" py={10} gap={2}><CircularProgress size={28} />正在生成 {selectedYear} 年度总结…</Stack>
        : ready && report.data && Object.keys(report.data.courseToStatistic).length ?
          <Box sx={{ bgcolor: "background.paper", color: "text.primary", p: 1.5, containerType: "inline-size" }}>
            <YearStory key={selectedYear} report={report.data} />
          </Box> :
          <Stack alignItems="center" gap={2} py={10}>
            <Typography variant="h5">{selectedYear} 年度总结</Typography>
            <Typography color="text.secondary">{report.error ? "生成失败，请检查连接后重试。" : "没有找到这一年的作业记录。"}</Typography>
          </Stack>}
      <Stack direction="row" alignItems="center" justifyContent="space-between" mt={3} py={2.5}
        sx={{ borderTop: 1, borderColor: "divider" }}>
        <Button color="inherit" aria-label="切换年份" aria-expanded={!!years} startIcon={<CalendarDays size={16}/>}
          endIcon={<ChevronDown size={14}/>} onClick={event => setYears(event.currentTarget)}>{selectedYear} 年度总结</Button>
        <Button disabled={report.isLoading} size="small" startIcon={<RefreshIcon size={15}/>} onClick={() => void report.mutate()}>重新生成</Button>
      </Stack>
      <Popover anchorEl={years} open={!!years} onClose={() => setYears(null)} disableScrollLock
        anchorOrigin={{ vertical: "top", horizontal: "left" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}>
        <Box sx={{ p: 1.5, width: 268 }}>
          <Typography variant="subtitle2" mb={1} ml={1}>选择年度</Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: .5 }}>
            {[...new Set([now, selectedYear, ...(report.data?.availableYears?.length ? report.data.availableYears :
              Array.from({ length: 10 }, (_, i) => now - i))])].sort((a,b) => b-a).map(year =>
              <Button key={year} aria-pressed={year === selectedYear} variant={year === selectedYear ? "contained" : "text"}
                color={year === selectedYear ? "primary" : "inherit"} onClick={() => { setYears(null); setSelectedYear(year); }}>{year}</Button>)}
          </Box>
        </Box>
      </Popover>
      <Dialog open={!!poster} onClose={() => !saving && setPoster(undefined)} maxWidth="sm" aria-labelledby="share-annual">
        <DialogTitle id="share-annual">分享图预览</DialogTitle>
        <DialogContent>
          {poster && <Box component="img" src={poster.toDataURL("image/png")} alt="年度总结分享图"
            sx={{ display: "block", maxWidth: "100%", maxHeight: "62dvh", borderRadius: 2, mx: "auto" }} />}
          <Typography variant="caption" color="text.secondary" mt={1} display="block">分享图不包含姓名、课程名、成绩或会话内容。</Typography>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={saving} onClick={() => setPoster(undefined)}>关闭</Button>
          <Button disabled={saving} onClick={copyPoster}>复制图片</Button>
          <Button variant="contained" disabled={saving} onClick={savePoster}>保存图片</Button>
        </DialogActions>
      </Dialog>

    </Box>
  </BasicLayout>;
}
