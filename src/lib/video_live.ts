import type { CanvasLiveSession } from "./model";
import { videoErrorMessage } from "./video_errors";

export function liveSessionStatus(session: CanvasLiveSession, now: number): "live" | "upcoming" | "ended" | "unavailable" {
  if (!session.enabled) return "unavailable";
  if (now < session.startTime) return "upcoming";
  if (now >= session.finishTime) return "ended";
  return "live";
}

export const liveStatusLabels = { live: "直播中", upcoming: "未开始", ended: "已结束", unavailable: "未开放" };

// The service schedule uses Shanghai time even when the computer is abroad.
const teachingDay = (time: number) => Math.floor((time + 8 * 60 * 60_000) / (24 * 60 * 60_000));

export function splitLiveSchedule(sessions: CanvasLiveSession[], now: number) {
  const today = teachingDay(now);
  const current: CanvasLiveSession[] = [];
  const future: CanvasLiveSession[] = [];
  const remaining = sessions.filter((session) => session.enabled && session.finishTime > now)
    .sort((a, b) => a.startTime - b.startTime);
  for (const session of remaining) {
    const group = teachingDay(session.startTime) > today ? future : current;
    group.push(session);
  }
  return { current, future };
}

// Only follow the same teaching class on the same teaching day, not next week's lesson.
export function nextLiveSession(current: CanvasLiveSession, sessions: CanvasLiveSession[], now: number): CanvasLiveSession | undefined {
  return sessions.filter((session) => session.id !== current.id && session.enabled
    && session.teachingClassId === current.teachingClassId
    && session.startTime > current.startTime && session.finishTime > now
    && teachingDay(session.startTime) === teachingDay(current.startTime))
    .sort((a, b) => a.startTime - b.startTime)[0];
}

export function livePlaybackURL(source: string, port: number): string {
  const url = new URL(source);
  if (url.protocol !== "https:" || (url.port && url.port !== "443")
    || !(url.hostname === "live.sjtu.edu.cn" || /^mss\d+\.sjtu\.edu\.cn$/.test(url.hostname))) {
    throw new Error("当前直播机位使用了不支持的媒体地址");
  }
  return `http://localhost:${port}/canvas-stream/${url.hostname}${url.pathname}${url.search}`;
}

// Bound requests so switching courses and retrying always leave a usable UI.
export function liveRequest<T>(request: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("直播请求超时，请重试")), 30_000);
    request.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

export function formatLiveError(error: unknown) {
  const raw = videoErrorMessage(error).replace(/[。.!！\s]+$/u, "");
  const empty = /当前课程暂未安排直录播|Teaching class id is missing|当前课程没有可用的直播来源/i.test(raw);
  const reason = /timed? ?out|timeout/i.test(raw) ? "请求直播服务超时"
    : /^(?:Network error:).*\b(?:401|403)\b/i.test(raw) ? "直播服务拒绝访问，请检查登录状态"
    : /^Network error:/i.test(raw) ? "无法连接直播服务，请检查网络连接"
    : raw;
  return { empty, reason: empty ? "当前课程暂未安排直录播。" : reason || "直播服务暂时不可用" };
}
